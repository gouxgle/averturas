// "Para recuperar": presupuestos que no se cerraron y ameritan recontacto (campañas, fin de año).
// Todo se mide POR OPERACIÓN (no por cliente): el último envío sale de operacion_revisiones /
// enviado_wa_at y el último contacto de interacciones.operacion_id. Lo vendido (SQL_ESTADOS_VENDIDOS),
// la venta rápida, los anulados y los cambios quedan afuera.
import { db } from '../db.js';
import { SQL_ESTADOS_VENDIDOS } from './informes.js';

export const SEGMENTOS = ['con_interes', 'sin_respuesta', 'vencidos', 'rechazados', 'sin_enviar'] as const;
export type Segmento = typeof SEGMENTOS[number];

export const VENTANA_DIAS = 365;
export const DIAS_MINIMOS = 7;
/** Vigencia del link público (misma regla que routes/pub.ts: PUB_LINK_DIAS, 30 por defecto). */
export const LINK_DIAS = Number(process.env.PUB_LINK_DIAS) > 0 ? Number(process.env.PUB_LINK_DIAS) : 30;

export interface FilaRecuperar {
  id: string; numero: string; created_at: string; estado: string; precio_total: number;
  fecha_validez: string | null;
  dias_desde_envio: number | null; dias_desde_contacto: number | null;
  visto: boolean; link_vistas: number;
  respuesta_cliente: string | null; motivo_rechazo: string | null; comentario_rechazo: string | null;
  cliente: { id: string; nombre: string | null; apellido: string | null; razon_social: string | null; tipo_persona: string; telefono: string | null };
  oportunidad_pendiente: string | null;
  recotizar_pendiente: boolean;
  segmento: Segmento;
}

const EXCLUIDAS = `
  o.estado IN ('presupuesto','enviado','rechazado')
  AND o.estado NOT IN ${SQL_ESTADOS_VENDIDOS}
  AND NOT o.es_venta_rapida AND NOT o.es_cambio
  AND o.created_at >= now() - INTERVAL '${VENTANA_DIAS} days'`;

export async function filasRecuperar(): Promise<FilaRecuperar[]> {
  const { rows } = await db.query(`
    WITH base AS (
      SELECT o.id, o.numero, o.created_at, o.estado, o.precio_total::numeric AS precio_total, o.fecha_validez,
        o.respuesta_cliente, o.motivo_rechazo, o.comentario_rechazo, o.cliente_id,
        GREATEST(
          (SELECT MAX(r.enviada_at) FROM operacion_revisiones r WHERE r.operacion_id = o.id),
          o.enviado_wa_at
        ) AS enviado_at,
        (SELECT MAX(i.created_at) FROM interacciones i WHERE i.operacion_id = o.id) AS contacto_at,
        (SELECT r.primera_vista_at FROM operacion_revisiones r WHERE r.operacion_id = o.id ORDER BY r.revision DESC LIMIT 1) AS visto_at,
        COALESCE((SELECT r.vistas FROM operacion_revisiones r WHERE r.operacion_id = o.id ORDER BY r.revision DESC LIMIT 1), 0)::int AS link_vistas,
        (SELECT MIN(op.fecha_recontacto) FROM oportunidades op
          WHERE op.operacion_id_origen = o.id AND op.estado = 'pendiente') AS oportunidad_pendiente,
        EXISTS (SELECT 1 FROM tareas t WHERE t.operacion_id = o.id AND t.tipo_accion = 'recotizar' AND NOT t.completada) AS recotizar_pendiente
      FROM operaciones o
      WHERE ${EXCLUIDAS}
    ), clasif AS (
      SELECT b.*,
        (CURRENT_DATE - b.enviado_at::date) AS dias_envio,
        (CURRENT_DATE - b.contacto_at::date) AS dias_contacto,
        CASE
          WHEN b.estado IN ('presupuesto','enviado') AND b.respuesta_cliente IS NOT NULL THEN 'con_interes'
          WHEN b.estado = 'enviado' AND b.respuesta_cliente IS NULL
               AND (b.fecha_validez IS NULL OR b.fecha_validez >= CURRENT_DATE)
               AND b.enviado_at IS NOT NULL AND (CURRENT_DATE - b.enviado_at::date) >= ${DIAS_MINIMOS} THEN 'sin_respuesta'
          WHEN b.estado IN ('presupuesto','enviado') AND b.fecha_validez < CURRENT_DATE THEN 'vencidos'
          WHEN b.estado = 'rechazado' THEN 'rechazados'
          WHEN b.estado = 'presupuesto' AND b.enviado_at IS NULL
               AND (CURRENT_DATE - b.created_at::date) >= ${DIAS_MINIMOS} THEN 'sin_enviar'
        END AS segmento
      FROM base b
    )
    SELECT k.id, k.numero, k.created_at, k.estado, k.precio_total, k.fecha_validez,
      k.dias_envio::int AS dias_desde_envio, k.dias_contacto::int AS dias_desde_contacto,
      (k.visto_at IS NOT NULL) AS visto, k.link_vistas,
      k.respuesta_cliente, k.motivo_rechazo, k.comentario_rechazo,
      json_build_object('id', c.id, 'nombre', c.nombre, 'apellido', c.apellido, 'razon_social', c.razon_social,
        'tipo_persona', c.tipo_persona, 'telefono', c.telefono) AS cliente,
      k.oportunidad_pendiente, k.recotizar_pendiente, k.segmento
    FROM clasif k JOIN clientes c ON c.id = k.cliente_id
    WHERE k.segmento IS NOT NULL
    ORDER BY array_position(ARRAY['con_interes','sin_respuesta','vencidos','rechazados','sin_enviar'], k.segmento),
             k.precio_total DESC, k.created_at DESC
  `);
  return rows.map(r => ({ ...r, precio_total: parseFloat(r.precio_total) }));
}

