import { Hono } from 'hono';
import pkg from 'pg';
import { mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { db } from '../db.js';
import { validateBody } from '../lib/validate.js';
import { ReciboSchema } from '../lib/schemas.js';
import { generarPDFRecibo } from '../lib/pdf.js';
import { enviarWhatsappPdf, normalizarNumeroAR } from '../lib/whatsapp.js';
import { registrarActividad } from '../lib/actividad.js';
import { hoyAR } from '../lib/fechas.js';
import { siguienteNumero } from '../lib/numeracion.js';
import { tomarBonificacionEnRecibo, BonificacionError } from '../lib/bonificacion.js';
import { facturadoDe } from '../lib/fiscal/origenes.js';
import { asentarSaldoFavor, saldoFavorDe, montoEnSaldoFavor } from '../lib/saldoFavor.js';
import { sincronizarReserva, bloquearProductosDeOperaciones, type ReservaResultado } from '../lib/reservas.js';

const recibos = new Hono();

/** Valor que queda en recibos.forma_pago cuando el cobro se reparte entre varios
 *  medios. No es un medio real: el desglose vive en recibo_pagos, y los informes de
 *  caja leen la vista recibo_pagos_efectivos, no esta columna. Sirve para que todas
 *  las pantallas que muestran una sola forma de pago digan algo sensato. */
const FORMA_PAGO_COMBINADO = 'Pago combinado';

type PagoEntrada = { forma_pago: string; monto: number; referencia?: string | null };

/**
 * Decide si el recibo es combinado y valida el desglose.
 * Con 0 o 1 medio devuelve null: el recibo se guarda como simple, igual que siempre.
 * Con 2 o más exige que los montos sumen exactamente el total del recibo.
 */
function normalizarPagos(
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

async function guardarPagos(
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

// ── Upload comprobante de pago (captura WhatsApp / MercadoPago) ────
recibos.post('/upload-comprobante', async (c) => {
  const body = await c.req.formData();
  const file = body.get('comprobante') as File | null;
  if (!file || !file.size) return c.json({ error: 'No se recibió imagen' }, 400);

  const ext = (file.name.split('.').pop() ?? 'jpg').toLowerCase();
  const allowed = ['jpg', 'jpeg', 'png', 'webp'];
  if (!allowed.includes(ext)) return c.json({ error: 'Formato no permitido' }, 400);

  const filename = `${randomUUID()}.webp`;
  const dir = './uploads/comprobantes';
  await mkdir(dir, { recursive: true });

  const optimizado = await sharp(Buffer.from(await file.arrayBuffer()))
    .rotate()
    .resize({ width: 1200, height: 1200, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 85 })
    .toBuffer();

  await writeFile(`${dir}/${filename}`, optimizado);

  return c.json({ url: `/uploads/comprobantes/${filename}` });
});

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

// GET /tablero — panel de cobranza completo (ANTES de /:id)
recibos.get('/tablero', async (c) => {
  const mesStr = new Date(new Date().getFullYear(), new Date().getMonth(), 1).toISOString();

  const [
    statsRec,
    statsComp,
    diasProm,
    recibosRows,
    compromisosRows,
    deudasRows,
    metodosPago,
    proximosVenc,
    infoClave,
    parciales,
  ] = await Promise.all([
    db.query(`
      SELECT
        COALESCE(SUM(monto_total) FILTER (WHERE estado = 'emitido' AND fecha >= $1::date), 0)::numeric AS cobrado_mes,
        COUNT(*) FILTER (WHERE estado = 'emitido' AND fecha >= $1::date)::int AS count_mes,
        COUNT(*) FILTER (WHERE fecha >= $1::date)::int AS total_comprobantes_mes,
        COUNT(*) FILTER (WHERE estado = 'anulado' AND fecha >= $1::date)::int AS anulados_mes
      FROM recibos
    `, [mesStr]),

    db.query(`
      SELECT
        COALESCE(SUM(monto) FILTER (WHERE fecha_vencimiento < CURRENT_DATE), 0)::numeric AS vencido,
        COALESCE(SUM(monto), 0)::numeric AS total_pendiente,
        COUNT(*) FILTER (WHERE fecha_vencimiento < CURRENT_DATE)::int AS count_vencido,
        COUNT(*)::int AS count_pendiente
      FROM compromisos_pago WHERE estado = 'pendiente'
    `, []),

    db.query(`
      SELECT COALESCE(ROUND(AVG(r.fecha::date - o.created_at::date))::int, 0) AS dias_promedio
      FROM recibos r
      JOIN operaciones o ON o.id = r.operacion_id
      WHERE r.estado = 'emitido' AND r.fecha >= NOW() - INTERVAL '3 months'
        -- El recibo de una visita técnica acreditada es ANTERIOR a la operación:
        -- sin este filtro entra con días negativos y distorsiona el promedio.
        AND r.fecha >= o.created_at::date
    `, []),

    db.query(`
      SELECT
        r.id, r.numero, r.fecha, r.monto_total, r.forma_pago, r.referencia_pago,
        r.estado, r.operacion_id, cl.id AS cliente_id, cl.telefono AS cliente_telefono,
        CASE
          WHEN cl.tipo_persona = 'juridica' THEN COALESCE(cl.razon_social, '—')
          WHEN cl.apellido IS NOT NULL AND cl.nombre IS NOT NULL THEN cl.apellido || ', ' || cl.nombre
          WHEN cl.apellido IS NOT NULL THEN cl.apellido
          WHEN cl.nombre IS NOT NULL THEN cl.nombre
          ELSE '—'
        END AS cliente_nombre,
        op.numero AS operacion_numero, op.precio_total,
        cobros.total_cobrado,
        CASE
          WHEN r.estado = 'anulado' THEN 'anulado'
          WHEN op.id IS NOT NULL AND COALESCE(oc.saldo, 0) > 0.01 THEN 'parcial'
          ELSE 'cobrado'
        END AS estado_cobro,
        GREATEST(0, COALESCE(oc.saldo, 0)) AS saldo_pendiente
      FROM recibos r
      JOIN clientes cl ON cl.id = r.cliente_id
      LEFT JOIN operaciones op ON op.id = r.operacion_id
      -- El saldo sale de la vista: descuenta bonificaciones y devoluciones (antes una venta saldada con
      -- descuento figuraba "parcial" y ofrecía cobrar de nuevo el importe bonificado).
      LEFT JOIN operacion_cobranza oc ON oc.operacion_id = op.id
      LEFT JOIN LATERAL (
        SELECT COALESCE(SUM(r2.monto_total), 0) AS total_cobrado
        FROM recibos r2 WHERE r2.operacion_id = op.id AND r2.estado = 'emitido'
      ) cobros ON true
      ORDER BY r.fecha DESC, r.created_at DESC
      LIMIT 300
    `, []),

    db.query(`
      SELECT
        cp.id, cp.monto AS monto_total, cp.fecha_vencimiento, cp.descripcion,
        cp.operacion_id, cp.created_at AS fecha, cl.telefono AS cliente_telefono,
        CASE
          WHEN cl.tipo_persona = 'juridica' THEN COALESCE(cl.razon_social, '—')
          WHEN cl.apellido IS NOT NULL AND cl.nombre IS NOT NULL THEN cl.apellido || ', ' || cl.nombre
          WHEN cl.apellido IS NOT NULL THEN cl.apellido
          WHEN cl.nombre IS NOT NULL THEN cl.nombre
          ELSE '—'
        END AS cliente_nombre,
        op.numero AS operacion_numero,
        CASE WHEN cp.fecha_vencimiento < CURRENT_DATE THEN 'vencido' ELSE 'pendiente' END AS estado_cobro
      FROM compromisos_pago cp
      JOIN clientes cl ON cl.id = cp.cliente_id
      LEFT JOIN operaciones op ON op.id = cp.operacion_id
      WHERE cp.estado = 'pendiente'
      ORDER BY cp.fecha_vencimiento ASC
    `, []),

    db.query(`
      SELECT
        cl.id,
        CASE
          WHEN cl.tipo_persona = 'juridica' THEN COALESCE(cl.razon_social, '—')
          WHEN cl.apellido IS NOT NULL AND cl.nombre IS NOT NULL THEN cl.apellido || ', ' || cl.nombre
          WHEN cl.apellido IS NOT NULL THEN cl.apellido
          WHEN cl.nombre IS NOT NULL THEN cl.nombre
          ELSE '—'
        END AS cliente_nombre,
        SUM(cp.monto)::numeric AS saldo_pendiente,
        COUNT(*) FILTER (WHERE cp.fecha_vencimiento < CURRENT_DATE)::int AS count_vencido
      FROM compromisos_pago cp
      JOIN clientes cl ON cl.id = cp.cliente_id
      WHERE cp.estado = 'pendiente'
      GROUP BY cl.id, cl.nombre, cl.apellido, cl.razon_social, cl.tipo_persona
      ORDER BY saldo_pendiente DESC
      LIMIT 8
    `, []),

    db.query(`
      SELECT
        CASE
          WHEN LOWER(rpe.forma_pago) LIKE '%transfer%' THEN 'Transferencia'
          WHEN LOWER(rpe.forma_pago) LIKE '%cheque%' THEN 'Cheque'
          WHEN LOWER(rpe.forma_pago) LIKE '%contado%' OR LOWER(rpe.forma_pago) LIKE '%efectivo%' THEN 'Efectivo'
          WHEN LOWER(rpe.forma_pago) LIKE '%tarjeta%' OR LOWER(rpe.forma_pago) LIKE '%cuota%'
            OR LOWER(rpe.forma_pago) LIKE '%débito%' OR LOWER(rpe.forma_pago) LIKE '%crédito%'
            OR LOWER(rpe.forma_pago) LIKE '%mercado%' THEN 'Tarjeta / Digital'
          ELSE 'Otros'
        END AS grupo,
        COUNT(*)::int AS count,
        SUM(rpe.monto)::numeric AS total
      -- Por la vista y no por recibos.forma_pago: un recibo con pago combinado
      -- imputa a cada medio lo que realmente entró por ese medio.
      FROM recibo_pagos_efectivos rpe
      JOIN recibos r ON r.id = rpe.recibo_id
      WHERE r.estado = 'emitido' AND r.fecha >= $1::date
        AND NOT rpe.es_saldo_favor      -- crédito del cliente, no es dinero que entre
      GROUP BY grupo
      ORDER BY total DESC
    `, [mesStr]),

    db.query(`
      SELECT
        CASE
          WHEN cl.tipo_persona = 'juridica' THEN COALESCE(cl.razon_social, '—')
          WHEN cl.apellido IS NOT NULL AND cl.nombre IS NOT NULL THEN cl.apellido || ', ' || cl.nombre
          ELSE COALESCE(cl.apellido, cl.nombre, '—')
        END AS cliente_nombre,
        op.numero AS operacion_numero,
        cp.monto, cp.fecha_vencimiento,
        (cp.fecha_vencimiento::date - CURRENT_DATE)::int AS dias_para_vencer
      FROM compromisos_pago cp
      JOIN clientes cl ON cl.id = cp.cliente_id
      LEFT JOIN operaciones op ON op.id = cp.operacion_id
      WHERE cp.estado = 'pendiente' AND cp.fecha_vencimiento >= CURRENT_DATE
      ORDER BY cp.fecha_vencimiento ASC
      LIMIT 6
    `, []),

    db.query(`
      SELECT
        COUNT(*)::int AS total_comprobantes,
        COUNT(*) FILTER (WHERE estado = 'emitido')::int AS recibos_emitidos,
        COUNT(*) FILTER (WHERE estado = 'anulado')::int AS anulados
      FROM recibos
      WHERE fecha >= $1::date
    `, [mesStr]),

    db.query(`
      SELECT COUNT(DISTINCT op.id)::int AS count
      FROM operaciones op
      WHERE op.estado NOT IN ('cancelado', 'presupuesto', 'enviado')
        AND EXISTS (SELECT 1 FROM recibos r WHERE r.operacion_id = op.id AND r.estado = 'emitido')
        AND (SELECT oc.saldo FROM operacion_cobranza oc WHERE oc.operacion_id = op.id) > 0.01
    `, []),
  ]);

  const sr = statsRec.rows[0] as Record<string, string>;
  const sc = statsComp.rows[0] as Record<string, string>;
  const cobradoMes  = Number(sr.cobrado_mes);
  const totalPend   = Number(sc.total_pendiente);
  const totalACobrar = cobradoMes + totalPend;
  const pctCobro    = totalACobrar > 0 ? Math.round(cobradoMes / totalACobrar * 100) : 0;
  const diasProm0   = Number((diasProm.rows[0] as Record<string, number>)?.dias_promedio ?? 0);

  const totalPago = (metodosPago.rows as Record<string, string>[]).reduce((s, r) => s + Number(r.total), 0);

  return c.json({
    stats: {
      cobrado_mes:    cobradoMes,
      count_mes:      Number(sr.count_mes),
      pendiente_cobro: Number(sc.total_pendiente),
      vencido:        Number(sc.vencido),
      dias_promedio:  diasProm0,
      pct_cobro:      pctCobro,
      total_a_cobrar: totalACobrar,
    },
    recibos: (recibosRows.rows as Record<string, unknown>[]).map(r => ({
      tipo: 'recibo',
      id:              r.id,
      numero:          r.numero,
      fecha:           r.fecha,
      monto_total:     Number(r.monto_total),
      forma_pago:      r.forma_pago,
      referencia_pago: r.referencia_pago,
      estado:          r.estado,
      estado_cobro:    r.estado_cobro,
      saldo_pendiente: Number(r.saldo_pendiente),
      operacion_id:    r.operacion_id,
      operacion_numero: r.operacion_numero,
      cliente_id:      r.cliente_id,
      cliente_nombre:  r.cliente_nombre,
      cliente_telefono: r.cliente_telefono,
    })),
    compromisos: (compromisosRows.rows as Record<string, unknown>[]).map(r => ({
      tipo: 'compromiso',
      id:              r.id,
      numero:          `COMP-${String(r.id).slice(0, 8).toUpperCase()}`,
      fecha:           r.fecha,
      fecha_vencimiento: r.fecha_vencimiento,
      monto_total:     Number(r.monto_total),
      estado_cobro:    r.estado_cobro,
      descripcion:     r.descripcion,
      operacion_id:    r.operacion_id,
      operacion_numero: r.operacion_numero,
      cliente_nombre:  r.cliente_nombre,
      cliente_telefono: r.cliente_telefono,
    })),
    deudas_cliente: (deudasRows.rows as Record<string, unknown>[]).map(r => ({
      cliente_id:      r.id,
      cliente_nombre:  r.cliente_nombre,
      saldo_pendiente: Number(r.saldo_pendiente),
      tiene_vencido:   Number(r.count_vencido) > 0,
    })),
    metodos_pago: (metodosPago.rows as Record<string, unknown>[]).map(r => ({
      grupo: r.grupo,
      count: Number(r.count),
      total: Number(r.total),
      pct:   totalPago > 0 ? Math.round(Number(r.total) / totalPago * 100) : 0,
    })),
    proximos_vencimientos: (proximosVenc.rows as Record<string, unknown>[]).map(r => ({
      cliente_nombre:    r.cliente_nombre,
      operacion_numero:  r.operacion_numero,
      monto:             Number(r.monto),
      fecha_vencimiento: r.fecha_vencimiento,
      dias_para_vencer:  Number(r.dias_para_vencer),
    })),
    info_clave: {
      total_comprobantes: Number((infoClave.rows[0] as Record<string, unknown>)?.total_comprobantes ?? 0),
      recibos_emitidos:   Number((infoClave.rows[0] as Record<string, unknown>)?.recibos_emitidos ?? 0),
      pagos_parciales:    Number((parciales.rows[0] as Record<string, unknown>)?.count ?? 0),
      anulados:           Number((infoClave.rows[0] as Record<string, unknown>)?.anulados ?? 0),
    },
  });
});

// GET / — lista con filtros
recibos.get('/', async (c) => {
  const search       = c.req.query('search')       ?? '';
  const estado       = c.req.query('estado')       ?? '';
  const operacion_id = c.req.query('operacion_id') ?? '';
  const cliente_id   = c.req.query('cliente_id')   ?? '';
  const params: unknown[] = [];
  const where: string[] = [];

  if (search.trim()) {
    params.push(`%${search.trim()}%`);
    where.push(`(r.numero ILIKE $${params.length} OR cl.nombre ILIKE $${params.length} OR cl.apellido ILIKE $${params.length} OR cl.razon_social ILIKE $${params.length})`);
  }
  if (estado) { params.push(estado); where.push(`r.estado = $${params.length}`); }
  if (operacion_id) { params.push(operacion_id); where.push(`r.operacion_id = $${params.length}`); }
  if (cliente_id)   { params.push(cliente_id);   where.push(`r.cliente_id = $${params.length}`);   }

  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const { rows } = await db.query(`
    SELECT r.*,
      json_build_object('id', cl.id, 'nombre', cl.nombre, 'apellido', cl.apellido,
        'razon_social', cl.razon_social, 'tipo_persona', cl.tipo_persona) AS cliente,
      json_build_object('id', op.id, 'numero', op.numero, 'precio_total', op.precio_total) AS operacion,
      json_build_object('id', rm.id, 'numero', rm.numero) AS remito
    FROM recibos r
    JOIN  clientes   cl ON cl.id = r.cliente_id
    LEFT JOIN operaciones op ON op.id = r.operacion_id
    LEFT JOIN remitos      rm ON rm.id = r.remito_id
    ${w}
    ORDER BY r.fecha DESC, r.created_at DESC
    LIMIT 300
  `, params);

  return c.json(rows);
});

// Detalle de un recibo. Compartido por GET /:id y POST /:id/enviar-whatsapp —
// si se cambia acá, ambas rutas (navegador y PDF de WhatsApp) quedan sincronizadas.
const RECIBO_DETALLE_SQL = `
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

// GET /:id — detalle con items
recibos.get('/:id', async (c) => {
  const { id } = c.req.param();
  const { rows: [r] } = await db.query(RECIBO_DETALLE_SQL, [id]);

  if (!r) return c.json({ error: 'No encontrado' }, 404);

  const { rows: items } = await db.query(`
    SELECT ri.*, p.nombre AS producto_nombre, p.codigo AS producto_codigo
    FROM recibo_items ri
    LEFT JOIN catalogo_productos p ON p.id = ri.producto_id
    WHERE ri.recibo_id = $1
    ORDER BY ri.orden, ri.id
  `, [id]);

  // Compromiso pendiente más próximo para esta operación (si existe)
  let compromiso = null;
  if (r.operacion_id) {
    const { rows: comps } = await db.query(`
      SELECT monto, fecha_vencimiento, tipo, descripcion
      FROM compromisos_pago
      WHERE operacion_id = $1 AND estado = 'pendiente'
      ORDER BY fecha_vencimiento ASC
      LIMIT 1
    `, [r.operacion_id]);
    if (comps.length) compromiso = comps[0];
  }

  // Total cobrado + descuentos otorgados para la operación (para calcular saldo real)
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

  return c.json({ ...r, items, compromiso, cobrado_operacion, total_descuentos_operacion, devuelto_a_saldo_operacion });
});

// Comprobantes: acepta el array nuevo o el campo viejo; comprobante_url espeja el primero.
function resolverComprobantes(b: { comprobantes?: string[]; comprobante_url?: string | null }) {
  const lista = Array.isArray(b.comprobantes)
    ? b.comprobantes.filter(u => typeof u === 'string' && u.trim())
    : (b.comprobante_url ? [b.comprobante_url] : []);
  return { lista, primero: lista[0] ?? null };
}

// POST / — crear recibo
recibos.post('/', async (c) => {
  const user = c.get('user');
  const b = await validateBody(c, ReciboSchema);
  if (b instanceof Response) return b;

  const items = b.items ?? [];

  const norm = normalizarPagos(b.pagos, b.monto_total);
  if (!norm.ok) return c.json({ error: norm.error }, 422);
  const pagos = norm.pagos;
  const comprobantes = resolverComprobantes(b);

  const usaSaldoFavor = montoEnSaldoFavor(b.forma_pago, pagos, b.monto_total);

  const client: pkg.PoolClient = await db.connect();
  try {
    await client.query('BEGIN');
    // Pagar con saldo a favor: se bloquea al cliente y se valida que alcance ANTES de emitir (dos
    // recibos simultáneos no pueden gastar el mismo crédito).
    if (usaSaldoFavor > 0.009) {
      await client.query(`SELECT id FROM clientes WHERE id = $1 FOR UPDATE`, [b.cliente_id]);
      const disponible = await saldoFavorDe(client, b.cliente_id);
      if (usaSaldoFavor > disponible + 0.009) {
        await client.query('ROLLBACK');
        return c.json({ error: `El cliente tiene $ ${disponible.toLocaleString('es-AR')} a favor y el recibo usa $ ${usaSaldoFavor.toLocaleString('es-AR')}. Cobrá la diferencia con otro medio (pago combinado).` }, 409);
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
      user?.id          || null,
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
        descripcion: `Pago del recibo ${rec.numero}`, created_by: user?.id ?? null,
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
        user?.id || null,
      ]);
    }

    // Con el primer pago la venta queda señada: se reserva el stock de lo que falta entregar.
    let reserva: ReservaResultado | null = null;
    if (b.operacion_id) reserva = await sincronizarReserva(client, b.operacion_id, rec.numero, user?.id || null);

    await client.query('COMMIT');

    // Cerrar compromisos pendientes si la operación quedó completamente pagada
    if (b.operacion_id) await cerrarCompromisosSiSaldado(b.operacion_id);

    registrarActividad(c, {
      entidad: 'recibo', entidad_id: rec.id, entidad_numero: rec.numero,
      accion: 'crear',
      detalle: `${rec.forma_pago ?? 'Pago'} $${Number(rec.monto_total).toLocaleString('es-AR')}`,
    });
    if (bonif.cambio && b.operacion_id) {
      registrarActividad(c, {
        entidad: 'presupuesto', entidad_id: b.operacion_id, entidad_numero: null,
        accion: 'editar', detalle: `Bonificación cambiada al cobrar ${rec.numero}: de ${bonif.cambio.antes} a ${bonif.cambio.despues}`,
      });
    }
    return c.json({ ...rec, reserva }, 201);
  } catch (err) {
    await client.query('ROLLBACK');
    if (err instanceof BonificacionError) return c.json({ error: err.message }, 409);
    throw err;
  } finally {
    client.release();
  }
});

// PUT /:id — editar (solo emitidos)
recibos.put('/:id', async (c) => {
  const { id } = c.req.param();
  const b      = await validateBody(c, ReciboSchema);
  if (b instanceof Response) return b;

  const { rows: [existing] } = await db.query(
    `SELECT estado, cliente_id, operacion_id, monto_total, monto_descuento, bonificacion_presupuesto_monto
     FROM recibos WHERE id=$1`, [id]);
  if (!existing)                      return c.json({ error: 'No encontrado' }, 404);
  if (existing.estado === 'anulado')  return c.json({ error: 'No se puede editar un recibo anulado' }, 400);

  const opNueva = b.operacion_id || null;
  const cambiaOperacion = opNueva !== existing.operacion_id;
  const descuentoGuardado = Number(existing.monto_descuento);
  const totalAnterior = Number(existing.monto_total);
  // El descuento pertenece a la operación con la que se emitió: moverlo dejaría a una sin él y a otra con él de más.
  if (cambiaOperacion && (descuentoGuardado > 0.009 || Number(existing.bonificacion_presupuesto_monto) > 0.009)) {
    return c.json({ error: 'Este recibo tiene una bonificación aplicada: para pasarlo a otro presupuesto, anulalo y emití otro.' }, 409);
  }
  if (cambiaOperacion && opNueva) {
    const { rows: [op] } = await db.query(`SELECT cliente_id FROM operaciones WHERE id = $1`, [opNueva]);
    if (!op || op.cliente_id !== existing.cliente_id) {
      return c.json({ error: 'El presupuesto elegido no es de este cliente.' }, 409);
    }
  }
  // Subir el importe no puede dejar el presupuesto cobrado de más. Si no sube, se puede corregir cualquier otro dato.
  if (opNueva && (cambiaOperacion || b.monto_total > totalAnterior + 0.009)) {
    const { rows: [cob] } = await db.query(`SELECT saldo FROM operacion_cobranza WHERE operacion_id = $1`, [opNueva]);
    const disponible = Number(cob?.saldo ?? 0) + (cambiaOperacion ? 0 : totalAnterior);
    if (b.monto_total > disponible + 0.009) {
      return c.json({
        error: `El recibo quedaría en $ ${b.monto_total.toLocaleString('es-AR')} y lo máximo que admite el saldo del presupuesto es ` +
          `$ ${Math.max(disponible, 0).toLocaleString('es-AR')}.`,
      }, 409);
    }
  }

  const facturadoRec = await facturadoDe('recibo_id', id);
  if (facturadoRec > 0.009 && Number(b.monto_total) + 0.009 < facturadoRec) {
    return c.json({
      error: `Este recibo ya tiene $ ${facturadoRec.toLocaleString('es-AR')} facturados: el importe no puede quedar por debajo. ` +
        'Si cambió el cobro, primero hacé la nota de crédito.',
    }, 409);
  }

  const normUpd = normalizarPagos(b.pagos, b.monto_total);
  if (!normUpd.ok) return c.json({ error: normUpd.error }, 422);
  const pagosUpd = normUpd.pagos;
  // Un recibo pagado con saldo a favor consumió crédito del cliente: editarlo desajustaría ese libro.
  const { rows: [consumio] } = await db.query(
    `SELECT 1 AS si FROM cliente_saldo_favor_movimientos WHERE recibo_id = $1 AND tipo = 'consumo_recibo'`, [id]);
  if (consumio || montoEnSaldoFavor(b.forma_pago, pagosUpd, b.monto_total) > 0) {
    return c.json({ error: 'Un recibo pagado con saldo a favor no se edita: anulalo (el crédito vuelve al cliente) y emití otro.' }, 409);
  }
  const comprobantesUpd = resolverComprobantes(b);

  const client: pkg.PoolClient = await db.connect();
  try {
    await client.query('BEGIN');
    // La pantalla de edición no ofrece la bonificación: el descuento se conserva tal como se emitió y solo se
    // recalcula el importe de lista. Antes se pisaba con cero y el saldo de la operación subía (OP-00231).
    const updMontoLista = Math.round((b.monto_total + descuentoGuardado) * 100) / 100;
    const updFormaPago = pagosUpd ? FORMA_PAGO_COMBINADO : b.forma_pago;

    const { rows: [rec] } = await client.query(`
      UPDATE recibos SET
        fecha = COALESCE($1::date, fecha), operacion_id = $2, remito_id = $3,
        monto_total = $4,
        forma_pago_alternativa_id = CASE WHEN forma_pago = $5 THEN forma_pago_alternativa_id END,
        forma_pago = $5, referencia_pago = $6,
        concepto = $7, notas = $8,
        monto_lista = $9,
        comprobante_url = $10,
        comprobantes = $12,
        updated_at = now()
      WHERE id = $11 RETURNING *
    `, [
      b.fecha ?? null,
      opNueva,
      b.remito_id       || null,
      b.monto_total,
      updFormaPago,
      pagosUpd ? null : (b.referencia_pago || null),
      b.concepto        || null,
      b.notas           || null,
      updMontoLista,
      comprobantesUpd.primero,
      id,
      JSON.stringify(comprobantesUpd.lista),
    ]);

    await client.query('DELETE FROM recibo_items WHERE recibo_id=$1', [id]);
    const items = b.items ?? [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      await client.query(`
        INSERT INTO recibo_items (recibo_id, descripcion, producto_id, cantidad, monto, orden)
        VALUES ($1,$2,$3,$4,$5,$6)
      `, [id, it.descripcion, it.producto_id || null, it.cantidad ?? 1, parseFloat(String(it.monto)), i]);
    }

    await guardarPagos(client, id, pagosUpd);

    // Mover el recibo de presupuesto cambia qué operaciones están señadas: ajustar la reserva de ambas.
    if (cambiaOperacion) {
      const userId = c.get('user')?.id ?? null;
      await bloquearProductosDeOperaciones(client, [existing.operacion_id, opNueva].filter(Boolean) as string[]);
      if (existing.operacion_id) await sincronizarReserva(client, existing.operacion_id, rec.numero, userId);
      if (opNueva) await sincronizarReserva(client, opNueva, rec.numero, userId);
    }

    await client.query('COMMIT');
    if (opNueva) await cerrarCompromisosSiSaldado(opNueva);
    const totalNuevo = Number(rec.monto_total);
    registrarActividad(c, {
      entidad: 'recibo', entidad_id: rec.id, entidad_numero: rec.numero,
      accion: 'editar',
      detalle: Math.abs(totalNuevo - totalAnterior) > 0.009
        ? `Total $${totalAnterior.toLocaleString('es-AR')} → $${totalNuevo.toLocaleString('es-AR')}`
        : `Total $${totalNuevo.toLocaleString('es-AR')}`,
    });
    return c.json(rec);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

// PATCH /:id/anular
recibos.patch('/:id/anular', async (c) => {
  const { id } = c.req.param();
  const b = await c.req.json().catch(() => ({}));
  const motivo = typeof b.motivo_anulacion === 'string' ? b.motivo_anulacion.trim() : '';
  if (!motivo) return c.json({ error: 'El motivo de anulación es obligatorio' }, 400);
  // Un cobro facturado no se anula sin antes anular la factura (nota de crédito): si no, la
  // factura queda vigente sin plata detrás.
  const facturado = await facturadoDe('recibo_id', id);
  if (facturado > 0.009) {
    return c.json({
      error: `Este recibo tiene facturas vigentes por $ ${facturado.toLocaleString('es-AR')}. ` +
        'Primero anulalas con una nota de crédito (Facturación) y después anulá el recibo.',
    }, 409);
  }

  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const { rows: [rec] } = await client.query(
      `UPDATE recibos SET estado='anulado', motivo_anulacion=$2, updated_at=now() WHERE id=$1 AND estado='emitido' RETURNING *`,
      [id, motivo]
    );
    if (!rec) {
      await client.query('ROLLBACK');
      return c.json({ error: 'Recibo no encontrado o ya anulado' }, 400);
    }

    // Si el recibo se pagó (en todo o en parte) con saldo a favor, ese crédito vuelve al cliente.
    const { rows: [gastado] } = await client.query(`
      SELECT COALESCE(-SUM(monto) FILTER (WHERE tipo = 'consumo_recibo'), 0) AS consumido,
             COUNT(*) FILTER (WHERE tipo = 'anulacion') AS ya_devuelto
      FROM cliente_saldo_favor_movimientos WHERE recibo_id = $1
    `, [id]);
    if (Number(gastado.consumido) > 0 && Number(gastado.ya_devuelto) === 0) {
      await asentarSaldoFavor(client, {
        cliente_id: rec.cliente_id, tipo: 'anulacion', monto: Number(gastado.consumido), recibo_id: id,
        descripcion: `Recibo ${rec.numero} anulado: el crédito vuelve al cliente`, created_by: c.get('user')?.id ?? null,
      });
    }

    // Si el recibo era de una visita técnica, la visita no puede seguir diciendo "cobrada"
    // sin plata detrás. Se libera recibo_id para poder re-emitir (el índice único lo exige).
    await client.query(`
      UPDATE visitas_tecnicas
      SET cobro_estado='pendiente', recibo_id=NULL, bonificada_at=NULL, bonificada_por=NULL, updated_at=now()
      WHERE recibo_id=$1
    `, [id]);

    // Sin ningún pago vigente, la venta deja de estar señada: se libera la reserva.
    if (rec.operacion_id) await sincronizarReserva(client, rec.operacion_id, rec.numero, c.get('user')?.id ?? null);

    await client.query('COMMIT');
    registrarActividad(c, {
      entidad: 'recibo', entidad_id: rec.id, entidad_numero: rec.numero,
      accion: 'anular', detalle: motivo,
    });
    return c.json(rec);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

// POST /:id/generar-link — no-op para satisfacer el flujo de PDFDialog (recibos no tienen link público)
recibos.post('/:id/generar-link', async (c) => {
  return c.json({ token: '', url: '' });
});

// POST /:id/enviar-whatsapp — genera PDF del recibo y lo envía al cliente via Evolution API
recibos.post('/:id/enviar-whatsapp', async (c) => {
  const { id } = c.req.param();
  const user = c.get('user');

  // Mismo query que GET /:id (constante compartida) — incluye remito, visita técnica
  // y todos los campos del PDF
  const [{ rows: [r] }, { rows: items }, { rows: [emp] }] = await Promise.all([
    db.query(RECIBO_DETALLE_SQL, [id]),
    db.query(`
      SELECT ri.*, p.nombre AS producto_nombre
      FROM recibo_items ri LEFT JOIN catalogo_productos p ON p.id = ri.producto_id
      WHERE ri.recibo_id = $1 ORDER BY ri.orden, ri.id
    `, [id]),
    db.query(`SELECT nombre, cuit, telefono, email, direccion FROM empresa ORDER BY updated_at DESC LIMIT 1`),
  ]);

  if (!r) return c.json({ error: 'Recibo no encontrado' }, 404);
  if (!r.cliente?.telefono) return c.json({ error: 'El cliente no tiene teléfono registrado' }, 422);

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

  const numero = normalizarNumeroAR(r.cliente.telefono);

  // Generar PDF
  const empresa = emp ?? { nombre: 'César Brítez Aberturas', cuit: null, telefono: null, email: null, direccion: null };
  const pdfBuffer = await generarPDFRecibo({ ...r, items, cobrado_operacion, total_descuentos_operacion, devuelto_a_saldo_operacion, compromiso }, empresa);

  const nombre = r.cliente.tipo_persona === 'juridica'
    ? (r.cliente.razon_social ?? 'estimado/a')
    : `${r.cliente.nombre ?? ''} ${r.cliente.apellido ?? ''}`.trim() || 'estimado/a';
  const monto = Number(r.monto_total).toLocaleString('es-AR', { style: 'currency', currency: 'ARS', minimumFractionDigits: 0 });

  const { rows: [tpl] } = await db.query(
    `SELECT contenido FROM mensajes_plantilla WHERE clave = 'recibo_cliente'`
  );
  const plantilla: string = tpl?.contenido ?? '';
  const caption = plantilla
    ? plantilla
        .replace(/\{\{nombre\}\}/g, nombre)
        .replace(/\{\{numero\}\}/g, r.numero)
        .replace(/\{\{monto\}\}/g, monto)
    : `Hola ${nombre}, adjuntamos el comprobante de pago recibo *N° ${r.numero}* por *${monto}*. ¡Muchas gracias! 🏠`;

  // Enviar PDF como documento (helper compartido con estado de cuenta y Compras)
  const envio = await enviarWhatsappPdf(r.cliente.telefono, pdfBuffer, `Recibo-${r.numero}.pdf`, caption);
  if (!envio.ok) return c.json({ error: envio.error }, envio.status as 422 | 500 | 502);

  db.query(
    `INSERT INTO interacciones (cliente_id, tipo, descripcion, created_by) VALUES ($1, 'whatsapp', $2, $3)`,
    [r.cliente.id, `PDF Recibo ${r.numero} enviado por WhatsApp`, user?.id ?? null]
  );

  return c.json({ enviado: true, numero });
});

export default recibos;
