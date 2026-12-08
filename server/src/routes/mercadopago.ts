import { Hono } from 'hono';
import { z } from 'zod';
import { db } from '../db.js';
import { validateBody } from '../lib/validate.js';
import { credencialesMP } from '../lib/mercadopago.js';

// Configuración del cobro online con Mercado Pago. Las credenciales NO se guardan acá: viven en el
// entorno del servidor (MP_ACCESS_TOKEN / MP_WEBHOOK_SECRET) y solo se informa si están y en qué modo.
const mercadopago = new Hono();

const configDe = async () => {
  const { rows: [e] } = await db.query(
    `SELECT mp_habilitado, mp_sena_pct, mp_cuotas_max, mp_enviar_recibo FROM empresa ORDER BY updated_at DESC LIMIT 1`);
  return {
    habilitado: !!e?.mp_habilitado,
    sena_pct: Number(e?.mp_sena_pct ?? 50),
    cuotas_max: Number(e?.mp_cuotas_max ?? 3),
    enviar_recibo_whatsapp: e ? !!e.mp_enviar_recibo : true,
    credenciales: credencialesMP(),
  };
};

mercadopago.get('/config', async (c) => c.json(await configDe()));

const ConfigSchema = z.object({
  habilitado: z.boolean(),
  sena_pct: z.number().int().min(1).max(100),
  cuotas_max: z.number().int().min(1).max(12),
  enviar_recibo_whatsapp: z.boolean(),
});

mercadopago.put('/config', async (c) => {
  const b = await validateBody(c, ConfigSchema);
  if (b instanceof Response) return b;
  if (b.habilitado) {
    const cred = credencialesMP();
    if (!cred.configuradas || !cred.webhook_secret) {
      return c.json({ error: 'Faltan credenciales en el servidor (' + [!cred.configuradas && 'token de acceso', !cred.webhook_secret && 'clave del webhook'].filter(Boolean).join(' y ') + '): no se puede activar el pago online' }, 409);
    }
  }
  const { rowCount } = await db.query(`
    UPDATE empresa SET mp_habilitado = $1, mp_sena_pct = $2, mp_cuotas_max = $3, mp_enviar_recibo = $4, updated_at = now()
    WHERE id = (SELECT id FROM empresa ORDER BY updated_at DESC LIMIT 1)`,
    [b.habilitado, b.sena_pct, b.cuotas_max, b.enviar_recibo_whatsapp]);
  if (!rowCount) return c.json({ error: 'Falta cargar los datos de la empresa' }, 409);
  return c.json(await configDe());
});

export default mercadopago;
