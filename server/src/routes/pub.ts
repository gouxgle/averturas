import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { nombreItem } from '../lib/nombreItem.js';
import { unlink } from 'node:fs/promises';
import { db } from '../db.js';
import { rateLimit } from '../middleware/rateLimit.js';
import { opcionesDePago } from '../lib/portalPago.js';
import { guardarComprobante, hashContenido, detectarTipo, rutaPrivadaAbsoluta, ArchivoError, COMPROBANTE_MAX_BYTES } from '../lib/archivosPrivados.js';
import { enviarMensajePago } from '../lib/portalPagoMensajes.js';
import { registrarActividadSistema } from '../lib/actividad.js';
import { agendarRecotizacion } from '../lib/tareas.js';
import {
  vencerEnProcesoHuerfanos, pagoOnlineActivo, crearPreferencia, vencerPreferencia, PREFERENCIA_VIGENCIA_HORAS, procesarPago, validarFirmaWebhook, MPError,
} from '../lib/mercadopago.js';
import {
  sendProformaAceptada, sendProformaRechazada,
  sendEmpresaAceptacion, sendEmpresaRechazo,
} from '../email.js';

const pub = new Hono();

// Los tokens son UUID en la base: un link cortado o mal copiado (p.ej. al reenviarlo por
// WhatsApp) hacía fallar el SELECT con "invalid input syntax for type uuid" → 500. Con
// formato inválido respondemos lo mismo que para un token inexistente.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
for (const ruta of ['/presupuesto/:token', '/presupuesto/:token/*', '/remito/:token', '/remito/:token/*', '/encuesta/:token', '/encuesta/:token/*']) {
  pub.use(ruta, async (c, next) => {
    if (!UUID_RE.test(c.req.param('token') ?? '')) return c.json({ error: 'Link inválido o expirado' }, 404);
    await next();
  });
}

// GET /pub/entorno — para el banner visual test/producción. Se deriva de APP_URL
// (ya es distinto por ambiente en cada .env) para que cambie solo al deployar,
// sin tocar nada a mano. Ver tabla de Ambientes en CLAUDE.md.
pub.get('/entorno', (c) => c.json({ entorno: entornoDe(process.env.APP_URL) }));

/** test.cesarbritez.com.ar (test, en el VPS de prod) va antes que cesarbritez.com.ar (prod). */
export function entornoDe(appUrl: string | undefined): 'test' | 'produccion' | 'local' {
  let host = '';
  try { host = new URL(appUrl || '').hostname.toLowerCase(); } catch { /* sin APP_URL → local */ }
  if (host.startsWith('test.') || host.endsWith('solucionesgps.com.ar')) return 'test';
  if (host.endsWith('cesarbritez.com.ar')) return 'produccion';
  return 'local';
}

/**
 * El snapshot de la proforma (congelado al enviar, y base del hash de revisiones) trae el DNI y el email del
 * cliente. El link público lo abre cualquiera que lo tenga: se quitan al servir, sin tocar el snapshot guardado
 * (cambiarlo alteraría el hash y las proformas ya enviadas aparecerían como "editadas después del envío").
 */
export function sinDatosPersonales<T>(snapshot: T): T {
  if (!snapshot || typeof snapshot !== 'object') return snapshot;
  const snap = snapshot as Record<string, unknown>;
  const cl = snap.cliente;
  if (!cl || typeof cl !== 'object') return snapshot;
  const { documento_nro: _d, email: _e, ...resto } = cl as Record<string, unknown>;
  void _d; void _e;
  return { ...snap, cliente: resto } as T;
}

// Trae datos completos para emails (cliente + empresa)
async function fetchCtxEmail(operacionId: string) {
  const { rows: [row] } = await db.query(`
    SELECT
      o.numero, (o.precio_total - o.bonificacion_monto) AS precio_total,
      cl.nombre AS cliente_nombre, cl.apellido AS cliente_apellido,
      cl.razon_social, cl.tipo_persona, cl.email AS cliente_email,
      e.nombre   AS empresa_nombre,
      e.telefono AS empresa_telefono,
      e.email    AS empresa_email
    FROM operaciones o
    JOIN clientes cl ON cl.id = o.cliente_id
    CROSS JOIN (SELECT * FROM empresa ORDER BY updated_at DESC LIMIT 1) e
    WHERE o.id = $1
  `, [operacionId]);
  return row ?? null;
}

// Resuelve un token de REVISIÓN (no de operación): busca en operacion_revisiones
// y trae junto el estado vivo de la operación + si es la última revisión enviada.
// Todo el link público gira alrededor de esto — ver plan de versionado.
interface RevisionRow {
  revision_id: string; operacion_id: string; revision: number; token: string;
  snapshot: Record<string, unknown>; contenido_hash: string;
  enviada_at: string; aprobada_at: string | null; rechazada_at: string | null;
  cliente_id: string; numero: string;
  estado_actual: string; aprobado_online_at: string | null;
  es_ultima: boolean;
}
// Vigencia de un link público, en días desde que se envió (30 por decisión del
// negocio, 2026-09-17). Los tokens no vencían nunca: una proforma mandada por
// WhatsApp en marzo seguía abriéndose (y se podía aprobar) en diciembre.
// Configurable por entorno con PUB_LINK_DIAS.
const PUB_LINK_DIAS = Number(process.env.PUB_LINK_DIAS) > 0 ? Number(process.env.PUB_LINK_DIAS) : 30;
const LINK_VIGENTE_SQL = (col: string) => `${col} > now() - make_interval(days => ${PUB_LINK_DIAS})`;

async function buscarRevision(token: string): Promise<RevisionRow | null> {
  const { rows: [row] } = await db.query(`
    SELECT r.id AS revision_id, r.operacion_id, r.revision, r.token, r.snapshot, r.contenido_hash,
      r.enviada_at, r.aprobada_at, r.rechazada_at,
      o.cliente_id, o.numero, o.estado AS estado_actual, o.aprobado_online_at,
      (r.revision = (SELECT MAX(revision) FROM operacion_revisiones WHERE operacion_id = r.operacion_id)) AS es_ultima
    FROM operacion_revisiones r
    JOIN operaciones o ON o.id = r.operacion_id
    WHERE r.token = $1 AND ${LINK_VIGENTE_SQL('r.enviada_at')}
  `, [token]);
  return row ?? null;
}

