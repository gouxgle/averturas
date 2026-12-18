import { Hono } from 'hono';
import { z } from 'zod';
import type pkg from 'pg';
import { unlink } from 'node:fs/promises';
import { db } from '../db.js';
import { validateBody } from '../lib/validate.js';
import { registrarActividad } from '../lib/actividad.js';
import { hoyAR } from '../lib/fechas.js';
import { BonificacionError } from '../lib/bonificacion.js';
import { ESTADOS_VENDIDOS } from '../lib/informes.js';
import { enviarWhatsapp } from '../lib/whatsapp.js';
import { crearRecibo, ReciboError, cerrarCompromisosSiSaldado, generarYEnviarReciboWhatsapp } from '../lib/recibos.js';
import { opcionesDePago } from '../lib/portalPago.js';
import { tareaInternaMP, vencerPreferencia } from '../lib/mercadopago.js';
import { guardarComprobante, leerComprobante, rutaPrivadaAbsoluta, ArchivoError } from '../lib/archivosPrivados.js';
import {
  MOTIVOS_RECHAZO, moneda, redondear2, nombreCliente, numeroProforma, textoPlantilla, tokenRevisionVigente,
  linkDePago, enviarTextoBestEffort, type EstadoWhatsapp,
} from '../lib/verificacionPagos.js';

/**
 * /api/pagos-online — verificación de transferencias informadas (etapa 3 de docs/pagos-digitales.md).
 * Confirmar / rechazar = SOLO ADMIN (middleware/roles.ts). Registrar un pago informado por WhatsApp y mandar el link de pago:
 * admin y vendedor. Los comprobantes son archivos privados (`uploads/privado/comprobantes`), servidos solo con sesión.
 */
const pagosOnline = new Hono();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Usuario = { id?: string | null; rol?: string | null; nombre?: string } | undefined;

// ── GET /a-verificar[?historial=1] ─────────────────────────────────────────────────────────────────────────────
pagosOnline.get('/a-verificar', async (c) => {
  const historial = c.req.query('historial') === '1';
  const { rows } = await db.query(`
    SELECT po.id, po.operacion_id, o.numero, po.tipo, po.estado, po.monto, po.monto_lista, po.descuento_pct, po.nro_operacion,
           po.informado_at, po.created_at, po.origen, po.verificado_at, po.motivo_rechazo, po.recibo_id, rc.numero AS recibo_numero,
           uv.nombre AS verificado_por_nombre, po.monto_pagado,
           jsonb_array_length(po.comprobantes) AS comprobantes,
           COALESCE((SELECT saldo FROM operacion_cobranza WHERE operacion_id = po.operacion_id), 0) AS saldo,
           (po.comprobante_hash IS NOT NULL AND EXISTS (
              SELECT 1 FROM pagos_online x WHERE x.comprobante_hash = po.comprobante_hash AND x.id <> po.id)) AS comprobante_repetido,
           json_build_object('id', cl.id, 'nombre', cl.nombre, 'apellido', cl.apellido, 'razon_social', cl.razon_social,
                             'tipo_persona', cl.tipo_persona, 'telefono', cl.telefono) AS cliente
    FROM pagos_online po
    JOIN operaciones o ON o.id = po.operacion_id
    JOIN clientes cl ON cl.id = o.cliente_id
    LEFT JOIN recibos rc ON rc.id = po.recibo_id
    LEFT JOIN usuarios uv ON uv.id = po.verificado_por
    WHERE po.canal = 'transferencia' AND ${historial ? `po.estado IN ('aprobado', 'rechazado')` : `po.estado = 'informado'`}
    ORDER BY ${historial ? 'COALESCE(po.verificado_at, po.updated_at)' : 'COALESCE(po.informado_at, po.created_at)'} ${historial ? 'DESC' : 'ASC'}
    LIMIT ${historial ? 100 : 200}`);

  // Monto esperado AHORA: el saldo pudo cambiar desde que se informó (otro recibo, devolución…). Lo informado es a precio de
  // lista (monto_lista) con el descuento por transferencia que ya traía; si el saldo bajó, se acota.
  const salida = rows.map(r => {
    const informado = Number(r.monto);
    const lista = Number(r.monto_lista ?? r.monto);
    const saldo = Number(r.saldo);
    let esperado = informado;
    if (!historial) {
      const listaAhora = Math.min(lista, Math.max(saldo, 0));
      esperado = lista > 0 ? redondear2(listaAhora * (informado / lista)) : informado;
    }
    return { ...r, monto: informado, monto_lista: lista, saldo, monto_esperado: esperado, descuento_pct: Number(r.descuento_pct) };
  });
  return c.json(salida);
});

