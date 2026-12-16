import { Hono } from 'hono';
import type { Context } from 'hono';
import { z } from 'zod';
import { db } from '../db.js';
import { hoyAR } from '../lib/fechas.js';
import { validateBody } from '../lib/validate.js';
import { registrarActividad } from '../lib/actividad.js';
import { estadoPorDias, sincronizarAvisosVencimientos, sumarMeses } from '../lib/vencimientos.js';

// Vencimientos de la plataforma (hosting, dominio, sistema…). Es información de la cuenta:
// TODO es solo administrador, también la lectura (los GET se chequean acá; las escrituras, además, en roles.ts).
const vencimientos = new Hono();

vencimientos.use('*', async (c, next) => {
  if ((c.get('user') as { rol?: string } | undefined)?.rol !== 'admin') {
    return c.json({ error: 'Solo un administrador puede ver los vencimientos de la plataforma' }, 403);
  }
  await next();
});

const Fecha = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha inválida (AAAA-MM-DD)')
  .refine(s => !Number.isNaN(Date.parse(s + 'T12:00:00Z')) && new Date(s + 'T12:00:00Z').toISOString().slice(0, 10) === s, 'Fecha inválida');
const Texto = (max: number) => z.string().trim().max(max).nullish().transform(v => (v ? v : null));

// Dinero con a lo sumo 2 decimales. La tolerancia es RELATIVA (error de representación de un float, ej.
// 19.99*100 = 1998.9999999999998): una absoluta dejaba pasar 0.000000001, que numeric(14,2) guardaba como 0.
const Dinero = z.coerce.number().min(0).max(999_999_999_999)
  .refine(n => { const c = n * 100; return Math.abs(c - Math.round(c)) <= Number.EPSILON * 8 * Math.max(1, Math.abs(c)); }, 'Máximo 2 decimales')
  .nullish().transform(v => v ?? null);
// Versión del registro para control optimista de concurrencia (texto con microsegundos, ver COLS).
const Version = z.string().min(1, 'Falta la versión del registro (recargá la pantalla)')
  .refine(v => !Number.isNaN(Date.parse(v)), 'Versión inválida (recargá la pantalla)');
const CONFLICTO = 'Otro usuario modificó este vencimiento (por ejemplo, registró una renovación). Recargá y volvé a intentar.';

const VencimientoSchema = z.object({
  nombre: z.string().trim().min(1, 'Falta el nombre').max(120),
  proveedor: Texto(120),
  vence_el: Fecha,
  periodo_meses: z.coerce.number().int().min(1).max(36).default(1),
  monto_ref: Dinero,
  notas: Texto(1000),
});

const EditarSchema = VencimientoSchema.extend({ updated_at: Version });

const RenovarSchema = z.object({
  fecha: Fecha.nullish().transform(v => v ?? null),
  monto: Dinero,
  updated_at: Version,
  nota: Texto(500),
  nuevo_vencimiento: Fecha.nullish().transform(v => v ?? null),
});

const COLS = `v.id, v.nombre, v.proveedor, to_char(v.vence_el, 'YYYY-MM-DD') AS vence_el, v.periodo_meses,
  v.monto_ref, v.notas, v.activo, v.created_at,
  to_char(v.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated_at, (v.vence_el - $1::date)::int AS dias_restantes`;

function conEstado<T extends { dias_restantes: number }>(r: T) {
  return { ...r, estado: estadoPorDias(r.dias_restantes) };
}

// GET / — vencimientos activos con días restantes, estado, últimas 5 renovaciones y últimos avisos.
vencimientos.get('/', async (c) => {
  const hoy = hoyAR();
  await sincronizarAvisosVencimientos(hoy);
  const { rows } = await db.query(`SELECT ${COLS} FROM vencimientos_plataforma v WHERE v.activo ORDER BY v.vence_el, v.nombre`, [hoy]);
  const ids = rows.map(r => r.id);
  const renov = ids.length ? (await db.query(
    `SELECT * FROM (
       SELECT r.id, r.vencimiento_id, to_char(r.fecha, 'YYYY-MM-DD') AS fecha, to_char(r.vencia_el, 'YYYY-MM-DD') AS vencia_el,
              to_char(r.nuevo_vencimiento, 'YYYY-MM-DD') AS nuevo_vencimiento, r.monto, r.nota, u.nombre AS usuario,
              r.created_at, row_number() OVER (PARTITION BY r.vencimiento_id ORDER BY r.created_at DESC) AS rn
       FROM vencimiento_renovaciones r LEFT JOIN usuarios u ON u.id = r.usuario_id
       WHERE r.vencimiento_id = ANY($1::uuid[])) x WHERE rn <= 5 ORDER BY created_at DESC`, [ids])).rows : [];
  const avisos = ids.length ? (await db.query(
    `SELECT * FROM (
       SELECT a.id, a.vencimiento_id, to_char(a.vence_el, 'YYYY-MM-DD') AS vence_el, a.nivel, a.created_at, a.notif_leida,
              row_number() OVER (PARTITION BY a.vencimiento_id ORDER BY a.created_at DESC, a.nivel) AS rn
       FROM vencimiento_avisos a WHERE a.vencimiento_id = ANY($1::uuid[])) x WHERE rn <= 5 ORDER BY created_at DESC`, [ids])).rows : [];
  return c.json(rows.map(r => conEstado({
    ...r,
    renovaciones: renov.filter(x => x.vencimiento_id === r.id),
    avisos: avisos.filter(x => x.vencimiento_id === r.id),
  })));
});

