import type pkg from 'pg';
import type { z } from 'zod';
import { db } from '../db.js';
import type { ReciboSchema } from './schemas.js';
import { generarPDFRecibo } from './pdf.js';
import { enviarWhatsappPdf, normalizarNumeroAR } from './whatsapp.js';
import { hoyAR } from './fechas.js';
import { siguienteNumero } from './numeracion.js';
import { tomarBonificacionEnRecibo, baseBonificable } from './bonificacion.js';
import { asentarSaldoFavor, saldoFavorDe, montoEnSaldoFavor } from './saldoFavor.js';
import { sincronizarReserva, type ReservaResultado } from './reservas.js';

/** Body ya validado por ReciboSchema. */
export type ReciboInput = z.infer<typeof ReciboSchema>;

/** Error de negocio al crear un recibo: la ruta lo traduce a `{ error, ...extra }` con ese status. */
export class ReciboError extends Error {
  constructor(message: string, public status: 403 | 409 | 422, public extra?: Record<string, unknown>) {
    super(message);
    this.name = 'ReciboError';
  }
}

/** Valor que queda en recibos.forma_pago cuando el cobro se reparte entre varios
 *  medios. No es un medio real: el desglose vive en recibo_pagos, y los informes de
 *  caja leen la vista recibo_pagos_efectivos, no esta columna. Sirve para que todas
 *  las pantallas que muestran una sola forma de pago digan algo sensato. */
export const FORMA_PAGO_COMBINADO = 'Pago combinado';

export type PagoEntrada = { forma_pago: string; monto: number; referencia?: string | null };

/**
 * Decide si el recibo es combinado y valida el desglose.
 * Con 0 o 1 medio devuelve null: el recibo se guarda como simple, igual que siempre.
 * Con 2 o más exige que los montos sumen exactamente el total del recibo.
 */
export function normalizarPagos(
  pagos: PagoEntrada[] | undefined,
  montoTotal: number
): { ok: true; pagos: PagoEntrada[] | null } | { ok: false; error: string } {
  const lista = (pagos ?? []).filter(p => p && Number(p.monto) > 0);
  if (lista.length < 2) return { ok: true, pagos: null };

  const suma = lista.reduce((acc, p) => acc + Number(p.monto), 0);
  // Tolerancia de un centavo por el redondeo de los decimales al repartir el total.
  if (Math.abs(suma - Number(montoTotal)) > 0.01) {
    return {
      ok: false,
      error: `Los medios de pago suman $${suma.toLocaleString('es-AR')} y el recibo es de $${Number(montoTotal).toLocaleString('es-AR')}. Tienen que coincidir.`,
    };
  }
  return { ok: true, pagos: lista };
}

export async function guardarPagos(
  client: pkg.PoolClient,
  reciboId: string,
  pagos: PagoEntrada[] | null
) {
  await client.query('DELETE FROM recibo_pagos WHERE recibo_id = $1', [reciboId]);
  if (!pagos) return;
  for (let i = 0; i < pagos.length; i++) {
    const p = pagos[i];
    await client.query(
      `INSERT INTO recibo_pagos (recibo_id, forma_pago, monto, referencia, orden)
       VALUES ($1,$2,$3,$4,$5)`,
      [reciboId, p.forma_pago, Number(p.monto), p.referencia || null, i]
    );
  }
}

// Comprobantes: acepta el array nuevo o el campo viejo; comprobante_url espeja el primero.
export function resolverComprobantes(b: { comprobantes?: string[]; comprobante_url?: string | null }) {
  const lista = Array.isArray(b.comprobantes)
    ? b.comprobantes.filter(u => typeof u === 'string' && u.trim())
    : (b.comprobante_url ? [b.comprobante_url] : []);
  return { lista, primero: lista[0] ?? null };
}

// Correlativo mensual REC-. Con el client de la transacción donde va el INSERT (ver
// lib/numeracion.ts); lo usa también el cobro de visitas técnicas.
export async function nextNumeroRecibo(client: Pick<pkg.PoolClient, 'query'>): Promise<string> {
  return siguienteNumero(client, 'recibos', 'REC');
}

// Cierra los compromisos de pago de una operación si ya quedó saldada.
// Se llama tras crear un recibo, tras acreditar una visita técnica y tras una devolución.
// Devuelve los ids que cerró (la devolución los anota para poder reabrirlos si se anula).
export async function cerrarCompromisosSiSaldado(operacionId: string): Promise<string[]> {
  const { rows } = await db.query(`
    UPDATE compromisos_pago SET estado = 'cobrado', updated_at = now()
    WHERE operacion_id = $1 AND estado = 'pendiente'
      AND (SELECT saldo FROM operacion_cobranza WHERE operacion_id = $1) <= 0.01
    RETURNING id
  `, [operacionId]);
  return rows.map(r => r.id as string);
}