export async function visitasSinPresupuesto() {
  const { rows } = await db.query(`
    SELECT vt.id, vt.numero, vt.fecha_visita, vt.created_at, (vt.recibo_id IS NOT NULL) AS cobrada,
      json_build_object('id', c.id, 'nombre', c.nombre, 'apellido', c.apellido, 'razon_social', c.razon_social,
        'tipo_persona', c.tipo_persona, 'telefono', c.telefono) AS cliente
    FROM visitas_tecnicas vt JOIN clientes c ON c.id = vt.cliente_id
    WHERE vt.estado = 'relevada' AND vt.operacion_id IS NULL
      AND vt.created_at >= now() - INTERVAL '${VENTANA_DIAS} days'
    ORDER BY vt.created_at DESC
  `);
  return rows;
}

/** Clientes con 2+ presupuestos en la ventana y ninguna venta en ella (venta rápida incluida). */
export async function clientesMultiples() {
  const { rows } = await db.query(`
    SELECT c.id, json_build_object('id', c.id, 'nombre', c.nombre, 'apellido', c.apellido, 'razon_social', c.razon_social,
        'tipo_persona', c.tipo_persona, 'telefono', c.telefono) AS cliente,
      COUNT(*)::int AS cantidad, COALESCE(SUM(o.precio_total), 0)::numeric AS monto, MAX(o.created_at) AS ultimo
    FROM operaciones o JOIN clientes c ON c.id = o.cliente_id
    WHERE ${EXCLUIDAS}
      AND NOT EXISTS (
        SELECT 1 FROM operaciones v WHERE v.cliente_id = o.cliente_id AND v.estado IN ${SQL_ESTADOS_VENDIDOS}
          AND v.created_at >= now() - INTERVAL '${VENTANA_DIAS} days')
    GROUP BY c.id HAVING COUNT(*) >= 2
    ORDER BY SUM(o.precio_total) DESC
  `);
  return rows.map(r => ({ ...r, monto: parseFloat(r.monto) }));
}

export function armarResumen(
  filas: FilaRecuperar[], visitas: unknown[], multiples: unknown[],
) {
  const por_segmento = Object.fromEntries(SEGMENTOS.map(s => [s, { cantidad: 0, monto: 0 }])) as Record<Segmento, { cantidad: number; monto: number }>;
  const motivos = new Map<string, { motivo: string; cantidad: number; monto: number }>();
  for (const f of filas) {
    por_segmento[f.segmento].cantidad++;
    por_segmento[f.segmento].monto += f.precio_total;
    if (f.segmento === 'rechazados') {
      const m = f.motivo_rechazo?.trim() || 'Sin motivo';
      const e = motivos.get(m) ?? { motivo: m, cantidad: 0, monto: 0 };
      e.cantidad++; e.monto += f.precio_total;
      motivos.set(m, e);
    }
  }
  return {
    por_segmento,
    total: { cantidad: filas.length, monto: filas.reduce((a, f) => a + f.precio_total, 0) },
    motivos_rechazo: [...motivos.values()].sort((a, b) => b.cantidad - a.cantidad || b.monto - a.monto),
    visitas_sin_presupuesto: visitas.length,
    clientes_multiples: multiples.length,
  };
}