// ── Pago online (Mercado Pago) ─────────────────────────────────────────────
const ESTADOS_CON_PAGO = ['aprobado', 'en_produccion', 'listo', 'instalado', 'entregado'];

/** Datos bancarios + flag de la transferencia (solo se devuelven si está habilitada y tiene cuenta cargada). */
async function configTransferencia() {
  const { rows: [e] } = await db.query(`
    SELECT pago_transf_habilitado, banco, titular_cuenta, cuit_cuenta, cbu, alias_cbu
    FROM empresa ORDER BY updated_at DESC LIMIT 1`);
  const habilitada = !!e?.pago_transf_habilitado && !!e?.titular_cuenta && !!(e?.cbu || e?.alias_cbu);
  return { habilitada, e };
}

/**
 * Portal de pago del cliente (`pago_online` del GET público). null = no aplica (proforma sin aprobar o ningún medio habilitado).
 * Los montos salen de `opcionesDePago` (servidor). Sin datos personales del cliente; datos bancarios solo con transferencia habilitada.
 */
async function pagoOnlineDe(rev: RevisionRow) {
  if (!ESTADOS_CON_PAGO.includes(rev.estado_actual)) return null;
  const [mpActivo, tf] = await Promise.all([pagoOnlineActivo(), configTransferencia()]);
  if (!mpActivo && !tf.habilitada) return null;
  if (mpActivo) await vencerEnProcesoHuerfanos(rev.operacion_id);
  const [op, { rows: pagos }] = await Promise.all([
    opcionesDePago(db, rev.operacion_id),
    db.query(`
      SELECT id, canal, tipo, monto, estado, created_at, aprobado_at FROM pagos_online
      WHERE operacion_id = $1 AND estado IN ('aprobado','informado','en_proceso') ORDER BY created_at ASC`, [rev.operacion_id]),
  ]);
  const mercadopago = mpActivo ? { habilitado: true, sena: op.mercadopago.sena, total: op.mercadopago.total } : null;
  const transferencia = tf.habilitada ? {
    habilitado: true, sena: op.transferencia.sena, total: op.transferencia.total,
    banco: tf.e.banco ?? null, titular: tf.e.titular_cuenta, cuit: tf.e.cuit_cuenta ?? null,
    cbu: tf.e.cbu ?? null, alias: tf.e.alias_cbu ?? null,
  } : null;
  const hayMonto = (m: { sena: unknown; total: unknown } | null) => !!m && (!!m.sena || !!m.total);
  const disponible = hayMonto(mercadopago) || hayMonto(transferencia);
  return {
    disponible,
    ...(disponible ? {} : { motivo: op.saldo > 0.01 ? 'Ya hay un pago en camino por el saldo pendiente' : 'No hay saldo pendiente de pago' }),
    saldo: op.saldo, cobrado: op.cobrado, en_verificacion: op.en_verificacion, disponible_monto: op.disponible,
    sena_pct: op.sena_pct, cuotas_max: op.cuotas_max,
    medios: { mercadopago, transferencia },
    pagos,
  };
}

// GET /pub/presupuesto/:token — datos públicos de una revisión (link único por envío)
pub.get('/presupuesto/:token', async (c) => {
  const { token } = c.req.param();
  const rev = await buscarRevision(token);
  if (!rev) return c.json({ error: 'Link inválido o expirado' }, 404);

  // Registrar la apertura (fire-and-forget): primera vez, última vez y contador.
  // Es lo que le dice al vendedor "ya lo vio" antes de llamar.
  db.query(
    `UPDATE operacion_revisiones
     SET primera_vista_at = COALESCE(primera_vista_at, now()), ultima_vista_at = now(), vistas = vistas + 1
     WHERE id = $1`, [rev.revision_id]
  ).catch(err => console.error('[pub] registrar vista proforma:', err));

  const { rows: [empresa] } = await db.query(`
    SELECT nombre, cuit, telefono, email, direccion, logo_url, instagram, terminos_url
    FROM empresa ORDER BY updated_at DESC LIMIT 1
  `);

  const { rows: revisiones } = await db.query(`
    SELECT revision AS numero, token, enviada_at FROM operacion_revisiones
    WHERE operacion_id = $1 ORDER BY revision ASC
  `, [rev.operacion_id]);
  const ultima = revisiones[revisiones.length - 1];
  const pago_online = await pagoOnlineDe(rev).catch(err => { console.error('[pub] pago_online:', err); return null; });

  return c.json({
    ...sinDatosPersonales(rev.snapshot),
    empresa,
    pago_online,
    // El estado se sirve VIVO — pisa el que trae el snapshot (congelado al enviar).
    estado: rev.estado_actual,
    aprobado_online_at: rev.aprobado_online_at,
    revision: {
      numero: rev.revision, enviada_at: rev.enviada_at, es_ultima: rev.es_ultima,
      aprobada_at: rev.aprobada_at, rechazada_at: rev.rechazada_at,
    },
    ultima_revision: ultima ? { numero: ultima.numero, token: ultima.token, enviada_at: ultima.enviada_at } : null,
    revisiones,
  });
});

// GET /pub/presupuesto/:token/revisiones/:n — snapshot de otra revisión de la
// MISMA operación, para el comparador del cliente. 404 si "n" es de otra operación.
pub.get('/presupuesto/:token/revisiones/:n', async (c) => {
  const { token, n } = c.req.param();
  if (!/^\d{1,9}$/.test(n)) return c.json({ error: 'Revisión no encontrada' }, 404);
  const rev = await buscarRevision(token);
  if (!rev) return c.json({ error: 'Link inválido o expirado' }, 404);

  const { rows: [otra] } = await db.query(`
    SELECT revision, enviada_at, snapshot FROM operacion_revisiones
    WHERE operacion_id = $1 AND revision = $2
  `, [rev.operacion_id, n]);
  if (!otra) return c.json({ error: 'Revisión no encontrada' }, 404);

  return c.json({ ...otra, snapshot: sinDatosPersonales(otra.snapshot) });
});