export interface CrearReciboResultado {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  recibo: Record<string, any>;
  reserva: ReservaResultado | null;
  /** Bonificación del presupuesto tomada; `cambio` viene si quien cobró la cambió (antes/después, para la actividad). */
  bonif: { aplicado: number; cambio: { antes: string; despues: string } | null };
}

/**
 * El descuento de un recibo NO se confía al navegador:
 *  - Con `forma_pago_alternativa_id`: la alternativa tiene que ser de ESTA operación (409) y el descuento por forma de
 *    pago (monto_descuento − la bonificación del presupuesto que toma el recibo) no puede pasar de lo que da su %
 *    sobre los productos ya bonificados (precio de lista, sin instalación ni envío). Si el recibo no toma bonificación,
 *    El descuento por forma de pago es ACUMULADO por operación: se resta lo ya descontado en recibos emitidos (409).
 *    Si el recibo no toma bonificación,
 *    también se compara `descuento_pct` con el % de la alternativa (+0,01 de tolerancia). 409 si no coincide.
 *  - Sin alternativa: un descuento manual (por encima de la bonificación del presupuesto) solo lo puede aplicar un
 *    administrador (403); el admin no tiene tope. Un proceso del sistema (userRol null) tampoco puede: no tiene descuentos manuales.
 * Se corre después de `tomarBonificacionEnRecibo` (la operación ya tiene la bonificación definitiva).
 */
async function validarDescuentoDelRecibo(
  client: pkg.PoolClient, b: ReciboInput, bonifAplicada: number, rol: string | null,
): Promise<void> {
  const montoDescuento = Number(b.monto_descuento ?? 0);
  const descuentoPct = Number(b.descuento_pct ?? 0);
  const deFormaPago = Math.round((montoDescuento - bonifAplicada) * 100) / 100;

  if (b.forma_pago_alternativa_id) {
    const { rows: [alt] } = b.operacion_id
      ? await client.query(`SELECT descuento_pct FROM operacion_formas_pago WHERE id = $1 AND operacion_id = $2`,
          [b.forma_pago_alternativa_id, b.operacion_id])
      : { rows: [] as { descuento_pct: string }[] };
    if (!alt) throw new ReciboError('La forma de pago elegida no pertenece al presupuesto de este recibo', 409);
    const pct = Number(alt.descuento_pct);
    let excede = bonifAplicada <= 0.009 && descuentoPct > pct + 0.01;
    if (!excede && deFormaPago > 0.009) {
      const { rows: items } = await client.query(
        `SELECT precio_unitario, cantidad FROM operacion_items WHERE operacion_id = $1`, [b.operacion_id]);
      const { rows: [op] } = await client.query(`SELECT bonificacion_monto FROM operaciones WHERE id = $1`, [b.operacion_id]);
      const neto = Math.max(baseBonificable(items) - Number(op?.bonificacion_monto ?? 0), 0);
      excede = deFormaPago > Math.round(neto * pct) / 100 + 0.02;
    }
    if (excede) throw new ReciboError('El descuento no coincide con la forma de pago elegida', 409);
    // Acumulado por operación: lo ya descontado por forma de pago en recibos emitidos consume el cupo
    // (la operación está bloqueada por crearRecibo, así dos recibos simultáneos no gastan el mismo cupo).
    if (deFormaPago > 0.009) {
      const { rows: items } = await client.query(
        `SELECT precio_unitario, cantidad FROM operacion_items WHERE operacion_id = $1`, [b.operacion_id]);
      const { rows: [op] } = await client.query(`SELECT bonificacion_monto FROM operaciones WHERE id = $1`, [b.operacion_id]);
      const neto = Math.max(baseBonificable(items) - Number(op?.bonificacion_monto ?? 0), 0);
      const { rows: [ya] } = await client.query(
        `SELECT COALESCE(SUM(monto_descuento - COALESCE(bonificacion_presupuesto_monto, 0)), 0) AS usado
           FROM recibos WHERE operacion_id = $1 AND estado = 'emitido'`, [b.operacion_id]);
      const cupo = Math.round(neto * pct) / 100 - Number(ya?.usado ?? 0);
      if (deFormaPago > cupo + 0.01) {
        throw new ReciboError(
          `El descuento por forma de pago ya se aplicó en otro recibo de este presupuesto (queda $${Math.max(cupo, 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} disponible)`, 409);
      }
    }
    return;
  }

  if (deFormaPago > 0.009 || (descuentoPct > 0 && bonifAplicada <= 0.009 && montoDescuento > 0.009)) {
    if (rol !== 'admin') throw new ReciboError('Solo un administrador puede aplicar un descuento manual', 403);
  }
}

