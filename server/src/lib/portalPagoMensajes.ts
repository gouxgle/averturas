import { db } from '../db.js';
import { enviarWhatsapp } from './whatsapp.js';
import { nombreParaSaludo } from './postventa.js';

/** "$ 1.234,56" — igual en todos los mensajes del portal de pago. */
export const montoTexto = (n: number) => `$ ${Number(n).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export type ClavePlantillaPago = 'pago_informado_recibido' | 'pago_confirmado' | 'pago_rechazado' | 'link_de_pago';

const FALLBACK: Record<ClavePlantillaPago, string> = {
  pago_informado_recibido: 'Hola {{nombre}}, recibimos tu comprobante de {{monto}} por la proforma {{numero}}. Lo estamos verificando y te avisamos cuando quede acreditado.',
  pago_confirmado: 'Hola {{nombre}}, ya acreditamos tu pago de {{monto}} por la proforma {{numero}}. ¡Gracias!',
  pago_rechazado: 'Hola {{nombre}}, no pudimos acreditar tu pago de {{monto}} por la proforma {{numero}}. Motivo: {{motivo}}. Podés volver a intentarlo: {{link}}',
  link_de_pago: 'Hola {{nombre}}, te dejamos el link para pagar tu pedido {{numero}} (saldo {{monto}}): {{link}}',
};

/**
 * Arma el mensaje de una plantilla de pago (`mensajes_plantilla`, editable) para el cliente de la operación y lo
 * manda por WhatsApp. Best-effort: nunca lanza; devuelve true si se envió.
 */
export async function enviarMensajePago(
  operacionId: string, clave: ClavePlantillaPago, v: { monto?: number; motivo?: string; link?: string },
): Promise<boolean> {
  try {
    const { rows: [op] } = await db.query(`
      SELECT o.numero, c.telefono, c.nombre, c.razon_social, c.tipo_persona
      FROM operaciones o JOIN clientes c ON c.id = o.cliente_id WHERE o.id = $1`, [operacionId]);
    if (!op?.telefono) return false;
    const { rows: [tpl] } = await db.query(`SELECT contenido FROM mensajes_plantilla WHERE clave = $1`, [clave]);
    const texto = ((tpl?.contenido as string | undefined) ?? FALLBACK[clave])
      .replace(/\{\{nombre\}\}/g, nombreParaSaludo(op) || 'estimado/a')
      .replace(/\{\{numero\}\}/g, String(op.numero).replace(/^OP-/, 'PRO-'))
      .replace(/\{\{monto\}\}/g, v.monto != null ? montoTexto(v.monto) : '')
      .replace(/\{\{motivo\}\}/g, v.motivo ?? '')
      .replace(/\{\{(link|url)\}\}/g, v.link ?? '');
    const r = await enviarWhatsapp(op.telefono, texto);
    return r.ok;
  } catch (err) {
    console.error('[portalPago] WhatsApp:', err instanceof Error ? err.message : err);
    return false;
  }
}