// POST /pub/presupuesto/:token/aprobar — aprobación por el cliente
pub.post('/presupuesto/:token/aprobar', async (c) => {
  const { token } = c.req.param();
  const rev = await buscarRevision(token);
  if (!rev) return c.json({ error: 'Link inválido o expirado' }, 404);

  if (rev.estado_actual === 'aprobado') {
    return c.json({ ok: true, ya_aprobado: true });
  }

  if (!rev.es_ultima) {
    const { rows: [ultima] } = await db.query(
      `SELECT token FROM operacion_revisiones WHERE operacion_id=$1 ORDER BY revision DESC LIMIT 1`,
      [rev.operacion_id]
    );
    return c.json({ error: 'Hay una propuesta más nueva. Pedí el link actualizado.', ultima_token: ultima?.token }, 409);
  }

  if (!['presupuesto', 'enviado'].includes(rev.estado_actual)) {
    return c.json({ error: `No se puede aprobar un presupuesto en estado "${rev.estado_actual}"` }, 400);
  }

  // El admin pudo haber editado sin reenviar: lo que el cliente ve (congelado en
  // esta revisión) puede ya no coincidir con la operación viva. Sin este chequeo
  // el cliente aprobaría algo que nunca llegó a ver.
  const { rows: [{ hash: hashVivo }] } = await db.query(
    `SELECT proforma_hash(proforma_snapshot($1)) AS hash`, [rev.operacion_id]
  );
  if (hashVivo !== rev.contenido_hash) {
    return c.json({ error: 'Esta propuesta fue actualizada. Pedí el link nuevo antes de aprobar.' }, 409);
  }

  await db.query(
    `UPDATE operaciones
     SET estado = 'aprobado', aprobado_online_at = now(), notif_leida = false, updated_at = now()
     WHERE id = $1`,
    [rev.operacion_id]
  );
  await db.query(`UPDATE operacion_revisiones SET aprobada_at = now() WHERE id = $1`, [rev.revision_id]);

  // La aprobación ya NO reserva stock (2026-11-14): la reserva nace con el primer pago
  // (sincronizarReserva en lib/reservas.ts, al crear el recibo). "Lo que no tiene seña no está reservado".

  // Emails (fire and forget)
  fetchCtxEmail(rev.operacion_id).then(ctx => {
    if (!ctx) return;
    const clienteNombre = ctx.tipo_persona === 'juridica'
      ? (ctx.razon_social ?? '')
      : [ctx.cliente_apellido, ctx.cliente_nombre].filter(Boolean).join(' ');
    const proformaNumero = (ctx.numero as string).replace(/^OP-/, 'PRO-');
    const total = Number(ctx.precio_total);

    if (ctx.cliente_email) {
      sendProformaAceptada({
        to: ctx.cliente_email, clienteNombre, proformaNumero, total,
        empresaNombre: ctx.empresa_nombre, empresaTelefono: ctx.empresa_telefono ?? null,
        empresaEmail:  ctx.empresa_email  ?? null, appUrl: process.env.APP_URL ?? '',
      }).catch(err => console.error('[email] cliente aceptada:', err));
    }

    if (ctx.empresa_email) {
      sendEmpresaAceptacion({
        to: ctx.empresa_email, clienteNombre, proformaNumero, total,
        empresaNombre: ctx.empresa_nombre,
      }).catch(err => console.error('[email] empresa aceptada:', err));
    }
  }).catch(() => {});

  return c.json({ ok: true, ya_aprobado: false });
});