/**
 * Crea un recibo DENTRO de la transacción del llamador (`client` con BEGIN hecho; no hace COMMIT ni ROLLBACK).
 * Valida medios de pago y saldo a favor, numera, inserta ítems/pagos, asienta el saldo a favor, crea el
 * compromiso y sincroniza la reserva. Lanza `ReciboError` (409/422) o `BonificacionError`.
 * Después del COMMIT el llamador corre `cerrarCompromisosSiSaldado` y registra la actividad.
 */
export async function crearRecibo(
  client: pkg.PoolClient,
  b: ReciboInput,
  opts: { userId: string | null; /** Rol de quien cobra (null = proceso del sistema, p. ej. el webhook de Mercado Pago). */ userRol?: string | null },
): Promise<CrearReciboResultado> {
  const userId = opts.userId;
  const items = b.items ?? [];

  const norm = normalizarPagos(b.pagos, b.monto_total);
  if (!norm.ok) throw new ReciboError(norm.error, 422);
  const pagos = norm.pagos;
  const comprobantes = resolverComprobantes(b);
  const usaSaldoFavor = montoEnSaldoFavor(b.forma_pago, pagos, b.monto_total);

  // Serializa los recibos de una misma operación: el cupo de descuento por forma de pago se calcula
  // contra los recibos ya emitidos y dos simultáneos no pueden gastarlo dos veces.
  if (b.operacion_id) await client.query(`SELECT id FROM operaciones WHERE id = $1 FOR UPDATE`, [b.operacion_id]);

  // Pagar con saldo a favor: se bloquea al cliente y se valida que alcance ANTES de emitir (dos
  // recibos simultáneos no pueden gastar el mismo crédito).
  if (usaSaldoFavor > 0.009) {
    await client.query(`SELECT id FROM clientes WHERE id = $1 FOR UPDATE`, [b.cliente_id]);
    const disponible = await saldoFavorDe(client, b.cliente_id);
    if (usaSaldoFavor > disponible + 0.009) {
      throw new ReciboError(`El cliente tiene $ ${disponible.toLocaleString('es-AR')} a favor y el recibo usa $ ${usaSaldoFavor.toLocaleString('es-AR')}. Cobrá la diferencia con otro medio (pago combinado).`, 409);
    }
  }
  const numero = await nextNumeroRecibo(client);
  const montoLista     = Number(b.monto_lista     ?? b.monto_total);
  const montoDescuento = Number(b.monto_descuento ?? 0);
  const descuentoPct   = Number(b.descuento_pct   ?? 0);
  const bonif = await tomarBonificacionEnRecibo(client, {
    operacion_id: b.operacion_id, monto_descuento: montoDescuento,
    aplicado: b.bonificacion_presupuesto_monto, cambio: b.bonificacion_presupuesto,
  });

  await validarDescuentoDelRecibo(client, b, bonif.aplicado, opts.userRol ?? null);

  const { rows: [rec] } = await client.query(`
    INSERT INTO recibos
      (numero, fecha, cliente_id, operacion_id, remito_id, monto_total,
       forma_pago, referencia_pago, concepto, notas, created_by,
       descuento_pct, monto_lista, monto_descuento, comprobante_url,
       forma_pago_alternativa_id, comprobantes, bonificacion_presupuesto_monto)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
    RETURNING *
  `, [
    numero,
    b.fecha           || hoyAR(),
    b.cliente_id,
    b.operacion_id    || null,
    b.remito_id       || null,
    b.monto_total,
    // Con pago combinado la columna guarda el resumen; el detalle va en recibo_pagos.
    pagos ? FORMA_PAGO_COMBINADO : b.forma_pago,
    pagos ? null : (b.referencia_pago || null),
    b.concepto        || null,
    b.notas           || null,
    userId            || null,
    descuentoPct,
    montoLista,
    montoDescuento,
    comprobantes.primero,
    b.forma_pago_alternativa_id || null,
    JSON.stringify(comprobantes.lista),
    bonif.aplicado,
  ]);

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    await client.query(`
      INSERT INTO recibo_items (recibo_id, descripcion, producto_id, cantidad, monto, orden)
      VALUES ($1,$2,$3,$4,$5,$6)
    `, [rec.id, it.descripcion, it.producto_id || null, it.cantidad ?? 1, parseFloat(String(it.monto)), i]);
  }

  await guardarPagos(client, rec.id, pagos);

  if (usaSaldoFavor > 0.009) {
    await asentarSaldoFavor(client, {
      cliente_id: b.cliente_id, tipo: 'consumo_recibo', monto: usaSaldoFavor, recibo_id: rec.id,
      descripcion: `Pago del recibo ${rec.numero}`, created_by: userId,
    });
  }

  // Compromiso de saldo (pago parcial)
  const comp = b.compromiso;
  if (comp && parseFloat(String(comp.monto)) > 0 && comp.fecha_vencimiento) {
    await client.query(`
      INSERT INTO compromisos_pago
        (cliente_id, operacion_id, tipo, monto, fecha_vencimiento, descripcion, created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7)
    `, [
      b.cliente_id,
      b.operacion_id || null,
      comp.tipo || 'cuota',
      parseFloat(String(comp.monto)),
      comp.fecha_vencimiento,
      comp.descripcion || null,
      userId || null,
    ]);
  }

  // Con el primer pago la venta queda señada: se reserva el stock de lo que falta entregar.
  let reserva: ReservaResultado | null = null;
  if (b.operacion_id) reserva = await sincronizarReserva(client, b.operacion_id, rec.numero, userId || null);

  return { recibo: rec, reserva, bonif };
}

