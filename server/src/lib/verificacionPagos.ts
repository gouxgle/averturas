import { db } from '../db.js';
import { enviarWhatsapp } from './whatsapp.js';
import type { Queryable } from './mercadopago.js';

/**
 * Verificación de pagos por transferencia (etapa 3 del portal de pago, docs/pagos-digitales.md):
 * helpers compartidos por `routes/pagosOnline.ts`.
 */

export const redondear2 = (n: number) => Math.round(n * 100) / 100;
export const moneda = (n: number) =>
  Number(n).toLocaleString('es-AR', { style: 'currency', currency: 'ARS', minimumFractionDigits: 0, maximumFractionDigits: 2 });

const PUB_LINK_DIAS = Number(process.env.PUB_LINK_DIAS) > 0 ? Number(process.env.PUB_LINK_DIAS) : 30;

/** Motivos de rechazo (lista cerrada). `otro` exige detalle. */
export const MOTIVOS_RECHAZO = {
  no_llego: 'No encontramos la transferencia en nuestra cuenta',
  monto_distinto: 'El monto transferido no coincide con el que correspondía',
  ilegible: 'El comprobante no se puede leer o está incompleto',
  otro: 'Otro motivo',
} as const;
export type MotivoRechazo = keyof typeof MOTIVOS_RECHAZO;

export function nombreCliente(c: { tipo_persona?: string | null; razon_social?: string | null; nombre?: string | null; apellido?: string | null }): string {
  return c.tipo_persona === 'juridica'
    ? (c.razon_social ?? 'estimado/a')
    : `${c.nombre ?? ''} ${c.apellido ?? ''}`.trim() || 'estimado/a';
}

export const numeroProforma = (numero: string) => numero.replace(/^OP-/, 'PRO-');

/** Texto de una plantilla editable (mensajes_plantilla) con `{{variables}}` reemplazadas; `respaldo` si la clave no existe. */
export async function textoPlantilla(clave: string, vars: Record<string, string>, respaldo: string): Promise<string> {
  const { rows: [tpl] } = await db.query(`SELECT contenido FROM mensajes_plantilla WHERE clave = $1`, [clave]);
  let texto: string = tpl?.contenido || respaldo;
  for (const [k, v] of Object.entries(vars)) texto = texto.replace(new RegExp(`\\{\\{${k}\\}\\}`, 'g'), () => v);
  return texto;
}

/**
 * Token de la revisión de la proforma que el cliente puede abrir para pagar: la última revisión, enviada hace menos de
 * PUB_LINK_DIAS y cuyo contenido coincide con el estado vivo de la operación (si se editó sin reenviar, no sirve). null si no hay.
 */
export async function tokenRevisionVigente(q: Queryable, operacionId: string): Promise<string | null> {
  const { rows: [r] } = await q.query(`
    SELECT token FROM operacion_revisiones
    WHERE operacion_id = $1 AND enviada_at > now() - make_interval(days => ${PUB_LINK_DIAS})
      AND contenido_hash = proforma_hash(proforma_snapshot($1))
    ORDER BY revision DESC LIMIT 1`, [operacionId]);
  return r?.token ?? null;
}

export function linkDePago(token: string): string {
  const appUrl = (process.env.APP_URL ?? 'http://localhost:3000').replace(/\/$/, '');
  return `${appUrl}/p/${token}?pagar=1`;
}

export type EstadoWhatsapp = 'enviado' | 'fallo' | 'sin_telefono';

/** Manda un texto por WhatsApp sin lanzar nunca (best-effort). */
export async function enviarTextoBestEffort(telefono: string | null | undefined, texto: string): Promise<EstadoWhatsapp> {
  if (!telefono) return 'sin_telefono';
  try {
    const r = await enviarWhatsapp(telefono, texto);
    return r.ok ? 'enviado' : 'fallo';
  } catch (err) {
    console.error('[pagos-online] WhatsApp:', err instanceof Error ? err.message : err);
    return 'fallo';
  }
}
