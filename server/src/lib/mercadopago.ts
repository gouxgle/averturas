import { createHmac, timingSafeEqual } from 'node:crypto';
import { db } from '../db.js';
import { hoyAR } from './fechas.js';
import { crearRecibo, cerrarCompromisosSiSaldado, generarYEnviarReciboWhatsapp } from './recibos.js';
import { registrarActividadSistema } from './actividad.js';

/**
 * Pagos online con Mercado Pago (Checkout Pro). Las credenciales viven SOLO en el entorno
 * (MP_ACCESS_TOKEN, MP_WEBHOOK_SECRET); en la base queda únicamente el interruptor y los parámetros.
 * Nunca se loguea ni se devuelve el token.
 */

const apiUrl = () => (process.env.MP_API_URL || 'https://api.mercadopago.com').replace(/\/+$/, '');
const token = () => process.env.MP_ACCESS_TOKEN || '';

export function credencialesMP(): { configuradas: boolean; modo: 'prueba' | 'produccion' | null; webhook_secret: boolean } {
  const t = token();
  const modo = t.startsWith('TEST-') ? 'prueba' : t.startsWith('APP_USR-') ? 'produccion' : null;
  return { configuradas: !!t, modo, webhook_secret: !!process.env.MP_WEBHOOK_SECRET };
}

/** Lo que tiene de común el pool y un client de transacción. */
export type Queryable = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };

/** Horas que vive una preferencia de pago (`expiration_date_to`); también el tope para reutilizar su URL. */
export const PREFERENCIA_VIGENCIA_HORAS = 48;

const redondear2 = (n: number) => Math.round(n * 100) / 100;

export class MPError extends Error {
  constructor(message: string, public status: number) { super(message); this.name = 'MPError'; }
}

async function mpFetch(path: string, init?: RequestInit): Promise<unknown> {
  const resp = await fetch(`${apiUrl()}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token()}`, ...(init?.headers ?? {}) },
    signal: AbortSignal.timeout(15_000),
  });
  if (!resp.ok) {
    // Solo el status: el cuerpo de error de MP puede traer datos del pagador.
    throw new MPError(`Mercado Pago respondió ${resp.status} en ${init?.method ?? 'GET'} ${path.split('?')[0]}`, resp.status);
  }
  return resp.json();
}

export interface PreferenciaInput {
  pagoId: string;
  operacionNumero: string;
  tipo: 'sena' | 'total';
  monto: number;
  cuotasMax: number;
  tokenRevision: string;
}

export async function crearPreferencia(p: PreferenciaInput): Promise<{ id: string; url: string }> {
  const base = (process.env.APP_URL ?? '').replace(/\/+$/, '');
  const volver = (r: string) => `${base}/p/${p.tokenRevision}?pago=${r}`;
  const body = {
    items: [{
      title: `Proforma ${p.operacionNumero} — ${p.tipo === 'sena' ? 'Seña' : 'Saldo'}`,
      quantity: 1,
      unit_price: p.monto,
      currency_id: 'ARS',
    }],
    external_reference: p.pagoId,
    notification_url: `${base}/api/pub/mp/webhook`,
    back_urls: { success: volver('ok'), pending: volver('pendiente'), failure: volver('error') },
    auto_return: 'approved',
    payment_methods: { installments: p.cuotasMax },
    statement_descriptor: 'CESAR BRITEZ',
    expires: true,
    expiration_date_to: new Date(Date.now() + PREFERENCIA_VIGENCIA_HORAS * 3600_000).toISOString(),
  };
  const r = await mpFetch('/checkout/preferences', { method: 'POST', body: JSON.stringify(body) }) as
    { id?: string; init_point?: string; sandbox_init_point?: string };
  const url = credencialesMP().modo === 'prueba' ? r.sandbox_init_point : r.init_point;
  if (!r.id || !url) throw new Error('Mercado Pago no devolvió la preferencia de pago');
  return { id: r.id, url };
}