// Detalle de un recibo. Compartido por GET /recibos/:id y el envío por WhatsApp —
// si se cambia acá, ambas rutas (navegador y PDF de WhatsApp) quedan sincronizadas.
export const RECIBO_DETALLE_SQL = `
  SELECT r.*,
    json_build_object('id', cl.id, 'nombre', cl.nombre, 'apellido', cl.apellido,
      'razon_social', cl.razon_social, 'tipo_persona', cl.tipo_persona,
      'telefono', cl.telefono, 'email', cl.email,
      'direccion', cl.direccion, 'localidad', cl.localidad,
      'documento_nro', cl.documento_nro) AS cliente,
    -- CASE WHEN obligatorio: con LEFT JOIN sin match, json_build_object devuelve
    -- {"id":null,...} — un objeto VERDADERO en JS, así que el guard "recibo.remito &&"
    -- pasaba igual y el recibo impreso mostraba "Ref. remito:" vacío.
    CASE WHEN op.id IS NULL THEN NULL ELSE
      json_build_object('id', op.id, 'numero', op.numero, 'precio_total', op.precio_total, 'estado', op.estado,
        'bonificacion_tipo', op.bonificacion_tipo, 'bonificacion_valor', op.bonificacion_valor,
        'bonificacion_motivo', op.bonificacion_motivo, 'bonificacion_monto', op.bonificacion_monto) END AS operacion,
    CASE WHEN rm.id IS NULL THEN NULL ELSE
      json_build_object('id', rm.id, 'numero', rm.numero, 'estado', rm.estado) END AS remito,
    CASE WHEN vt.id IS NULL THEN NULL ELSE json_build_object(
      'id', vt.id, 'numero', vt.numero, 'fecha_visita', vt.fecha_visita,
      'cobro_estado', vt.cobro_estado) END AS visita_tecnica,
    u.nombre AS created_by_nombre,
    -- Última revisión enviada al cliente de la proforma vinculada — el recibo ya
    -- no repite el desglose de productos, solo referencia dónde consultarlo.
    (SELECT MAX(revision) FROM operacion_revisiones WHERE operacion_id = r.operacion_id) AS proforma_revision,
    -- Desglose de medios de pago. Array vacío cuando el recibo tiene un solo medio:
    -- ese caso sigue leyéndose de r.forma_pago / r.referencia_pago.
    COALESCE((
      SELECT json_agg(json_build_object(
               'forma_pago', rp.forma_pago, 'monto', rp.monto, 'referencia', rp.referencia)
             ORDER BY rp.orden, rp.id)
      FROM recibo_pagos rp WHERE rp.recibo_id = r.id
    ), '[]'::json) AS pagos
  FROM recibos r
  JOIN  clientes   cl ON cl.id = r.cliente_id
  LEFT JOIN operaciones op ON op.id = r.operacion_id
  LEFT JOIN remitos      rm ON rm.id = r.remito_id
  LEFT JOIN visitas_tecnicas vt ON vt.recibo_id = r.id
  LEFT JOIN usuarios     u  ON u.id  = r.created_by
  WHERE r.id = $1
`;

export type EnvioReciboResultado =
  | { ok: true; numero: string; recibo_numero: string; cliente_id: string }
  | { ok: false; error: string; status: 404 | 422 | 500 | 502 };