// GET /historial — avisos y renovaciones mezclados, lo más nuevo primero ("tener vista de lo ocurrido").
vencimientos.get('/historial', async (c) => {
  const { rows } = await db.query(`
    SELECT * FROM (
      SELECT 'renovacion' AS tipo, r.id, v.nombre, r.created_at AS ocurrio_at, to_char(r.fecha, 'YYYY-MM-DD') AS fecha,
             to_char(r.vencia_el, 'YYYY-MM-DD') AS vence_el, to_char(r.nuevo_vencimiento, 'YYYY-MM-DD') AS nuevo_vencimiento,
             NULL::text AS nivel, r.monto, r.nota, u.nombre AS usuario
      FROM vencimiento_renovaciones r
      JOIN vencimientos_plataforma v ON v.id = r.vencimiento_id
      LEFT JOIN usuarios u ON u.id = r.usuario_id
      UNION ALL
      SELECT 'aviso', a.id, v.nombre, a.created_at, to_char(a.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires', 'YYYY-MM-DD'),
             to_char(a.vence_el, 'YYYY-MM-DD'), NULL, a.nivel, NULL::numeric, NULL, NULL
      FROM vencimiento_avisos a
      JOIN vencimientos_plataforma v ON v.id = a.vencimiento_id
    ) h ORDER BY ocurrio_at DESC LIMIT 200`);
  return c.json(rows);
});

async function leer(c: Context, id: string) {
  const { rows: [r] } = await db.query(`SELECT ${COLS} FROM vencimientos_plataforma v WHERE v.id = $2`, [hoyAR(), id]);
  return r ? conEstado(r) : null;
}

/**
 * Cuando vence_el pasa a una fecha X, los avisos que ya existían para (vencimiento, X) pertenecen a un ciclo
 * anterior ya superado (el UNIQUE vencimiento+fecha+nivel impediría regenerarlos y quedarían como leídos).
 * Se borran para que sincronizarAvisosVencimientos los vuelva a generar si corresponde por días. El historial
 * de lo ocurrido queda en vencimiento_renovaciones y en la actividad (registrarActividad).
 */
async function descartarAvisosDeFecha(client: { query: (q: string, p: unknown[]) => Promise<unknown> }, id: string, fecha: string) {
  await client.query(`DELETE FROM vencimiento_avisos WHERE vencimiento_id = $1 AND vence_el = $2::date`, [id, fecha]);
}

const esUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

