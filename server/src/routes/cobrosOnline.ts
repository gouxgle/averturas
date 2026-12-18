import { Hono } from 'hono';
import { z } from 'zod';
import { db } from '../db.js';
import { validateBody } from '../lib/validate.js';
import { credencialesMP } from '../lib/mercadopago.js';
import { cbuValido, aliasValido, normalizarCbu } from '../lib/cbu.js';
import { cuitValido, formatearCuit } from '../lib/fiscal/cuit.js';

// Configuración de "Cobros online" (Configuración → Cobros online): Mercado Pago + transferencia bancaria.
// SOLO ADMIN, también la lectura (trae datos bancarios). Las credenciales de MP NO se guardan acá:
// viven en el entorno (ver routes/mercadopago.ts, que sigue funcionando por compatibilidad).
const cobrosOnline = new Hono();

cobrosOnline.use('*', async (c, next) => {
  if ((c.get('user') as { rol?: string } | undefined)?.rol !== 'admin') {
    return c.json({ error: 'Solo un administrador puede ver o cambiar los cobros online' }, 403);
  }
  await next();
});

const configDe = async () => {
  const { rows: [e] } = await db.query(`
    SELECT mp_habilitado, mp_sena_pct, mp_cuotas_max, mp_enviar_recibo,
           pago_transf_habilitado, transf_descuento_pct, banco, titular_cuenta, cuit_cuenta, cbu, alias_cbu
    FROM empresa ORDER BY updated_at DESC LIMIT 1`);
  return {
    mercadopago: {
      habilitado: !!e?.mp_habilitado,
      sena_pct: Number(e?.mp_sena_pct ?? 50),
      cuotas_max: Number(e?.mp_cuotas_max ?? 3),
      enviar_recibo_whatsapp: e ? !!e.mp_enviar_recibo : true,
      credenciales: credencialesMP(),
    },
    transferencia: {
      habilitado: !!e?.pago_transf_habilitado,
      descuento_pct: Number(e?.transf_descuento_pct ?? 0),
      banco: (e?.banco as string | null) ?? null,
      titular: (e?.titular_cuenta as string | null) ?? null,
      cuit: (e?.cuit_cuenta as string | null) ?? null,
      cbu: (e?.cbu as string | null) ?? null,
      alias: (e?.alias_cbu as string | null) ?? null,
    },
  };
};

cobrosOnline.get('/config', async (c) => c.json(await configDe()));

const texto = (max: number) => z.string().trim().max(max).nullable().optional().transform(v => (v ? v : null));

const MPSchema = z.object({
  habilitado: z.boolean(),
  sena_pct: z.number().int().min(1).max(100),
  cuotas_max: z.number().int().min(1).max(12),
  enviar_recibo_whatsapp: z.boolean(),
});

const TransfSchema = z.object({
  habilitado: z.boolean(),
  descuento_pct: z.number().min(0).max(50),
  banco: texto(80),
  titular: texto(120),
  cuit: texto(20).refine(v => v == null || cuitValido(v), 'CUIT inválido'),
  cbu: texto(40).refine(v => v == null || cbuValido(v), 'CBU inválido: deben ser 22 dígitos con sus dígitos verificadores'),
  alias: texto(30).refine(v => v == null || aliasValido(v), 'Alias inválido: 6 a 20 caracteres (letras, números, punto o guion)'),
});

// Cada sección es opcional: se guarda solo la que viene.
const ConfigSchema = z.object({
  mercadopago: MPSchema.optional(),
  transferencia: TransfSchema.optional(),
});

cobrosOnline.put('/config', async (c) => {
  const b = await validateBody(c, ConfigSchema);
  if (b instanceof Response) return b;

  if (b.mercadopago?.habilitado) {
    const cred = credencialesMP();
    if (!cred.configuradas || !cred.webhook_secret) {
      return c.json({ error: 'Faltan credenciales en el servidor (' + [!cred.configuradas && 'token de acceso', !cred.webhook_secret && 'clave del webhook'].filter(Boolean).join(' y ') + '): no se puede activar el pago online' }, 409);
    }
  }
  const t = b.transferencia;
  if (t?.habilitado && (!(t.cbu || t.alias) || !t.titular)) {
    return c.json({ error: 'Para habilitar la transferencia cargá el titular y el CBU o el alias' }, 409);
  }

  const { rows: [{ id }] = [{ id: null }] } = await db.query(`SELECT id FROM empresa ORDER BY updated_at DESC LIMIT 1`);
  if (!id) return c.json({ error: 'Falta cargar los datos de la empresa' }, 409);

  const client = await db.connect();
  try {
    await client.query('BEGIN');
    if (b.mercadopago) {
      const m = b.mercadopago;
      await client.query(
        `UPDATE empresa SET mp_habilitado = $2, mp_sena_pct = $3, mp_cuotas_max = $4, mp_enviar_recibo = $5, updated_at = now() WHERE id = $1`,
        [id, m.habilitado, m.sena_pct, m.cuotas_max, m.enviar_recibo_whatsapp]);
    }
    if (t) {
      await client.query(`
        UPDATE empresa SET pago_transf_habilitado = $2, transf_descuento_pct = $3, banco = $4, titular_cuenta = $5,
          cuit_cuenta = $6, cbu = $7, alias_cbu = $8, updated_at = now() WHERE id = $1`,
        [id, t.habilitado, t.descuento_pct, t.banco, t.titular,
          t.cuit ? formatearCuit(t.cuit) : null, t.cbu ? normalizarCbu(t.cbu) : null, t.alias]);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  return c.json(await configDe());
});

export default cobrosOnline;