/** Vence una preferencia ya creada (best-effort: nunca lanza; si MP falla, la preferencia sigue viva hasta su vencimiento). */
export async function vencerPreferencia(id: string): Promise<boolean> {
  try {
    await mpFetch(`/checkout/preferences/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify({ expires: true, expiration_date_to: new Date().toISOString() }),
    });
    return true;
  } catch (err) {
    console.error('[mp] vencer preferencia:', err instanceof Error ? err.message : err);
    return false;
  }
}

export interface PagoMP {
  id: number | string;
  status: string;
  status_detail?: string | null;
  external_reference?: string | null;
  transaction_amount?: number;
  installments?: number | null;
  payment_type_id?: string | null;
  payment_method_id?: string | null;
  transaction_details?: { net_received_amount?: number } | null;
  fee_details?: { type?: string; amount?: number; fee_payer?: string }[] | null;
  [k: string]: unknown;
}

export async function obtenerPago(id: string | number): Promise<PagoMP> {
  return await mpFetch(`/v1/payments/${encodeURIComponent(String(id))}`) as PagoMP;
}

/** Firma del webhook: header `x-signature` = "ts=...,v1=..." sobre `id:<data.id>;request-id:<x-request-id>;ts:<ts>;`. */
export function validarFirmaWebhook(e: { xSignature?: string | null; xRequestId?: string | null; dataId?: string | null }): boolean {
  const secret = process.env.MP_WEBHOOK_SECRET;
  if (!secret || !e.xSignature || !e.dataId) return false;
  let ts = '', v1 = '';
  for (const parte of e.xSignature.split(',')) {
    const i = parte.indexOf('=');
    if (i < 0) continue;
    const k = parte.slice(0, i).trim(), v = parte.slice(i + 1).trim();
    if (k === 'ts') ts = v; else if (k === 'v1') v1 = v;
  }
  if (!ts || !v1) return false;
  const id = /^[a-z0-9]+$/i.test(e.dataId) ? e.dataId.toLowerCase() : e.dataId;
  const manifest = `id:${id};request-id:${e.xRequestId ?? ''};ts:${ts};`;
  const esperado = createHmac('sha256', secret).update(manifest).digest('hex');
  const a = Buffer.from(esperado), b = Buffer.from(v1);
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface OpcionesPago {
  saldo: number;
  cobrado: number;
  sena_pct: number;
  sena_monto: number | null;
  total_monto: number;
  cuotas_max: number;
}

/** Montos que se le ofrecen al cliente. SIEMPRE se calculan en el servidor. */
export async function calcularOpciones(operacionId: string, q: Queryable = db): Promise<OpcionesPago> {
  // En secuencia: un client de transacción no admite consultas en paralelo.
  const { rows: [cob] } = await q.query(`SELECT saldo, cobrado FROM operacion_cobranza WHERE operacion_id = $1`, [operacionId]);
  const { rows: [emp] } = await q.query(`SELECT mp_sena_pct, mp_cuotas_max FROM empresa ORDER BY updated_at DESC LIMIT 1`);
  const saldo = Number(cob?.saldo ?? 0);
  const cobrado = Number(cob?.cobrado ?? 0);
  const pct = Number(emp?.mp_sena_pct ?? 50);
  const base = saldo + cobrado;
  const objetivo = Math.round(base * pct / 100);
  const faltaSena = Math.min(saldo, objetivo - cobrado);
  return {
    saldo: redondear2(saldo),
    cobrado: redondear2(cobrado),
    sena_pct: pct,
    sena_monto: faltaSena > 0.009 ? redondear2(faltaSena) : null,
    total_monto: redondear2(saldo),
    cuotas_max: Number(emp?.mp_cuotas_max ?? 3),
  };
}

/** Config de empresa + credenciales: ¿se puede cobrar online? */
export async function pagoOnlineActivo(): Promise<boolean> {
  // Sin la clave del webhook MP cobraría pero el aviso daría 401: exigimos ambas credenciales.
  const cred = credencialesMP();
  if (!cred.configuradas || !cred.webhook_secret) return false;
  const { rows: [e] } = await db.query(`SELECT mp_habilitado FROM empresa ORDER BY updated_at DESC LIMIT 1`);
  return !!e?.mp_habilitado;
}

const ESTADO_SEGUN_MP: Record<string, string> = {
  approved: 'aprobado',
  authorized: 'en_proceso', in_process: 'en_proceso', pending: 'en_proceso', in_mediation: 'en_proceso',
  rejected: 'rechazado',
  cancelled: 'cancelado',
  refunded: 'reembolsado',
  charged_back: 'contracargo',
};

type Q = Queryable;

/** Tarea interna de prioridad alta, deduplicada: un reenvío del webhook no crea otra igual (misma descripción y notas, sin completar). */
export async function tareaInternaMP(q: Q, descripcion: string, notas: string): Promise<void> {
  await q.query(`
    INSERT INTO tareas (ambito, categoria, prioridad, tipo_accion, vencimiento, descripcion, notas, created_by)
    SELECT 'interna', 'otro', 'alta', 'nota', CURRENT_DATE, $1::text, $2::text, NULL
    WHERE NOT EXISTS (SELECT 1 FROM tareas WHERE ambito = 'interna' AND descripcion = $1::text AND notas = $2::text AND completada = false)`,
    [descripcion, notas]);
}

export interface ResultadoProceso { estado: string | null; pagoId: string | null; operacionId: string | null }

/**
 * Trae el pago a MP (la fuente de verdad: nunca se confía en lo que dice el webhook o el cliente) y deja
 * pagos_online al día. Idempotente: si el pago ya generó su recibo, procesarlo de nuevo no crea otro.
 * No anula recibos solos: un reembolso o contracargo deja una tarea de prioridad alta para que lo revisen.
 */
export async function procesarPago(paymentId: string | number, opts?: { operacionId?: string }): Promise<ResultadoProceso> {
  const mp = await obtenerPago(paymentId);
  const ref = mp.external_reference;
  if (!ref || !/^[0-9a-f-]{36}$/i.test(ref)) return { estado: null, pagoId: null, operacionId: null };

  const mpId = String(mp.id);
  const nuevo = ESTADO_SEGUN_MP[mp.status] ?? 'en_proceso';
  const monto = Number(mp.transaction_amount ?? 0);
  const neto = mp.transaction_details?.net_received_amount;
  const comision = (mp.fee_details ?? [])
    .filter(f => f.fee_payer !== 'payer')
    .reduce((s, f) => s + Number(f.amount ?? 0), 0);
  const medio = [mp.payment_type_id, mp.payment_method_id].filter(Boolean).join(' · ') || null;

  const client = await db.connect();
  let reciboCreado: { id: string; numero: string; operacionId: string; clienteId: string; tipo: string } | null = null;
  let resultado: ResultadoProceso;
  try {
    await client.query('BEGIN');
    const { rows: [pago] } = await client.query(`SELECT * FROM pagos_online WHERE id = $1 FOR UPDATE`, [ref]);
    // Sin pago propio, o (confirmación desde el link) un pago de OTRA operación: no se toca nada.
    if (!pago || (opts?.operacionId && pago.operacion_id !== opts.operacionId)) {
      await client.query('ROLLBACK');
      return { estado: null, pagoId: null, operacionId: null };
    }

    const { rows: [op] } = await client.query(
      `SELECT o.numero, o.cliente_id FROM operaciones o WHERE o.id = $1`, [pago.operacion_id]);

    // Otro intento de pago distinto del que ya guardamos para esta preferencia.
    const otroPago = pago.mp_payment_id && pago.mp_payment_id !== mpId;
    let estado: string = pago.estado;
    let recibo_id: string | null = pago.recibo_id;
    let aprobadoAt = pago.aprobado_at;
    let notif = pago.notif_leida;
    let actualizar = true;
    let excedente: number | null = pago.datos?.excedente ?? null; // se conserva si el webhook se reenvía

    if (otroPago && (pago.estado === 'aprobado' || pago.estado === 'reembolsado' || pago.estado === 'contracargo')) {
      // Ya hay un pago aprobado para esta preferencia. Un segundo pago aprobado sería un cobro doble.
      actualizar = false;
      if (nuevo === 'aprobado') {
        await tareaInternaMP(client,
          `MUY IMPORTANTE · Mercado Pago cobró dos veces la misma seña/pago de ${op?.numero}: revisar y devolver uno`,
          `Pagos de Mercado Pago ${pago.mp_payment_id} y ${mpId} para la misma preferencia. Solo el primero generó recibo.`);
      }
    } else if (otroPago && ['rechazado', 'cancelado'].includes(nuevo) && pago.estado === 'en_proceso') {
      actualizar = false; // un intento viejo rechazado no pisa al que está en curso
    }

    if (actualizar) {
      if (pago.estado === 'aprobado' || pago.estado === 'reembolsado' || pago.estado === 'contracargo') {
        if (nuevo === 'reembolsado' || nuevo === 'contracargo') {
          if (pago.estado !== nuevo) {
            estado = nuevo; notif = false;
            const { rows: [rec] } = pago.recibo_id
              ? await client.query(`SELECT numero FROM recibos WHERE id = $1`, [pago.recibo_id])
              : { rows: [] as { numero: string }[] };
            await tareaInternaMP(client,
              `MUY IMPORTANTE · Mercado Pago ${nuevo === 'reembolsado' ? 'devolvió' : 'hizo un contracargo de'} el pago de ${op?.numero} (recibo ${rec?.numero ?? 's/n'}): revisar`,
              `Mercado Pago pasó el pago ${mpId} a "${mp.status}". El recibo ${rec?.numero ?? ''} NO se anuló solo: ` +
                `si corresponde, anulalo desde Recibos y registrá la devolución del dinero.`);
          }
        }
        // aprobado + cualquier otro estado: no se degrada
      } else if (nuevo === 'aprobado') {
        estado = 'aprobado'; aprobadoAt = aprobadoAt ?? new Date(); notif = false;
        if (!recibo_id) {
          // Saldo ANTES del recibo (con la operación bloqueada: serializa contra otros pagos de la misma operación).
          await client.query(`SELECT id FROM operaciones WHERE id = $1 FOR UPDATE`, [pago.operacion_id]);
          const { rows: [cob] } = await client.query(
            `SELECT saldo FROM operacion_cobranza WHERE operacion_id = $1`, [pago.operacion_id]);
          const saldoActual = Number(cob?.saldo ?? 0);
          if (monto > saldoActual + 0.01) {
            excedente = redondear2(monto - Math.max(saldoActual, 0));
            await tareaInternaMP(client,
              `MUY IMPORTANTE · Pago online de ${op.numero} excede el saldo por $${excedente.toLocaleString('es-AR')}: devolver desde Mercado Pago o dejar a favor del cliente`,
              `Mercado Pago cobró $${monto.toLocaleString('es-AR')} (pago ${mpId}) y el saldo era $${saldoActual.toLocaleString('es-AR')}. El recibo se creó por el total cobrado.`);
          }
          const tipoTxt = pago.tipo === 'sena' ? 'Seña' : 'Pago total';
          const { recibo } = await crearRecibo(client, {
            cliente_id: op.cliente_id,
            operacion_id: pago.operacion_id,
            monto_total: monto,
            monto_lista: monto,
            monto_descuento: 0,
            descuento_pct: 0,
            bonificacion_presupuesto_monto: 0,
            forma_pago: 'Mercado Pago',
            referencia_pago: mpId,
            concepto: `Pago online Mercado Pago — ${tipoTxt} proforma ${op.numero}`,
            fecha: hoyAR(),
            items: [],
          }, { userId: null });
          recibo_id = recibo.id as string;
          reciboCreado = { id: recibo.id, numero: recibo.numero, operacionId: pago.operacion_id, clienteId: op.cliente_id, tipo: pago.tipo };
        }
      } else if (nuevo === 'reembolsado' || nuevo === 'contracargo') {
        estado = nuevo; // devuelto sin haberse aprobado acá: no hay recibo que revisar
      } else {
        estado = nuevo;
      }

      await client.query(`
        UPDATE pagos_online SET
          estado = $2, mp_payment_id = $3, mp_status = $4, mp_status_detail = $5, medio = $6, cuotas = $7,
          monto_pagado = $8, monto_neto = $9, comision = $10, datos = $11, recibo_id = $12,
          aprobado_at = $13, notif_leida = $14, updated_at = now()
        WHERE id = $1`, [
        pago.id, estado, mpId, mp.status, mp.status_detail ?? null, medio, mp.installments ?? null,
        monto || null, neto ?? null, comision || null, JSON.stringify(excedente != null ? { ...mp, excedente } : mp), recibo_id, aprobadoAt, notif,
      ]);
    }
    await client.query('COMMIT');
    resultado = { estado, pagoId: pago.id, operacionId: pago.operacion_id };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  const rc = reciboCreado as { id: string; numero: string; operacionId: string; clienteId: string; tipo: string } | null;
  if (rc) await despuesDelRecibo(rc, monto);
  return resultado;
}

/** Días sin novedad tras los que un pago de Mercado Pago `en_proceso` se considera huérfano. */
export const EN_PROCESO_HUERFANO_DIAS = 7;

/**
 * Pagos de MP `en_proceso` (ej. efectivo en Rapipago que nunca se pagó) con más de 7 días sin novedad:
 *  - sin `mp_payment_id` (nunca llegó el aviso) → `cancelado`;
 *  - con `mp_payment_id` → se consulta a MP (`procesarPago`, la fuente de verdad: si lo aprobó crea el recibo; si lo
 *    canceló/rechazó lo refleja). Si MP lo sigue dando por pendiente pasados 7 días (la preferencia vive 48 h y los
 *    cupones de efectivo vencen antes) → `cancelado`. Si MP no responde, no se toca (se reintenta en la próxima).
 * `cancelado` es recuperable: si el pago llegara después, el webhook lo pasa a `aprobado` y crea el recibo.
 * Best-effort: nunca lanza. Devuelve cuántos cerró.
 */
export async function vencerEnProcesoHuerfanos(operacionId: string): Promise<number> {
  let cerrados = 0;
  try {
    const { rows } = await db.query(`
      SELECT id, mp_payment_id FROM pagos_online
      WHERE operacion_id = $1 AND canal = 'mercadopago' AND estado = 'en_proceso'
        AND updated_at < now() - make_interval(days => $2::int)`, [operacionId, EN_PROCESO_HUERFANO_DIAS]);
    for (const p of rows) {
      try {
        if (p.mp_payment_id) {
          const r = await procesarPago(p.mp_payment_id);
          if (r.estado !== 'en_proceso') { cerrados++; continue; }
        }
        const { rowCount } = await db.query(
          `UPDATE pagos_online SET estado = 'cancelado', updated_at = now() WHERE id = $1 AND estado = 'en_proceso'`, [p.id]);
        cerrados += rowCount ?? 0;
      } catch (err) {
        console.error('[mp] vencer en_proceso huérfano:', err instanceof Error ? err.message : err);
      }
    }
  } catch (err) {
    console.error('[mp] buscar en_proceso huérfanos:', err instanceof Error ? err.message : err);
  }
  return cerrados;
}

/** Lo que va después del COMMIT del recibo: compromisos, actividad y envío del PDF (best-effort). */
async function despuesDelRecibo(
  rc: { id: string; numero: string; operacionId: string; clienteId: string; tipo: string }, monto: number,
): Promise<void> {
  try { await cerrarCompromisosSiSaldado(rc.operacionId); }
  catch (err) { console.error('[mp] cerrar compromisos:', err); }

  registrarActividadSistema({ id: null, nombre: 'Mercado Pago' }, {
    entidad: 'recibo', entidad_id: rc.id, entidad_numero: rc.numero, accion: 'crear',
    detalle: `Pago online por Mercado Pago de $ ${monto.toLocaleString('es-AR')}`,
    meta: { operacion_id: rc.operacionId, forma_pago: 'Mercado Pago', tipo: rc.tipo },
  });

  try {
    const { rows: [e] } = await db.query(`SELECT mp_enviar_recibo FROM empresa ORDER BY updated_at DESC LIMIT 1`);
    if (!e?.mp_enviar_recibo) return;
    const envio = await generarYEnviarReciboWhatsapp(rc.id);
    if (envio.ok) {
      await db.query(
        `INSERT INTO interacciones (cliente_id, tipo, descripcion, created_by) VALUES ($1, 'whatsapp', $2, NULL)`,
        [envio.cliente_id, `PDF Recibo ${envio.recibo_numero} enviado por WhatsApp (pago online)`]);
    } else {
      console.error('[mp] recibo creado pero no se pudo enviar por WhatsApp:', envio.error);
    }
  } catch (err) {
    console.error('[mp] enviar recibo por WhatsApp:', err);
  }
}