vencimientos.post('/', async (c) => {
  const b = await validateBody(c, VencimientoSchema);
  if (b instanceof Response) return b;
  const { rows: [r] } = await db.query(
    `INSERT INTO vencimientos_plataforma (nombre, proveedor, vence_el, periodo_meses, monto_ref, notas)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [b.nombre, b.proveedor, b.vence_el, b.periodo_meses, b.monto_ref, b.notas]);
  registrarActividad(c, { entidad: 'vencimiento', entidad_id: r.id, accion: 'crear', detalle: `${b.nombre} vence el ${b.vence_el}` });
  await sincronizarAvisosVencimientos();
  return c.json(await leer(c, r.id), 201);
});

vencimientos.put('/:id', async (c) => {
  const id = c.req.param('id');
  if (!esUuid(id)) return c.json({ error: 'No encontrado' }, 404);
  const b = await validateBody(c, EditarSchema);
  if (b instanceof Response) return b;
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const { rows: [ant] } = await client.query(
      `SELECT to_char(vence_el, 'YYYY-MM-DD') AS vence_el, (updated_at = $2::timestamptz) AS vigente
       FROM vencimientos_plataforma WHERE id = $1 FOR UPDATE`, [id, b.updated_at]);
    if (!ant) { await client.query('ROLLBACK'); return c.json({ error: 'No encontrado' }, 404); }
    if (!ant.vigente) { await client.query('ROLLBACK'); return c.json({ error: CONFLICTO }, 409); }
    await client.query(
      `UPDATE vencimientos_plataforma SET nombre=$2, proveedor=$3, vence_el=$4, periodo_meses=$5, monto_ref=$6, notas=$7, updated_at=now() WHERE id=$1`,
      [id, b.nombre, b.proveedor, b.vence_el, b.periodo_meses, b.monto_ref, b.notas]);
    if (ant.vence_el !== b.vence_el) {
      await descartarAvisosDeFecha(client, id, b.vence_el);
      // Los avisos de las otras fechas ya no corresponden.
      await client.query(`UPDATE vencimiento_avisos SET notif_leida = true WHERE vencimiento_id = $1 AND vence_el <> $2::date`, [id, b.vence_el]);
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
  registrarActividad(c, { entidad: 'vencimiento', entidad_id: id, accion: 'editar', detalle: `${b.nombre}: vence el ${b.vence_el}` });
  await sincronizarAvisosVencimientos();
  return c.json(await leer(c, id));
});

// DELETE /:id — baja lógica (conserva renovaciones y avisos como historial).
vencimientos.delete('/:id', async (c) => {
  const id = c.req.param('id');
  if (!esUuid(id)) return c.json({ error: 'No encontrado' }, 404);
  // Mismo control optimista que PUT/renovar: no dar de baja algo que otro acaba de renovar.
  const v = Version.safeParse(c.req.query('updated_at'));
  if (!v.success) return c.json({ error: v.error.issues[0]?.message ?? 'Versión inválida' }, 400);
  const { rows: [r] } = await db.query(
    `UPDATE vencimientos_plataforma SET activo = false, updated_at = now()
      WHERE id = $1 AND updated_at = $2::timestamptz RETURNING nombre`, [id, v.data]);
  if (!r) {
    const { rows: [existe] } = await db.query(`SELECT 1 FROM vencimientos_plataforma WHERE id = $1`, [id]);
    return existe ? c.json({ error: CONFLICTO }, 409) : c.json({ error: 'No encontrado' }, 404);
  }
  registrarActividad(c, { entidad: 'vencimiento', entidad_id: id, accion: 'eliminar', detalle: r.nombre });
  return c.json({ ok: true });
});

// POST /:id/renovar — registra el pago. Si no viene `nuevo_vencimiento` se calcula como el vencimiento
// ANTERIOR + periodo_meses (aunque ya esté vencido hace mucho: se renueva el período que se debía; si ya
// quedó atrasado, el usuario puede indicar la fecha real que figura en el proveedor).
vencimientos.post('/:id/renovar', async (c) => {
  const id = c.req.param('id');
  if (!esUuid(id)) return c.json({ error: 'No encontrado' }, 404);
  const b = await validateBody(c, RenovarSchema);
  if (b instanceof Response) return b;
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const { rows: [v] } = await client.query(
      `SELECT id, nombre, periodo_meses, monto_ref, to_char(vence_el, 'YYYY-MM-DD') AS vence_el,
              (updated_at = $2::timestamptz) AS vigente
       FROM vencimientos_plataforma WHERE id = $1 AND activo FOR UPDATE`, [id, b.updated_at]);
    if (!v) { await client.query('ROLLBACK'); return c.json({ error: 'No encontrado' }, 404); }
    if (!v.vigente) { await client.query('ROLLBACK'); return c.json({ error: CONFLICTO }, 409); }
    const nuevo = b.nuevo_vencimiento ?? sumarMeses(v.vence_el, v.periodo_meses);
    if (nuevo <= v.vence_el) {
      await client.query('ROLLBACK');
      return c.json({ error: 'El nuevo vencimiento tiene que ser posterior al actual' }, 400);
    }
    const user = c.get('user') as { id?: string } | undefined;
    const monto = b.monto ?? (v.monto_ref != null ? Number(v.monto_ref) : null);
    await client.query(
      `INSERT INTO vencimiento_renovaciones (vencimiento_id, fecha, vencia_el, nuevo_vencimiento, monto, nota, usuario_id)
       VALUES ($1, COALESCE($2::date, $3::date), $4, $5, $6, $7, $8)`,
      [id, b.fecha, hoyAR(), v.vence_el, nuevo, monto, b.nota, user?.id ?? null]);
    await client.query(`UPDATE vencimientos_plataforma SET vence_el = $2, updated_at = now() WHERE id = $1`, [id, nuevo]);
    await client.query(`UPDATE vencimiento_avisos SET notif_leida = true WHERE vencimiento_id = $1 AND vence_el = $2::date`, [id, v.vence_el]);
    await descartarAvisosDeFecha(client, id, nuevo);
    await client.query('COMMIT');
    registrarActividad(c, { entidad: 'vencimiento', entidad_id: id, accion: 'renovar', detalle: `${v.nombre}: de ${v.vence_el} a ${nuevo}`, meta: { monto } });
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
  await sincronizarAvisosVencimientos();
  return c.json(await leer(c, id));
});

export default vencimientos;