export async function obtenerParaRecuperar(soloResumen = false) {
  const [filas, visitas, multiples] = await Promise.all([filasRecuperar(), visitasSinPresupuesto(), clientesMultiples()]);
  const resumen = armarResumen(filas, visitas, multiples);
  return soloResumen ? { resumen } : { resumen, filas, visitas_sin_presupuesto: visitas, clientes_multiples: multiples };
}

// ── Recontacto por WhatsApp ──────────────────────────────────────────────

export const CLAVE_SEGUIMIENTO = 'presupuesto_seguimiento';
export const CLAVE_SEGUIMIENTO_SIN_LINK = 'presupuesto_seguimiento_vencido';

const FALLBACK_CON_LINK = 'Hola {{nombre}}, ¿cómo estás? Te escribimos para saber si pudiste ver el presupuesto *{{numero}}*. Lo podés revisar acá:\n{{link}}\n\nCualquier duda o cambio que necesites, avisanos.';
const FALLBACK_SIN_LINK = 'Hola {{nombre}}, ¿cómo estás? Te escribimos por el presupuesto *{{numero}}*. Si todavía te interesa, podemos actualizarlo con los precios de hoy. ¿Te lo preparamos?';

export interface MensajeRecontacto {
  mensaje: string; con_link: boolean; telefono: string | null; operacion_id: string; cliente_id: string; numero: string;
}

/** Texto propuesto para recontactar una proforma: con su link si sigue vigente, o la variante que ofrece actualizarla. */
export async function armarMensajeRecontacto(operacionId: string): Promise<MensajeRecontacto | null> {
  const { rows: [op] } = await db.query(`
    SELECT o.id, o.numero, o.estado, o.fecha_validez, o.cliente_id,
      c.nombre, c.apellido, c.razon_social, c.tipo_persona, c.telefono,
      (SELECT r.token FROM operacion_revisiones r
        WHERE r.operacion_id = o.id AND r.enviada_at > now() - make_interval(days => ${LINK_DIAS})
        ORDER BY r.revision DESC LIMIT 1) AS token_vigente,
      (o.fecha_validez IS NOT NULL AND o.fecha_validez < CURRENT_DATE) AS vencido
    FROM operaciones o JOIN clientes c ON c.id = o.cliente_id WHERE o.id = $1`, [operacionId]);
  if (!op) return null;

  const nombre = op.tipo_persona === 'juridica'
    ? (op.razon_social ?? 'estimado/a')
    : (op.nombre ?? '').trim() || (op.apellido ?? '').trim() || 'estimado/a';
  const numero = (op.numero as string).replace(/^OP-/, 'PRO-');
  // El link solo sirve si la proforma sigue abierta: vencida o rechazada se ofrece actualizarla.
  const conLink = !!op.token_vigente && ['presupuesto', 'enviado'].includes(op.estado) && !op.vencido;
  const clave = conLink ? CLAVE_SEGUIMIENTO : CLAVE_SEGUIMIENTO_SIN_LINK;
  const { rows: [tpl] } = await db.query(`SELECT contenido FROM mensajes_plantilla WHERE clave = $1`, [clave]);
  const appUrl = (process.env.APP_URL ?? 'http://localhost:3000').replace(/\/$/, '');
  const link = conLink ? `${appUrl}/p/${op.token_vigente}` : '';
  const mensaje = ((tpl?.contenido as string | undefined) ?? (conLink ? FALLBACK_CON_LINK : FALLBACK_SIN_LINK))
    .replace(/\{\{nombre\}\}/g, nombre)
    .replace(/\{\{numero\}\}/g, numero)
    .replace(/\{\{(link|url)\}\}/g, link);
  return { mensaje, con_link: conLink, telefono: op.telefono, operacion_id: op.id, cliente_id: op.cliente_id, numero };
}
