import { calcularOpciones, type Queryable } from './mercadopago.js';

/**
 * Opciones de pago del portal del cliente (Mercado Pago y transferencia). SIEMPRE se calculan en el servidor:
 * el navegador solo elige tipo ('sena' | 'total') y medio.
 *
 * Reglas:
 *  - Saldo disponible para pagar = saldo de la operación − lo ya informado por transferencia (a verificar) −
 *    lo que Mercado Pago tiene `en_proceso`, para no pedir dos veces lo mismo (`en_verificacion` y `en_proceso`
 *    se devuelven aparte para mostrarlos).
 *  - Seña: igual en ambos medios (a precio de lista), la calcula `calcularOpciones` (% sobre saldo + cobrado)
 *    y se acota al saldo disponible.
 *  - Total por Mercado Pago: el saldo disponible, sin descuento.
 *  - Total por transferencia: el saldo disponible con el descuento por transferencia. El % sale de la alternativa de
 *    `operacion_formas_pago` cuyo nombre (sin tildes ni mayúsculas) contiene "transferencia" — aunque sea 0 % — y, si el
 *    presupuesto no la ofrece, de `empresa.transf_descuento_pct`. La seña por transferencia NO tiene descuento.
 *  - El descuento recae SOLO sobre la parte de productos del saldo, igual que el descuento por forma de pago de los
 *    recibos (sin instalación ni envío; la bonificación del presupuesto ya está fuera de esa base):
 *        base = disponible × (productos − bonificación) / (productos − bonificación + instalación + envío)
 *        descuento = base × pct, redondeado a 2 decimales
 *    y nunca pasa de lo que el recibo permitiría (pct × (productos − bonificación) menos lo que recibos anteriores ya
 *    descontaron por forma de pago). Es siempre ≤ al máximo que valida `crearRecibo`.
 */

const redondear2 = (n: number) => Math.round(n * 100) / 100;

/** Minúsculas y sin tildes, para reconocer "Transferencia", "TRANSFERENCIA bancaria", etc. */
export const normalizarNombre = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export interface MontoTotal { monto_lista: number; descuento_pct: number; monto: number }
export interface OpcionMedio { sena: { monto: number } | null; total: MontoTotal | null }

export interface OpcionesDePago {
  saldo: number;
  cobrado: number;
  /** Transferencias informadas, todavía no verificadas por un administrador. */
  en_verificacion: number;
  /** Pagos de Mercado Pago `en_proceso` (ej. efectivo sin acreditar). */
  en_proceso: number;
  /** saldo − en_verificacion − en_proceso (nunca negativo). */
  disponible: number;
  sena_pct: number;
  cuotas_max: number;
  mercadopago: OpcionMedio;
  transferencia: OpcionMedio & {
    /** De dónde sale el %: la alternativa del presupuesto, la configuración general o ninguna (0 %). */
    descuento_origen: 'alternativa' | 'config' | null;
    forma_pago_alternativa_id: string | null;
  };
}

export async function opcionesDePago(q: Queryable, operacionId: string): Promise<OpcionesDePago> {
  const base = await calcularOpciones(operacionId, q);
  const { rows: [op] } = await q.query(
    `SELECT bonificacion_monto, costo_envio FROM operaciones WHERE id = $1`, [operacionId]);
  const { rows: [it] } = await q.query(`
    SELECT COALESCE(SUM(precio_unitario * cantidad), 0) AS productos,
           COALESCE(SUM(CASE WHEN incluye_instalacion THEN precio_instalacion * cantidad ELSE 0 END), 0) AS instalacion
    FROM operacion_items WHERE operacion_id = $1`, [operacionId]);
  const { rows: [pend] } = await q.query(`
    SELECT COALESCE(SUM(COALESCE(monto_lista, monto)) FILTER (WHERE estado = 'informado'), 0) AS informado,
           COALESCE(SUM(monto) FILTER (WHERE estado = 'en_proceso'), 0) AS en_proceso
    FROM pagos_online WHERE operacion_id = $1`, [operacionId]);
  const { rows: [prev] } = await q.query(`
    SELECT COALESCE(SUM(monto_descuento - bonificacion_presupuesto_monto), 0) AS desc_forma_pago
    FROM recibos WHERE operacion_id = $1 AND estado = 'emitido'`, [operacionId]);
  const { rows: alternativas } = await q.query(
    `SELECT id, nombre, descuento_pct FROM operacion_formas_pago WHERE operacion_id = $1 ORDER BY orden, id`, [operacionId]);
  const { rows: [emp] } = await q.query(`SELECT transf_descuento_pct FROM empresa ORDER BY updated_at DESC LIMIT 1`);

  const enVerificacion = redondear2(Number(pend?.informado ?? 0));
  const enProceso = redondear2(Number(pend?.en_proceso ?? 0));
  const disponible = Math.max(redondear2(base.saldo - enVerificacion - enProceso), 0);

  // Seña: lo que falta para el % pedido, sin pasar de lo disponible.
  const senaMonto = base.sena_monto != null ? Math.min(base.sena_monto, disponible) : null;
  const sena = senaMonto != null && senaMonto > 0.009 ? { monto: redondear2(senaMonto) } : null;
  const total = (descuentoPct: number, descuento: number): MontoTotal | null =>
    disponible > 0.009 ? { monto_lista: disponible, descuento_pct: descuentoPct, monto: redondear2(disponible - descuento) } : null;

  // % de transferencia
  const alt = alternativas.find(a => normalizarNombre(String(a.nombre)).includes('transferencia'));
  const pct = alt ? Number(alt.descuento_pct) : Number(emp?.transf_descuento_pct ?? 0);
  const origen: 'alternativa' | 'config' | null = alt ? 'alternativa' : pct > 0 ? 'config' : null;

  // Descuento: solo sobre la parte de productos del saldo.
  const bonif = Number(op?.bonificacion_monto ?? 0);
  const productos = Number(it?.productos ?? 0);
  const productosNeto = Math.max(productos - bonif, 0);
  const totalNeto = productosNeto + Number(it?.instalacion ?? 0) + Number(op?.costo_envio ?? 0);
  let descuento = 0;
  if (pct > 0 && disponible > 0.009 && totalNeto > 0) {
    const baseDescuento = disponible * Math.min(productosNeto / totalNeto, 1);
    const maximo = Math.max(redondear2(productosNeto * pct / 100) - Number(prev?.desc_forma_pago ?? 0), 0);
    descuento = Math.min(redondear2(baseDescuento * pct / 100), maximo, disponible);
  }

  return {
    saldo: base.saldo, cobrado: base.cobrado,
    en_verificacion: enVerificacion, en_proceso: enProceso, disponible,
    sena_pct: base.sena_pct, cuotas_max: base.cuotas_max,
    mercadopago: { sena, total: total(0, 0) },
    transferencia: {
      sena, total: total(descuento > 0 ? pct : 0, descuento),
      descuento_origen: origen, forma_pago_alternativa_id: alt?.id ?? null,
    },
  };
}