// ── GET /:id/comprobante/:n — archivo privado, solo con sesión (n = posición, desde 0) ─────────────────────────────
pagosOnline.get('/:id/comprobante/:n', async (c) => {
  const { id, n } = c.req.param();
  if (!UUID_RE.test(id) || !/^\d{1,2}$/.test(n)) return c.json({ error: 'No encontrado' }, 404);
  const { rows: [p] } = await db.query(`SELECT comprobantes FROM pagos_online WHERE id = $1`, [id]);
  const ruta = Array.isArray(p?.comprobantes) ? p.comprobantes[Number(n)] : null;
  if (typeof ruta !== 'string') return c.json({ error: 'No encontrado' }, 404);
  try {
    const { buffer, mime } = await leerComprobante(ruta);
    return new Response(new Uint8Array(buffer), {
      headers: {
        'Content-Type': mime,
        'Content-Length': String(buffer.length),
        'Cache-Control': 'private, no-store',
        'Content-Disposition': 'inline',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch {
    return c.json({ error: 'No encontrado' }, 404);
  }
});

// ── POST /:id/confirmar (admin) ────────────────────────────────────────────────────────────────────────────────────
const ConfirmarSchema = z.object({
  monto: z.number().positive('El monto debe ser mayor a 0').optional(),
  fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  nro_operacion: z.string().max(100).optional().nullable(),
  nota: z.string().max(500).optional().nullable(),
  aceptar_excedente: z.boolean().optional(),
});

pagosOnline.post('/:id/confirmar', async (c) => {
  const user = c.get('user') as Usuario;
  const { id } = c.req.param();
  if (!UUID_RE.test(id)) return c.json({ error: 'No encontrado' }, 404);
  const b = await validateBody(c, ConfirmarSchema);
  if (b instanceof Response) return b;

  const client: pkg.PoolClient = await db.connect();
  try {
    await client.query('BEGIN');
    const { rows: [pago] } = await client.query(`SELECT * FROM pagos_online WHERE id = $1 FOR UPDATE`, [id]);
    if (!pago) { await client.query('ROLLBACK'); return c.json({ error: 'Pago no encontrado' }, 404); }
    if (pago.estado !== 'informado') {
      await client.query('ROLLBACK');
      return c.json({ error: 'Este pago ya no está pendiente de verificación', estado: pago.estado }, 409);
    }
    const { rows: [op] } = await client.query(
      `SELECT id, numero, cliente_id, estado FROM operaciones WHERE id = $1 FOR UPDATE`, [pago.operacion_id]);
    if (!op || !(ESTADOS_VENDIDOS as readonly string[]).includes(op.estado)) {
      await client.query('ROLLBACK');
      return c.json({ error: 'El presupuesto ya no está aprobado: no se puede registrar el pago' }, 409);
    }
    // Saldo recalculado AHORA, con la operación bloqueada (serializa contra otros recibos y pagos de la misma operación).
    const { rows: [cob] } = await client.query(`SELECT saldo FROM operacion_cobranza WHERE operacion_id = $1`, [op.id]);
    const saldo = Number(cob?.saldo ?? 0);

    const montoInformado = Number(pago.monto);
    const monto = redondear2(b.monto ?? montoInformado);

    // Descuento por transferencia: se conserva la proporción de lo informado (si se editó el monto, se escala).
    const pctPago = Number(pago.descuento_pct ?? 0);
    const listaPago = Number(pago.monto_lista ?? pago.monto);
    let montoLista = monto, montoDescuento = 0, descuentoPct = 0;
    if (pctPago > 0 && listaPago > montoInformado + 0.004 && montoInformado > 0) {
      montoLista = redondear2(monto * listaPago / montoInformado);
      montoDescuento = redondear2(montoLista - monto);
      descuentoPct = pctPago;
    }

    // El saldo baja por lo cobrado + el descuento: se compara el valor de LISTA que cancela este pago, no lo transferido.
    if (montoLista > saldo + 0.01 && !b.aceptar_excedente) {
      await client.query('ROLLBACK');
      return c.json({
        error: `El pago cancela $ ${montoLista.toLocaleString('es-AR')} y el saldo del presupuesto es $ ${Math.max(saldo, 0).toLocaleString('es-AR')}`,
        codigo: 'excede_saldo', saldo: Math.max(saldo, 0),
      }, 409);
    }
    const excedente = montoLista > saldo + 0.01 ? redondear2(montoLista - Math.max(saldo, 0)) : 0;
    if (excedente > 0) {
      await tareaInternaMP(client,
        `MUY IMPORTANTE · Pago por transferencia de ${op.numero} excede el saldo por $${excedente.toLocaleString('es-AR')}: devolver o dejar a favor`,
        `Transferencia verificada por $${monto.toLocaleString('es-AR')} (cancela $${montoLista.toLocaleString('es-AR')} de lista; pago ${pago.id}) y el saldo era $${Math.max(saldo, 0).toLocaleString('es-AR')}. El recibo se creó por el total.`);
    }
    const referencia = (b.nro_operacion ?? pago.nro_operacion ?? '').trim() || null;
    const tipoTxt = pago.tipo === 'sena' ? 'Seña' : 'Pago total';
    const { recibo, reserva } = await crearRecibo(client, {
      cliente_id: op.cliente_id,
      operacion_id: op.id,
      monto_total: monto,
      monto_lista: montoLista,
      monto_descuento: montoDescuento,
      descuento_pct: descuentoPct,
      bonificacion_presupuesto_monto: 0,
      forma_pago: 'Transferencia',
      forma_pago_alternativa_id: montoDescuento > 0 ? (pago.forma_pago_alternativa_id ?? null) : null,
      referencia_pago: referencia ?? undefined,
      concepto: `Transferencia verificada — ${tipoTxt} proforma ${numeroProforma(op.numero)}`,
      notas: b.nota?.trim() || undefined,
      fecha: b.fecha || hoyAR(),
      items: [],
      // El comprobante queda en el pago (privado): recibos.comprobantes se sirve público, no se copia la ruta.
      comprobantes: [],
    }, { userId: user?.id ?? null, userRol: user?.rol ?? null });

    const datos = { ...(pago.datos ?? {}), monto_informado: montoInformado, nota_verificacion: b.nota?.trim() || null, ...(excedente > 0 ? { excedente } : {}) };
    await client.query(`
      UPDATE pagos_online SET estado = 'aprobado', monto_pagado = $2, nro_operacion = $3, verificado_por = $4, verificado_at = now(),
        aprobado_at = now(), recibo_id = $5, notif_leida = true, datos = $6, updated_at = now()
      WHERE id = $1`, [id, monto, referencia, user?.id ?? null, recibo.id, JSON.stringify(datos)]);
    await client.query('COMMIT');

    await cerrarCompromisosSiSaldado(op.id);
    registrarActividad(c, {
      entidad: 'recibo', entidad_id: recibo.id as string, entidad_numero: recibo.numero as string, accion: 'crear',
      detalle: `Transferencia verificada $${monto.toLocaleString('es-AR')}${excedente > 0 ? ` (excede el saldo por $${excedente.toLocaleString('es-AR')})` : ''}`,
      meta: { pago_online_id: id, origen: pago.origen, monto_informado: montoInformado },
    });
    registrarActividad(c, {
      entidad: 'presupuesto', entidad_id: op.id, entidad_numero: op.numero, accion: 'editar',
      detalle: `Pago por transferencia confirmado: ${moneda(monto)} (recibo ${recibo.numero})`,
    });

    // WhatsApp al cliente: texto pago_confirmado + PDF del recibo (best-effort: el pago ya está registrado).
    const { rows: [cl] } = await db.query(
      `SELECT id, nombre, apellido, razon_social, tipo_persona, telefono FROM clientes WHERE id = $1`, [op.cliente_id]);
    let whatsapp: EstadoWhatsapp = 'sin_telefono';
    if (cl?.telefono) {
      try {
        const caption = await textoPlantilla('pago_confirmado',
          { nombre: nombreCliente(cl), monto: moneda(monto), numero: numeroProforma(op.numero) },
          `Hola ${nombreCliente(cl)}, ya acreditamos tu pago de ${moneda(monto)} por la proforma *${numeroProforma(op.numero)}*. ¡Gracias!`);
        const envio = await generarYEnviarReciboWhatsapp(recibo.id as string, { caption });
        whatsapp = envio.ok ? 'enviado' : 'fallo';
        if (envio.ok) {
          db.query(`INSERT INTO interacciones (cliente_id, operacion_id, tipo, descripcion, created_by) VALUES ($1,$2,'recibo_enviado',$3,$4)`,
            [op.cliente_id, op.id, `Pago confirmado: recibo ${recibo.numero} enviado por WhatsApp`, user?.id ?? null])
            .catch(err => console.error('[crm] interacción:', err));
        }
      } catch (err) {
        console.error('[pagos-online] WhatsApp de confirmación:', err instanceof Error ? err.message : err);
        whatsapp = 'fallo';
      }
    }
    return c.json({ recibo: { id: recibo.id, numero: recibo.numero }, whatsapp, excedente, reserva });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err instanceof ReciboError) return c.json({ error: err.message, ...err.extra }, err.status);
    if (err instanceof BonificacionError) return c.json({ error: err.message }, 409);
    throw err;
  } finally {
    client.release();
  }
});

// ── POST /:id/rechazar (admin) ─────────────────────────────────────────────────────────────────────────────────────
const RechazarSchema = z.object({
  motivo: z.enum(['no_llego', 'monto_distinto', 'ilegible', 'otro']),
  detalle: z.string().max(300).optional().nullable(),
}).refine(v => v.motivo !== 'otro' || (v.detalle?.trim().length ?? 0) >= 3, { message: 'Contale al cliente el motivo', path: ['detalle'] });

pagosOnline.post('/:id/rechazar', async (c) => {
  const user = c.get('user') as Usuario;
  const { id } = c.req.param();
  if (!UUID_RE.test(id)) return c.json({ error: 'No encontrado' }, 404);
  const b = await validateBody(c, RechazarSchema);
  if (b instanceof Response) return b;
  const motivoTxt = b.motivo === 'otro' ? b.detalle!.trim() : (b.detalle?.trim() ? `${MOTIVOS_RECHAZO[b.motivo]}. ${b.detalle.trim()}` : MOTIVOS_RECHAZO[b.motivo]);

  const client: pkg.PoolClient = await db.connect();
  let pago, op;
  try {
    await client.query('BEGIN');
    ({ rows: [pago] } = await client.query(`SELECT * FROM pagos_online WHERE id = $1 FOR UPDATE`, [id]));
    if (!pago) { await client.query('ROLLBACK'); return c.json({ error: 'Pago no encontrado' }, 404); }
    if (pago.estado !== 'informado') {
      await client.query('ROLLBACK');
      return c.json({ error: 'Este pago ya no está pendiente de verificación', estado: pago.estado }, 409);
    }
    await client.query(`
      UPDATE pagos_online SET estado = 'rechazado', motivo_rechazo = $2, verificado_por = $3, verificado_at = now(),
        notif_leida = true, updated_at = now() WHERE id = $1`, [id, motivoTxt, user?.id ?? null]);
    ({ rows: [op] } = await client.query(`SELECT id, numero, cliente_id FROM operaciones WHERE id = $1`, [pago.operacion_id]));
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  registrarActividad(c, {
    entidad: 'presupuesto', entidad_id: op.id, entidad_numero: op.numero, accion: 'editar',
    detalle: `Pago por transferencia rechazado: ${moneda(Number(pago.monto))} — ${motivoTxt}`,
    meta: { pago_online_id: id, motivo: b.motivo },
  });

  const { rows: [cl] } = await db.query(
    `SELECT id, nombre, apellido, razon_social, tipo_persona, telefono FROM clientes WHERE id = $1`, [op.cliente_id]);
  const token = await tokenRevisionVigente(db, op.id).catch(() => null);
  const link = token ? linkDePago(token) : 'Escribinos y te enviamos un link nuevo para volver a pagar.';
  const texto = await textoPlantilla('pago_rechazado',
    { nombre: nombreCliente(cl), monto: moneda(Number(pago.monto)), numero: numeroProforma(op.numero), motivo: motivoTxt, link },
    `Hola ${nombreCliente(cl)}, no pudimos acreditar tu pago de ${moneda(Number(pago.monto))} por la proforma *${numeroProforma(op.numero)}*.\n\nMotivo: ${motivoTxt}\n\n${link}`);
  const whatsapp = await enviarTextoBestEffort(cl?.telefono, texto);
  if (whatsapp === 'enviado') {
    db.query(`INSERT INTO interacciones (cliente_id, operacion_id, tipo, descripcion, created_by) VALUES ($1,$2,'whatsapp',$3,$4)`,
      [op.cliente_id, op.id, `Pago por transferencia no acreditado (${motivoTxt}): aviso enviado por WhatsApp`, user?.id ?? null])
      .catch(err => console.error('[crm] interacción:', err));
  }
  return c.json({ ok: true, whatsapp });
});

// ── POST /operacion/:id/informar (admin y vendedor) — comprobante que llegó por WhatsApp ───────────────────────────
pagosOnline.post('/operacion/:id/informar', async (c) => {
  const user = c.get('user') as Usuario;
  const { id } = c.req.param();
  if (!UUID_RE.test(id)) return c.json({ error: 'No encontrado' }, 404);
  const form = await c.req.formData().catch(() => null);
  if (!form) return c.json({ error: 'Se esperaba un formulario con el comprobante' }, 400);
  const archivo = form.get('comprobante');
  if (!(archivo instanceof File) || archivo.size === 0) return c.json({ error: 'Adjuntá el comprobante (foto o PDF)' }, 400);
  const tipoIn = String(form.get('tipo') ?? '');
  const montoIn = String(form.get('monto') ?? '').trim();
  const nroOp = String(form.get('nro_operacion') ?? '').trim().slice(0, 100) || null;
  const nota = String(form.get('nota') ?? '').trim().slice(0, 500) || null;
  if (!['sena', 'total', ''].includes(tipoIn)) return c.json({ error: 'Tipo de pago inválido' }, 400);
  if (!tipoIn && !montoIn) return c.json({ error: 'Elegí seña, total o ingresá el monto' }, 400);
  let montoLibre: number | null = null;
  if (montoIn) {
    montoLibre = Number(montoIn.replace(',', '.'));
    if (!Number.isFinite(montoLibre) || montoLibre <= 0 || montoLibre > 1e10 || Math.abs(montoLibre * 100 - Math.round(montoLibre * 100)) > 1e-6) {
      return c.json({ error: 'El monto debe ser mayor a 0 y tener hasta 2 decimales' }, 400);
    }
  }

  const { rows: [op] } = await db.query(`SELECT id, numero, estado FROM operaciones WHERE id = $1`, [id]);
  if (!op) return c.json({ error: 'Presupuesto no encontrado' }, 404);
  if (!(ESTADOS_VENDIDOS as readonly string[]).includes(op.estado)) {
    return c.json({ error: 'El presupuesto todavía no está aprobado' }, 409);
  }

  let guardado;
  try {
    guardado = await guardarComprobante(Buffer.from(await archivo.arrayBuffer()), archivo.name);
  } catch (err) {
    if (err instanceof ArchivoError) return c.json({ error: err.message }, err.status);
    throw err;
  }
  const borrarArchivo = () => { const abs = rutaPrivadaAbsoluta(guardado.ruta); if (abs) unlink(abs).catch(() => {}); };

  const client: pkg.PoolClient = await db.connect();
  const preferencias: string[] = [];
  try {
    await client.query('BEGIN');
    await client.query(`SELECT id FROM operaciones WHERE id = $1 FOR UPDATE`, [id]);
    const { rows: [yaInformado] } = await client.query(
      `SELECT id FROM pagos_online WHERE operacion_id = $1 AND estado = 'informado'`, [id]);
    if (yaInformado) {
      await client.query('ROLLBACK'); borrarArchivo();
      return c.json({ error: 'Ya hay una transferencia informada esperando verificación para este presupuesto' }, 409);
    }
    const { rows: [rep] } = await client.query(
      `SELECT po.id, o.numero FROM pagos_online po JOIN operaciones o ON o.id = po.operacion_id
       WHERE po.comprobante_hash = $1 AND po.estado IN ('informado', 'aprobado') LIMIT 1`, [guardado.hash]);
    if (rep) {
      await client.query('ROLLBACK'); borrarArchivo();
      return c.json({ error: `Este comprobante ya se usó en un pago de ${numeroProforma(rep.numero)}` }, 409);
    }

    const op$ = await opcionesDePago(client, id);
    let tipo: 'sena' | 'total', monto: number, montoLista: number | null = null, pct = 0, altId: string | null = null;
    if (montoLibre != null) {
      monto = redondear2(montoLibre);
      tipo = monto >= op$.saldo - 0.01 ? 'total' : 'sena';
    } else if (tipoIn === 'sena') {
      if (!op$.transferencia.sena) { await client.query('ROLLBACK'); borrarArchivo(); return c.json({ error: 'No hay seña para pagar: el presupuesto no tiene saldo disponible' }, 409); }
      tipo = 'sena'; monto = op$.transferencia.sena.monto;
    } else {
      const t = op$.transferencia.total;
      if (!t) { await client.query('ROLLBACK'); borrarArchivo(); return c.json({ error: 'No hay saldo disponible para pagar' }, 409); }
      tipo = 'total'; monto = t.monto; montoLista = t.monto_lista; pct = t.descuento_pct;
      altId = pct > 0 || op$.transferencia.descuento_origen === 'alternativa' ? op$.transferencia.forma_pago_alternativa_id : null;
    }

    // Se vencen las preferencias de Mercado Pago pendientes: no se puede pagar dos veces lo mismo.
    const { rows: viejas } = await client.query(
      `SELECT id, mp_preference_id FROM pagos_online WHERE operacion_id = $1 AND estado = 'pendiente'`, [id]);
    for (const v of viejas) {
      if (v.mp_preference_id) preferencias.push(v.mp_preference_id);
      await client.query(`UPDATE pagos_online SET estado = 'cancelado', updated_at = now() WHERE id = $1`, [v.id]);
    }
    const { rows: [rev] } = await client.query(
      `SELECT id FROM operacion_revisiones WHERE operacion_id = $1 ORDER BY revision DESC LIMIT 1`, [id]);
    const { rows: [nuevo] } = await client.query(`
      INSERT INTO pagos_online (operacion_id, revision_id, tipo, monto, estado, canal, comprobantes, comprobante_hash, nro_operacion,
        descuento_pct, monto_lista, forma_pago_alternativa_id, origen, informado_at, notif_leida, datos)
      VALUES ($1,$2,$3,$4,'informado','transferencia',$5,$6,$7,$8,$9,$10,'whatsapp_operador',now(),$11,$12) RETURNING id`,
      [id, rev?.id ?? null, tipo, monto, JSON.stringify([guardado.ruta]), guardado.hash, nroOp, pct, montoLista, altId,
       user?.rol === 'admin', JSON.stringify({ nota_operador: nota, registrado_por: user?.nombre ?? null })]);
    await client.query('COMMIT');
    for (const p of preferencias) await vencerPreferencia(p);

    registrarActividad(c, {
      entidad: 'presupuesto', entidad_id: op.id, entidad_numero: op.numero, accion: 'editar',
      detalle: `Transferencia informada por WhatsApp registrada: ${moneda(monto)} (a verificar)`,
      meta: { pago_online_id: nuevo.id },
    });
    return c.json({ id: nuevo.id, tipo, monto, estado: 'informado' }, 201);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    borrarArchivo();
    if ((err as { code?: string }).code === '23505') {
      return c.json({ error: 'Ya hay una transferencia informada esperando verificación para este presupuesto' }, 409);
    }
    throw err;
  } finally {
    client.release();
  }
});

// ── POST /operacion/:id/link-de-pago (admin y vendedor) ────────────────────────────────────────────────────────────
pagosOnline.post('/operacion/:id/link-de-pago', async (c) => {
  const user = c.get('user') as Usuario;
  const { id } = c.req.param();
  if (!UUID_RE.test(id)) return c.json({ error: 'No encontrado' }, 404);
  const { rows: [op] } = await db.query(`
    SELECT o.id, o.numero, o.estado, o.cliente_id, cl.nombre, cl.apellido, cl.razon_social, cl.tipo_persona, cl.telefono,
           COALESCE((SELECT saldo FROM operacion_cobranza WHERE operacion_id = o.id), 0) AS saldo
    FROM operaciones o JOIN clientes cl ON cl.id = o.cliente_id WHERE o.id = $1`, [id]);
  if (!op) return c.json({ error: 'Presupuesto no encontrado' }, 404);
  if (!(ESTADOS_VENDIDOS as readonly string[]).includes(op.estado)) {
    return c.json({ error: 'El presupuesto todavía no está aprobado' }, 409);
  }
  if (Number(op.saldo) <= 0.01) return c.json({ error: 'El presupuesto no tiene saldo para pagar' }, 409);
  if (!op.telefono) return c.json({ error: 'El cliente no tiene teléfono registrado' }, 422);
  const token = await tokenRevisionVigente(db, id);
  if (!token) return c.json({ error: 'Reenviá la proforma para generar un link nuevo' }, 409);

  const link = linkDePago(token);
  const numero = numeroProforma(op.numero);
  const texto = await textoPlantilla('link_de_pago',
    { nombre: nombreCliente(op), numero, monto: moneda(Number(op.saldo)), link },
    `Hola ${nombreCliente(op)}, te dejamos el link para pagar tu pedido *${numero}* (saldo ${moneda(Number(op.saldo))}):\n${link}`);
  const envio = await enviarWhatsapp(op.telefono, texto);
  if (!envio.ok) return c.json({ error: envio.error }, envio.status as 422 | 500 | 502);

  db.query(`INSERT INTO interacciones (cliente_id, operacion_id, tipo, descripcion, created_by) VALUES ($1,$2,'whatsapp',$3,$4)`,
    [op.cliente_id, id, `Link de pago de ${numero} enviado por WhatsApp (${envio.numero})`, user?.id ?? null])
    .catch(err => console.error('[crm] interacción:', err));
  registrarActividad(c, {
    entidad: 'presupuesto', entidad_id: id, entidad_numero: op.numero, accion: 'enviar', detalle: 'Link de pago enviado por WhatsApp',
  });
  return c.json({ ok: true });
});

export default pagosOnline;