// POST /pub/presupuesto/:token/pagar — el cliente elige señar o pagar el saldo; el monto lo calcula el SERVIDOR
// (lo que mande el cliente se ignora). Crea el pago pendiente + la preferencia de Mercado Pago y devuelve su URL.
const PagarSchema = z.object({ tipo: z.enum(['sena', 'total']) });
pub.post('/presupuesto/:token/pagar', async (c) => {
  const { token } = c.req.param();
  const rev = await buscarRevision(token);
  if (!rev) return c.json({ error: 'Link inválido o expirado' }, 404);
  if (!(await pagoOnlineActivo())) return c.json({ error: 'El pago online no está disponible' }, 503);
  if (!ESTADOS_CON_PAGO.includes(rev.estado_actual)) {
    return c.json({ error: 'Esta propuesta todavía no está aprobada' }, 409);
  }
  const parsed = PagarSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: 'Elegí si querés señar o pagar el total' }, 400);
  const { tipo } = parsed.data;
  await vencerEnProcesoHuerfanos(rev.operacion_id);

  // Una transacción por operación (la preferencia se crea DENTRO, con la operación bloqueada): dos pestañas
  // simultáneas no crean dos preferencias por el mismo saldo; la segunda reutiliza la URL de la primera.
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT id FROM operaciones WHERE id = $1 FOR UPDATE`, [rev.operacion_id]);
    const op = await opcionesDePago(client, rev.operacion_id);
    if (op.saldo <= 0.01) { await client.query('ROLLBACK'); return c.json({ error: 'No hay saldo pendiente de pago' }, 409); }
    if (op.disponible <= 0.01) { await client.query('ROLLBACK'); return c.json({ error: 'Ya hay un pago en camino por el saldo pendiente' }, 409); }
    // Monto del servidor: lo disponible (saldo − transferencias en verificación − MP en proceso).
    const monto = tipo === 'sena' ? op.mercadopago.sena?.monto : op.mercadopago.total?.monto;
    if (monto == null || monto <= 0) { await client.query('ROLLBACK'); return c.json({ error: 'La seña ya está cubierta: podés pagar el saldo' }, 409); }
    // Se reutiliza mientras la preferencia siga vigente y el monto sea el mismo.
    const { rows: [previo] } = await client.query(`
      SELECT mp_url FROM pagos_online
      WHERE operacion_id = $1 AND tipo = $2 AND monto = $3 AND estado IN ('pendiente','en_proceso')
        AND mp_url IS NOT NULL AND created_at > now() - make_interval(hours => $4::int)
      ORDER BY created_at DESC LIMIT 1`, [rev.operacion_id, tipo, monto, PREFERENCIA_VIGENCIA_HORAS]);
    if (previo) { await client.query('COMMIT'); return c.json({ url: previo.mp_url }); }
    // Las pendientes anteriores ya no sirven (cambió el saldo o el tipo): se vencen en MP (best-effort) y se cancelan.
    const { rows: viejas } = await client.query(`
      SELECT id, mp_preference_id FROM pagos_online
      WHERE operacion_id = $1 AND estado = 'pendiente' ORDER BY created_at`, [rev.operacion_id]);
    for (const v of viejas) {
      if (v.mp_preference_id) await vencerPreferencia(v.mp_preference_id);
      await client.query(`UPDATE pagos_online SET estado = 'cancelado', updated_at = now() WHERE id = $1`, [v.id]);
    }
    const { rows: [pago] } = await client.query(`
      INSERT INTO pagos_online (operacion_id, revision_id, tipo, monto) VALUES ($1,$2,$3,$4) RETURNING id`,
      [rev.operacion_id, rev.revision_id, tipo, monto]);
    try {
      const pref = await crearPreferencia({
        pagoId: pago.id, operacionNumero: rev.numero, tipo, monto, cuotasMax: op.cuotas_max, tokenRevision: rev.token,
      });
      await client.query(`UPDATE pagos_online SET mp_preference_id = $2, mp_url = $3, updated_at = now() WHERE id = $1`, [pago.id, pref.id, pref.url]);
      await client.query('COMMIT');
      return c.json({ url: pref.url });
    } catch (err) {
      console.error('[pub] crear preferencia MP:', err instanceof Error ? err.message : err);
      await client.query(`UPDATE pagos_online SET estado = 'cancelado', updated_at = now() WHERE id = $1`, [pago.id]);
      await client.query('COMMIT');
      return c.json({ error: 'No pudimos iniciar el pago. Probá de nuevo en unos minutos.' }, 502);
    }
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
});

// POST /pub/presupuesto/:token/transferencia — el cliente avisa que transfirió y sube el comprobante (foto o PDF).
// El MONTO lo fija el servidor (opcionesDePago); lo que mande el navegador se ignora. Queda `informado` hasta que un
// administrador lo verifique (etapa 3): informado NO cuenta como cobrado. Límite propio: 10 envíos por hora por IP.
pub.use('/presupuesto/:token/transferencia', rateLimit(10, 60 * 60_000, 'pub-transferencia'));
// Tope propio (el global de la API es 60 MB por los videos de servicios): comprobante de 10 MB + campos del form.
pub.use('/presupuesto/:token/transferencia', bodyLimit({
  maxSize: COMPROBANTE_MAX_BYTES + 256 * 1024,
  onError: (c) => c.json({ error: 'El archivo supera los 10 MB' }, 413),
}));
pub.post('/presupuesto/:token/transferencia', async (c) => {
  const { token } = c.req.param();
  const rev = await buscarRevision(token);
  if (!rev) return c.json({ error: 'Link inválido o expirado' }, 404);
  if (!ESTADOS_CON_PAGO.includes(rev.estado_actual)) return c.json({ error: 'Esta propuesta todavía no está aprobada' }, 409);
  if (!(await configTransferencia()).habilitada) return c.json({ error: 'El pago por transferencia no está disponible' }, 503);

  const form = await c.req.parseBody().catch(() => null);
  const tipo = form?.tipo;
  if (tipo !== 'sena' && tipo !== 'total') return c.json({ error: 'Elegí si querés señar o pagar el total' }, 400);
  const nro = typeof form?.nro_operacion === 'string' ? form.nro_operacion.trim() : '';
  if (nro.length > 60) return c.json({ error: 'El número de operación es demasiado largo' }, 400);
  const archivo = form?.comprobante;
  if (!(archivo instanceof File) || !archivo.size) return c.json({ error: 'Adjuntá el comprobante de la transferencia' }, 400);
  if (archivo.size > COMPROBANTE_MAX_BYTES) return c.json({ error: 'El archivo supera los 10 MB' }, 413);
  const buffer = Buffer.from(await archivo.arrayBuffer());
  if (!detectarTipo(buffer)) return c.json({ error: 'Formato no soportado, mandá foto JPG o PDF' }, 422);
  const hash = hashContenido(buffer);

  const client = await db.connect();
  let rutaGuardada: string | null = null;
  try {
    await client.query('BEGIN');
    await client.query(`SELECT id FROM operaciones WHERE id = $1 FOR UPDATE`, [rev.operacion_id]);
    const op = await opcionesDePago(client, rev.operacion_id);
    if (op.saldo <= 0.01) { await client.query('ROLLBACK'); return c.json({ error: 'No hay saldo pendiente de pago' }, 409); }
    const { rows: [yaInformado] } = await client.query(
      `SELECT id FROM pagos_online WHERE operacion_id = $1 AND estado = 'informado'`, [rev.operacion_id]);
    if (yaInformado) { await client.query('ROLLBACK'); return c.json({ error: 'Ya hay un comprobante en verificación' }, 409); }
    const opcion = tipo === 'sena'
      ? (op.transferencia.sena ? { monto: op.transferencia.sena.monto, monto_lista: op.transferencia.sena.monto, descuento_pct: 0 } : null)
      : op.transferencia.total;
    if (!opcion || opcion.monto <= 0) {
      await client.query('ROLLBACK');
      return c.json({ error: tipo === 'sena' ? 'La seña ya está cubierta: podés pagar el saldo' : 'No hay saldo disponible para pagar' }, 409);
    }
    const { rows: [repetido] } = await client.query(`SELECT id FROM pagos_online WHERE comprobante_hash = $1 AND estado IN ('informado', 'aprobado') LIMIT 1`, [hash]);
    if (repetido) { await client.query('ROLLBACK'); return c.json({ error: 'Este comprobante ya fue enviado antes' }, 409); }

    const guardado = await guardarComprobante(buffer, archivo.name);
    rutaGuardada = guardado.ruta;
    const altId = tipo === 'total' && op.transferencia.descuento_origen === 'alternativa' ? op.transferencia.forma_pago_alternativa_id : null;
    const { rows: [pago] } = await client.query(`
      INSERT INTO pagos_online
        (operacion_id, revision_id, canal, tipo, monto, monto_lista, descuento_pct, forma_pago_alternativa_id, estado,
         comprobantes, comprobante_hash, nro_operacion, origen, informado_at, notif_leida)
      VALUES ($1,$2,'transferencia',$3,$4,$5,$6,$7,'informado',$8::jsonb,$9,$10,'portal',now(),false)
      RETURNING id, monto`,
      [rev.operacion_id, rev.revision_id, tipo, opcion.monto, opcion.monto_lista, opcion.descuento_pct, altId,
        JSON.stringify([guardado.ruta]), hash, nro || null]);
    // Pagar por transferencia deja sin efecto los links de Mercado Pago que quedaran sin usar.
    const { rows: prefs } = await client.query(`
      UPDATE pagos_online SET estado = 'cancelado', updated_at = now()
      WHERE operacion_id = $1 AND canal = 'mercadopago' AND estado = 'pendiente' RETURNING mp_preference_id`, [rev.operacion_id]);
    await client.query('COMMIT');
    rutaGuardada = null; // ya quedó referenciado en la base

    for (const p of prefs) if (p.mp_preference_id) vencerPreferencia(p.mp_preference_id).catch(() => {});
    registrarActividadSistema({ id: null, nombre: 'Cliente (portal de pago)' }, {
      entidad: 'presupuesto', entidad_id: rev.operacion_id, entidad_numero: rev.numero.replace(/^OP-/, 'PRO-'),
      accion: 'pago_informado',
      detalle: `El cliente informó una transferencia de $ ${Number(pago.monto).toLocaleString('es-AR')} (${tipo === 'sena' ? 'seña' : 'total'}); falta verificarla`,
      meta: { pago_online_id: pago.id, tipo, monto: Number(pago.monto), nro_operacion: nro || null },
    });
    enviarMensajePago(rev.operacion_id, 'pago_informado_recibido', { monto: Number(pago.monto) }).catch(() => {});
    return c.json({ id: pago.id, estado: 'informado', monto: Number(pago.monto) });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (rutaGuardada) { const abs = rutaPrivadaAbsoluta(rutaGuardada); if (abs) unlink(abs).catch(() => {}); }
    if (err instanceof ArchivoError) return c.json({ error: err.message }, err.status);
    // Carrera: otro informe entró entre medio (índice único parcial)
    if ((err as { code?: string }).code === '23505') return c.json({ error: 'Ya hay un comprobante en verificación' }, 409);
    throw err;
  } finally {
    client.release();
  }
});

// POST /pub/presupuesto/:token/pago-confirmar — respaldo cuando el cliente vuelve de MP antes de que llegue el
// webhook. Es seguro: procesarPago consulta el pago a MP, y solo se acepta si es de ESTA operación.
pub.post('/presupuesto/:token/pago-confirmar', async (c) => {
  const { token } = c.req.param();
  const rev = await buscarRevision(token);
  if (!rev) return c.json({ error: 'Link inválido o expirado' }, 404);
  const b = await c.req.json().catch(() => null);
  const paymentId = String(b?.payment_id ?? '');
  if (!/^\d{1,20}$/.test(paymentId)) return c.json({ error: 'payment_id inválido' }, 400);
  if (!(await pagoOnlineActivo())) return c.json({ error: 'El pago online no está disponible' }, 503);
  try {
    const r = await procesarPago(paymentId, { operacionId: rev.operacion_id });
    if (!r.estado) return c.json({ error: 'Pago no encontrado' }, 404);
    return c.json({ estado: r.estado });
  } catch (err) {
    if (err instanceof MPError && err.status === 404) return c.json({ error: 'Pago no encontrado' }, 404);
    console.error('[pub] confirmar pago MP:', err instanceof Error ? err.message : err);
    return c.json({ error: 'No pudimos confirmar el pago todavía' }, 502);
  }
});

// POST /pub/mp/webhook — aviso de Mercado Pago. Firma obligatoria (x-signature con MP_WEBHOOK_SECRET); el estado real
// se consulta a MP. Responde 200 rápido; un error interno devuelve 500 para que MP reintente.
pub.post('/mp/webhook', async (c) => {
  const body = await c.req.json().catch(() => null) as { data?: { id?: unknown }; type?: string; topic?: string } | null;
  const dataId = String(c.req.query('data.id') ?? body?.data?.id ?? '');
  const tipo = c.req.query('type') ?? c.req.query('topic') ?? body?.type ?? body?.topic ?? '';
  if (!validarFirmaWebhook({
    xSignature: c.req.header('x-signature'), xRequestId: c.req.header('x-request-id'), dataId,
  })) return c.json({ error: 'Firma inválida' }, 401);

  if (tipo !== 'payment' || !dataId) return c.json({ ok: true });
  try {
    await procesarPago(dataId);
  } catch (err) {
    // 404 = id que MP no conoce (p.ej. la notificación de prueba del panel): no tiene sentido reintentar.
    if (err instanceof MPError && err.status === 404) return c.json({ ok: true });
    console.error('[pub] webhook MP:', err instanceof Error ? err.message : err);
    return c.json({ error: 'No se pudo procesar el pago' }, 500);
  }
  return c.json({ ok: true });
});

// POST /pub/presupuesto/:token/rechazar — rechazo con motivo
pub.post('/presupuesto/:token/rechazar', async (c) => {
  const { token } = c.req.param();
  const { motivo, comentario } = await c.req.json().catch(() => ({})) as any;

  const rev = await buscarRevision(token);
  if (!rev) return c.json({ error: 'Link inválido o expirado' }, 404);

  if (rev.estado_actual === 'aprobado') {
    return c.json({ error: 'Este presupuesto ya fue aprobado y no puede rechazarse' }, 400);
  }

  if (rev.estado_actual === 'rechazado') {
    return c.json({ ok: true, ya_rechazado: true });
  }

  if (!rev.es_ultima) {
    const { rows: [ultima] } = await db.query(
      `SELECT token FROM operacion_revisiones WHERE operacion_id=$1 ORDER BY revision DESC LIMIT 1`,
      [rev.operacion_id]
    );
    return c.json({ error: 'Hay una propuesta más nueva. Pedí el link actualizado.', ultima_token: ultima?.token }, 409);
  }

  await db.query(
    `UPDATE operaciones
     SET estado = 'rechazado',
         motivo_rechazo     = $1,
         comentario_rechazo = $2,
         rechazado_online_at = now(),
         -- Sin esto el rechazo no llegaba a la campanita: /notificaciones filtra por
         -- notif_leida = false, igual que la aprobación.
         notif_leida        = false,
         updated_at         = now()
     WHERE id = $3`,
    [motivo || null, comentario || null, rev.operacion_id]
  );
  await db.query(`UPDATE operacion_revisiones SET rechazada_at = now() WHERE id = $1`, [rev.revision_id]);

  // Deja la devolución en el historial del cliente — sin esto, el motivo de
  // rechazo solo quedaba en la operación y no aparecía en el timeline.
  const proformaNumero = rev.numero.replace(/^OP-/, 'PRO-');
  const partesRechazo: string[] = [`Rechazó la proforma ${proformaNumero}`];
  if (motivo)     partesRechazo.push(`Motivo: ${motivo}`);
  if (comentario) partesRechazo.push(`Comentario: ${comentario}`);
  db.query(
    `INSERT INTO interacciones (cliente_id, operacion_id, tipo, descripcion, created_by)
     VALUES ($1, $2, 'respuesta_proforma', $3, NULL)`,
    [rev.cliente_id, rev.operacion_id, partesRechazo.join('. ')]
  ).catch(err => console.error('[crm] Error al registrar interacción de rechazo:', err));

  // Emails (fire and forget)
  fetchCtxEmail(rev.operacion_id).then(ctx => {
    if (!ctx) return;
    const clienteNombre = ctx.tipo_persona === 'juridica'
      ? (ctx.razon_social ?? '')
      : [ctx.cliente_apellido, ctx.cliente_nombre].filter(Boolean).join(' ');
    const proformaNumero = (ctx.numero as string).replace(/^OP-/, 'PRO-');

    if (ctx.cliente_email) {
      sendProformaRechazada({
        to: ctx.cliente_email, clienteNombre, proformaNumero,
        motivo: motivo || null, comentario: comentario || null,
        empresaNombre: ctx.empresa_nombre, empresaTelefono: ctx.empresa_telefono ?? null,
        appUrl: process.env.APP_URL ?? '',
      }).catch(err => console.error('[email] cliente rechazada:', err));
    }

    if (ctx.empresa_email) {
      sendEmpresaRechazo({
        to: ctx.empresa_email, clienteNombre, proformaNumero,
        motivo: motivo || null, comentario: comentario || null,
        empresaNombre: ctx.empresa_nombre,
      }).catch(err => console.error('[email] empresa rechazada:', err));
    }
  }).catch(() => {});

  return c.json({ ok: true, ya_rechazado: false });
});

// ─── Respuesta intermedia (no terminal): más tiempo / consulta / llamada / modificar ───
const RESPUESTA_LABEL: Record<string, string> = {
  mas_tiempo: 'Necesita más tiempo',
  consulta:   'Tiene una consulta',
  llamada:    'Pidió que lo llamen',
  modificar:  'Pidió modificar la propuesta',
};

// Días de seguimiento sugeridos según el motivo de "necesito más tiempo"
function diasSeguimiento(motivo: string | null): number {
  const m = (motivo ?? '').toLowerCase();
  if (m.includes('compar'))  return 5;   // comparando presupuestos
  if (m.includes('cobr'))    return 15;  // esperando cobrar
  if (m.includes('obra'))    return 30;  // obra sin comenzar
  return 7;
}

// POST /pub/presupuesto/:token/responder — respuesta intermedia del cliente (no cambia el estado)
pub.post('/presupuesto/:token/responder', async (c) => {
  const { token } = c.req.param();
  const body = await c.req.json().catch(() => ({})) as any;
  const tipo: string = body.tipo;
  const motivo: string | null       = body.motivo || null;
  const comentario: string | null   = body.comentario || null;
  const cambios: string[]           = Array.isArray(body.cambios) ? body.cambios : [];
  const llamadaFecha: string | null = body.llamada_fecha || null;   // 'YYYY-MM-DD'
  const llamadaHorario: string | null = body.llamada_horario || null; // 'HH:MM' o texto

  if (!RESPUESTA_LABEL[tipo]) {
    return c.json({ error: 'Tipo de respuesta inválido' }, 400);
  }

  const rev = await buscarRevision(token);
  if (!rev) return c.json({ error: 'Link inválido o expirado' }, 404);
  if (['aprobado', 'rechazado', 'cancelado'].includes(rev.estado_actual)) {
    return c.json({ error: `La proforma está en estado "${rev.estado_actual}" y no admite esta respuesta` }, 400);
  }
  if (!rev.es_ultima) {
    const { rows: [ultima] } = await db.query(
      `SELECT token FROM operacion_revisiones WHERE operacion_id=$1 ORDER BY revision DESC LIMIT 1`,
      [rev.operacion_id]
    );
    return c.json({ error: 'Hay una propuesta más nueva. Pedí el link actualizado.', ultima_token: ultima?.token }, 409);
  }
  const op = { id: rev.operacion_id, cliente_id: rev.cliente_id };

  // Marca la intención sin tocar estado_operacion; enciende la campanita
  await db.query(
    `UPDATE operaciones
     SET respuesta_cliente = $1, respuesta_cliente_at = now(), notif_leida = false, updated_at = now()
     WHERE id = $2`,
    [tipo, op.id]
  );

  // Descripción legible para la interacción (timeline del cliente)
  const proformaNumero = rev.numero.replace(/^OP-/, 'PRO-');
  const partes: string[] = [`${RESPUESTA_LABEL[tipo]} — Proforma ${proformaNumero}`];
  if (motivo)              partes.push(`Motivo: ${motivo}`);
  if (cambios.length)      partes.push(`Cambios pedidos: ${cambios.join(', ')}`);
  if (llamadaFecha)        partes.push(`Prefiere ${llamadaFecha}${llamadaHorario ? ` ${llamadaHorario}` : ''}`);
  if (comentario)          partes.push(`Comentario: ${comentario}`);
  const descripcion = partes.join('. ');

  db.query(
    `INSERT INTO interacciones (cliente_id, operacion_id, tipo, descripcion, created_by)
     VALUES ($1, $2, 'respuesta_proforma', $3, NULL)`,
    [op.cliente_id, op.id, descripcion]
  ).catch(err => console.error('[crm] Error al registrar interacción:', err));

  // Tarea de seguimiento con fecha sugerida. Fecha calculada en SQL (CURRENT_DATE
  // del server, ya en horario Argentina) — nunca con Date+toISOString(), que corre
  // un día entre las 21:00 y las 23:59 locales (bug UTC documentado en CLAUDE.md).
  let vencimiento: string;   // 'YYYY-MM-DD'
  if (tipo === 'llamada' && llamadaFecha) {
    vencimiento = llamadaFecha;
  } else {
    const dias = tipo === 'mas_tiempo' ? diasSeguimiento(motivo) : 2;
    const { rows: [{ vencimiento: v }] } = await db.query(
      `SELECT (CURRENT_DATE + $1::int)::text AS vencimiento`, [dias]
    );
    vencimiento = v;
  }

  // "Necesito más tiempo" es, en esencia, una oportunidad futura: la tarea que se
  // genera es directamente la tarea espejo de esa oportunidad (tipo_accion='oportunidad'),
  // no una tarea de seguimiento aparte — evita duplicar el aviso en la agenda.
  const esOportunidad = tipo === 'mas_tiempo';
  const tipoAccion = esOportunidad ? 'oportunidad' : tipo === 'llamada' ? 'llamada' : 'seguimiento';
  const tareaDesc =
    tipo === 'llamada'   ? `Llamar al cliente — Proforma ${proformaNumero}${llamadaHorario ? ` (horario: ${llamadaHorario})` : ''}` :
    tipo === 'consulta'  ? `Responder consulta del cliente — Proforma ${proformaNumero}` :
    tipo === 'modificar' ? `Ajustar y reenviar proforma — Proforma ${proformaNumero}` :
                           `Seguimiento de proforma — Proforma ${proformaNumero}`;

  // "Quiero modificar" → recotizar: revisar la proforma y adecuarla al pedido. Una sola
  // pendiente por proforma: si el cliente responde dos veces, se actualiza la misma.
  if (tipo === 'modificar') {
    const nota = [cambios.length ? `Cambios pedidos: ${cambios.join(', ')}` : '', comentario ? `"${comentario}"` : '']
      .filter(Boolean).join(' — ') || null;
    await agendarRecotizacion(db, {
      operacionId: op.id, fecha: vencimiento, nota, prioridad: 'alta', usuarioId: null,
      descripcion: `Recotizar proforma ${proformaNumero} — el cliente pidió cambios`,
    }).catch(err => console.error('[crm] Error al agendar recotización:', err));
    return c.json({ ok: true, tipo, seguimiento: vencimiento });
  }

  const { rows: [tarea] } = await db.query(
    `INSERT INTO tareas (cliente_id, operacion_id, descripcion, vencimiento, prioridad, tipo_accion, hora)
     VALUES ($1, $2, $3, $4, 'alta', $5, $6) RETURNING id`,
    [op.cliente_id, op.id, `${tareaDesc}${comentario ? ` — "${comentario}"` : ''}`, vencimiento, tipoAccion,
     tipo === 'llamada' && llamadaHorario && /^\d{2}:\d{2}/.test(llamadaHorario) ? llamadaHorario : null]
  ).catch(err => { console.error('[crm] Error al registrar tarea:', err); return { rows: [] as { id: string }[] }; });

  if (esOportunidad && tarea?.id) {
    const motivoOportunidad = motivo || `Respuesta desde la proforma ${proformaNumero}: necesita más tiempo`;
    db.query(
      `INSERT INTO oportunidades (cliente_id, operacion_id_origen, tarea_id, motivo, fecha_recontacto, observaciones, origen)
       VALUES ($1, $2, $3, $4, $5, $6, 'publico')`,
      [op.cliente_id, op.id, tarea.id, motivoOportunidad, vencimiento, comentario]
    ).catch(err => console.error('[oportunidades] Error al registrar oportunidad pública:', err));
  }

  return c.json({ ok: true, tipo, seguimiento: vencimiento });
});

// ─── REMITO PÚBLICO ──────────────────────────────────────────────────────────

// GET /pub/remito/:token — datos del remito para la vista pública
pub.get('/remito/:token', async (c) => {
  const { token } = c.req.param();

  const { rows: [rem] } = await db.query(`
    SELECT
      r.id, r.numero, r.estado, r.medio_envio, r.transportista, r.nro_seguimiento,
      r.direccion_entrega, r.fecha_emision, r.fecha_entrega_est, r.notas,
      r.token_acceso_at, r.recepcion_estado, r.recepcion_at, r.recepcion_obs,
      r.operacion_id,
      -- Firma tomada en la entrega (sin el DNI: el link lo puede abrir cualquiera que lo tenga)
      CASE WHEN r.estado = 'entregado' THEN r.firma_url END AS firma_url,
      CASE WHEN r.estado = 'entregado' THEN r.recibio_nombre END AS recibio_nombre,
      CASE WHEN r.estado = 'entregado' THEN r.entregado_at END AS entregado_at,
      CASE WHEN op.id IS NOT NULL THEN
        json_build_object('id', op.id, 'numero', op.numero)
      ELSE NULL END AS operacion,
      json_build_object(
        'nombre',        cl.nombre,
        'apellido',      cl.apellido,
        'razon_social',  cl.razon_social,
        'tipo_persona',  cl.tipo_persona,
        'telefono',      cl.telefono,
        'direccion',     cl.direccion,
        'localidad',     cl.localidad
      ) AS cliente,
      json_build_object(
        'nombre',    e.nombre,
        'cuit',      e.cuit,
        'telefono',  e.telefono,
        'email',     e.email,
        'direccion', e.direccion,
        'logo_url',  e.logo_url,
        'instagram', e.instagram
      ) AS empresa
    FROM remitos r
    JOIN clientes cl ON cl.id = r.cliente_id
    LEFT JOIN operaciones op ON op.id = r.operacion_id
    CROSS JOIN (SELECT * FROM empresa ORDER BY updated_at DESC LIMIT 1) e
    WHERE r.token_acceso = $1 AND ${LINK_VIGENTE_SQL('COALESCE(r.token_acceso_at, r.created_at)')}
  `, [token]);

  if (!rem) return c.json({ error: 'Link inválido o expirado' }, 404);

  db.query(
    `UPDATE remitos
     SET link_primera_vista_at = COALESCE(link_primera_vista_at, now()), link_ultima_vista_at = now(), link_vistas = link_vistas + 1
     WHERE id = $1`, [rem.id]
  ).catch(err => console.error('[pub] registrar vista remito:', err));

  // Los ítems del REMITO son la verdad de lo que se entrega — no los de la
  // operación entera. Antes esto listaba TODOS los ítems del presupuesto
  // (con su cantidad original) cuando el remito tenía operacion_id, así que
  // en una entrega parcial el cliente veía mercadería que no estaba
  // recibiendo (mismo bug que ya se había corregido en ImprimirRemito.tsx,
  // pero solo ahí — esta ruta pública se quedó con la versión vieja).
  // De la operación se toman solo los datos descriptivos que remito_items no
  // guarda (medidas, color, vidrio, tipo, sistema, atributos, foto), vía el
  // ítem de origen (`operacion_item_id`); si el renglón se cargó a mano,
  // `oi` no matchea y solo quedan los datos propios de remito_items.
  const { rows: items } = await db.query(`
    SELECT
      ri.descripcion, ri.cantidad, ri.estado_producto, ri.notas_item AS notas,
      oi.color, oi.medida_ancho, oi.medida_alto, oi.vidrio, oi.premarco, oi.accesorios,
      ta.nombre AS tipo_abertura_nombre,
      si.nombre AS sistema_nombre,
      cp.atributos  AS producto_atributos,
      cp.imagen_url AS producto_imagen_url,
      cp.codigo     AS producto_codigo
    FROM remito_items ri
    LEFT JOIN operacion_items    oi ON oi.id = ri.operacion_item_id
    LEFT JOIN tipos_abertura     ta ON ta.id = COALESCE(oi.tipo_abertura_id, (SELECT tipo_abertura_id FROM catalogo_productos WHERE id = ri.producto_id))
    LEFT JOIN sistemas           si ON si.id = oi.sistema_id
    LEFT JOIN catalogo_productos cp ON cp.id = COALESCE(oi.producto_id, ri.producto_id)
    WHERE ri.remito_id = $1
    ORDER BY ri.id
  `, [rem.id]);

  return c.json({ ...rem, items });
});

// POST /pub/remito/:token/confirmar — cliente confirma recepción
pub.post('/remito/:token/confirmar', async (c) => {
  const { token } = c.req.param();
  const { estado, observaciones } = await c.req.json().catch(() => ({})) as Record<string, string>;

  const estadosValidos = ['conforme', 'con_observaciones', 'no_conforme'];
  if (!estadosValidos.includes(estado)) {
    return c.json({ error: 'Estado inválido' }, 400);
  }

  const { rows: [rem] } = await db.query(
    `SELECT id, recepcion_estado FROM remitos r WHERE r.token_acceso = $1 AND ${LINK_VIGENTE_SQL('COALESCE(r.token_acceso_at, r.created_at)')}`, [token]
  );
  if (!rem) return c.json({ error: 'Link inválido' }, 404);

  if (rem.recepcion_estado) {
    return c.json({ ok: true, ya_confirmado: true, estado: rem.recepcion_estado });
  }

  await db.query(
    `UPDATE remitos SET recepcion_estado = $1, recepcion_at = now(), recepcion_obs = $2 WHERE id = $3`,
    [estado, observaciones || null, rem.id]
  );

  return c.json({ ok: true, ya_confirmado: false });
});

// ── Encuesta post venta ──────────────────────────────────────────────────────
// El link sale en el WhatsApp de post venta (routes/postventa.ts). Vale desde que se envió (como los demás
// links públicos) y se responde una sola vez.
const SQL_ENCUESTA = `
  SELECT ps.id, ps.estado, ps.operacion_id, ps.respondido_at, ps.puntaje_productos, ps.puntaje_entrega, ps.puntaje_atencion,
         cl.tipo_persona, cl.nombre, cl.razon_social
    FROM postventa_seguimientos ps JOIN clientes cl ON cl.id = ps.cliente_id
   WHERE ps.token = $1 AND ps.estado IN ('enviado', 'respondido') AND ps.enviado_at IS NOT NULL AND ${LINK_VIGENTE_SQL('ps.enviado_at')}`;

// GET /pub/encuesta/:token
pub.get('/encuesta/:token', async (c) => {
  const { rows: [s] } = await db.query(SQL_ENCUESTA, [c.req.param('token')]);
  if (!s) return c.json({ error: 'Link inválido o expirado' }, 404);
  const [{ rows: [empresa] }, { rows: items }] = await Promise.all([
    db.query(`SELECT nombre, telefono, logo_url, instagram FROM empresa ORDER BY updated_at DESC LIMIT 1`),
    db.query(`
      SELECT oi.descripcion, cp.codigo, ta.nombre AS tipo FROM operacion_items oi
        LEFT JOIN catalogo_productos cp ON cp.id = oi.producto_id LEFT JOIN tipos_abertura ta ON ta.id = oi.tipo_abertura_id
       WHERE oi.operacion_id = $1 AND COALESCE(oi.tipo_item, 'estandar') <> 'servicio' ORDER BY oi.orden, oi.id`, [s.operacion_id]),
  ]);
  return c.json({
    empresa,
    cliente: s.tipo_persona === 'juridica' ? (s.razon_social ?? s.nombre) : s.nombre,
    productos: [...new Set(items.map(i => nombreItem(i.descripcion, i.codigo, i.tipo)))],
    respondida: s.estado === 'respondido',
  });
});

const PuntajeEncuesta = z.number().int().min(1).max(5);
const EncuestaSchema = z.object({
  puntaje_productos: PuntajeEncuesta, puntaje_entrega: PuntajeEncuesta, puntaje_atencion: PuntajeEncuesta,
  comentario: z.string().trim().max(1000).optional(),
});

// POST /pub/encuesta/:token — el cliente responde (una sola vez)
pub.post('/encuesta/:token', async (c) => {
  const body = EncuestaSchema.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: 'Calificá los tres puntos de 1 a 5' }, 400);
  const { rows: [s] } = await db.query(SQL_ENCUESTA, [c.req.param('token')]);
  if (!s) return c.json({ error: 'Link inválido o expirado' }, 404);
  const b = body.data;
  // Solo si sigue sin responder: dos envíos a la vez no pisan la primera respuesta
  const { rowCount } = await db.query(`
    UPDATE postventa_seguimientos SET estado = 'respondido', canal_respuesta = 'link', respondido_at = now(),
           puntaje_productos = $2, puntaje_entrega = $3, puntaje_atencion = $4, comentario = $5, notif_leida = false, updated_at = now()
     WHERE id = $1 AND estado = 'enviado'`,
    [s.id, b.puntaje_productos, b.puntaje_entrega, b.puntaje_atencion, b.comentario || null]);
  if (!rowCount) return c.json({ ok: true, ya_respondida: true });
  return c.json({ ok: true, ya_respondida: false });
});

export default pub;