/**
 * Arma el PDF del recibo y lo manda por WhatsApp (Evolution). No necesita request ni usuario.
 * `opts.telefono` pisa el del cliente; `opts.caption` pisa el texto armado con la plantilla `recibo_cliente`.
 * Registrar la interacción del cliente queda para quien llama (sabe qué usuario es).
 */
export async function generarYEnviarReciboWhatsapp(
  reciboId: string,
  opts?: { telefono?: string; caption?: string },
): Promise<EnvioReciboResultado> {
  // Mismo query que GET /:id (constante compartida) — incluye remito, visita técnica
  // y todos los campos del PDF
  const [{ rows: [r] }, { rows: items }, { rows: [emp] }] = await Promise.all([
    db.query(RECIBO_DETALLE_SQL, [reciboId]),
    db.query(`
      SELECT ri.*, p.nombre AS producto_nombre
      FROM recibo_items ri LEFT JOIN catalogo_productos p ON p.id = ri.producto_id
      WHERE ri.recibo_id = $1 ORDER BY ri.orden, ri.id
    `, [reciboId]),
    db.query(`SELECT nombre, cuit, telefono, email, direccion FROM empresa ORDER BY updated_at DESC LIMIT 1`),
  ]);

  if (!r) return { ok: false, error: 'Recibo no encontrado', status: 404 };
  const telefono: string | undefined = opts?.telefono || r.cliente?.telefono;
  if (!telefono) return { ok: false, error: 'El cliente no tiene teléfono registrado', status: 422 };

  // (el remito/operación sin match ya vienen NULL desde RECIBO_DETALLE_SQL)

  // Compromiso pendiente (igual que GET /:id)
  let compromiso = null;
  if (r.operacion_id) {
    const { rows: comps } = await db.query(`
      SELECT monto, fecha_vencimiento, tipo
      FROM compromisos_pago
      WHERE operacion_id = $1 AND estado = 'pendiente'
      ORDER BY fecha_vencimiento ASC LIMIT 1
    `, [r.operacion_id]);
    if (comps.length) compromiso = comps[0];
  }

  // Total cobrado + descuentos para saldo en el PDF
  let cobrado_operacion = 0;
  let total_descuentos_operacion = 0;
  let devuelto_a_saldo_operacion = 0;
  if (r.operacion_id) {
    const { rows: [tot] } = await db.query(
      `SELECT cobrado, descuentos, devuelto_a_saldo FROM operacion_cobranza WHERE operacion_id = $1`, [r.operacion_id]);
    cobrado_operacion          = Number(tot?.cobrado          ?? 0);
    total_descuentos_operacion = Number(tot?.descuentos       ?? 0);
    devuelto_a_saldo_operacion = Number(tot?.devuelto_a_saldo ?? 0);
  }

  const numero = normalizarNumeroAR(telefono);

  // Generar PDF
  const empresa = emp ?? { nombre: 'César Brítez Aberturas', cuit: null, telefono: null, email: null, direccion: null };
  const pdfBuffer = await generarPDFRecibo({ ...r, items, cobrado_operacion, total_descuentos_operacion, devuelto_a_saldo_operacion, compromiso }, empresa);

  let caption = opts?.caption;
  if (!caption) {
    const nombre = r.cliente.tipo_persona === 'juridica'
      ? (r.cliente.razon_social ?? 'estimado/a')
      : `${r.cliente.nombre ?? ''} ${r.cliente.apellido ?? ''}`.trim() || 'estimado/a';
    const monto = Number(r.monto_total).toLocaleString('es-AR', { style: 'currency', currency: 'ARS', minimumFractionDigits: 0 });

    const { rows: [tpl] } = await db.query(
      `SELECT contenido FROM mensajes_plantilla WHERE clave = 'recibo_cliente'`
    );
    const plantilla: string = tpl?.contenido ?? '';
    caption = plantilla
      ? plantilla
          .replace(/\{\{nombre\}\}/g, nombre)
          .replace(/\{\{numero\}\}/g, r.numero)
          .replace(/\{\{monto\}\}/g, monto)
      : `Hola ${nombre}, adjuntamos el comprobante de pago recibo *N° ${r.numero}* por *${monto}*. ¡Muchas gracias! 🏠`;
  }

  // Enviar PDF como documento (helper compartido con estado de cuenta y Compras)
  const envio = await enviarWhatsappPdf(telefono, pdfBuffer, `Recibo-${r.numero}.pdf`, caption);
  if (!envio.ok) return { ok: false, error: envio.error, status: envio.status as 422 | 500 | 502 };

  return { ok: true, numero, recibo_numero: r.numero, cliente_id: r.cliente.id };
}
