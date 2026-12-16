import { db } from '../db.js';
import { hoyAR } from './fechas.js';

/** Umbrales (en días) de la alarma: alerta ≤ 10, urgente ≤ 3, vencido < 0. */
export const DIAS_ALERTA = 10;
export const DIAS_URGENTE = 3;

export type EstadoVencimiento = 'ok' | 'alerta' | 'urgente' | 'vencido';

/** Estado según los días que faltan (vence_el − hoy en Argentina). */
export function estadoPorDias(dias: number): EstadoVencimiento {
  if (dias < 0) return 'vencido';
  if (dias <= DIAS_URGENTE) return 'urgente';
  if (dias <= DIAS_ALERTA) return 'alerta';
  return 'ok';
}

/** Suma `meses` a una fecha YYYY-MM-DD (si el día no existe en el mes destino, queda el último día: 31/01 + 1 = 28/02). */
export function sumarMeses(fecha: string, meses: number): string {
  const [y, m, d] = fecha.split('-').map(Number);
  const total = (m - 1) + meses;
  const ny = y + Math.floor(total / 12);
  const nm = ((total % 12) + 12) % 12;
  const ultimo = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  const nd = Math.min(d, ultimo);
  return `${String(ny).padStart(4, '0')}-${String(nm + 1).padStart(2, '0')}-${String(nd).padStart(2, '0')}`;
}

/**
 * Registra (una sola vez por vencimiento + fecha de vencimiento + nivel) la alarma que corresponde a
 * cada vencimiento activo. Sin cron: se llama al leer /notificaciones y /vencimientos. Un vencimiento
 * que ya está a 2 días genera "10_dias" y "3_dias" si no existían; uno vencido suma "vencido".
 * Idempotente (ON CONFLICT DO NOTHING). Devuelve cuántos avisos nuevos creó.
 */
export async function sincronizarAvisosVencimientos(hoy: string = hoyAR()): Promise<number> {
  const r = await db.query(
    `INSERT INTO vencimiento_avisos (vencimiento_id, vence_el, nivel)
     SELECT v.id, v.vence_el, n.nivel
     FROM vencimientos_plataforma v
     JOIN LATERAL (VALUES ('10_dias', ${DIAS_ALERTA}), ('3_dias', ${DIAS_URGENTE}), ('vencido', -1)) AS n(nivel, limite)
       ON (v.vence_el - $1::date) <= n.limite
     WHERE v.activo
     ON CONFLICT (vencimiento_id, vence_el, nivel) DO NOTHING`,
    [hoy],
  );
  return r.rowCount ?? 0;
}
