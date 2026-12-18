import { Hono } from 'hono';
import { db } from '../db.js';
import { hoyAR } from '../lib/fechas.js';
import { sincronizarAvisosVencimientos } from '../lib/vencimientos.js';

const notificaciones = new Hono();

// GET /notificaciones — aprobaciones online + respuestas del cliente (presupuestos),
// recepciones con problemas (remitos), oportunidades futuras que llegaron a su fecha
// y entregas programadas (día antes / hora antes), todo no leído, por fecha del evento.
notificaciones.get('/', async (c) => {
  // Los reintegros de dinero avisan SOLO a los administradores (los hace cualquiera, se enteran ellos).
  const esAdmin = (c.get('user') as { rol?: string } | undefined)?.rol === 'admin';
  const hoy = hoyAR();
  // Sin cron: los avisos de vencimientos de la plataforma se generan al leer (una sola query).
  if (esAdmin) await sincronizarAvisosVencimientos(hoy).catch(() => {});
  const { rows } = await db.query(`
    SELECT 'presupuesto' AS tipo, o.id, o.numero, o.aprobado_online_at, o.respuesta_cliente,
      o.precio_total,
      GREATEST(o.aprobado_online_at, o.respuesta_cliente_at, o.rechazado_online_at) AS evento_at,
      NULL::text AS recepcion_estado, NULL::text AS recepcion_obs,
      o.motivo_rechazo AS detalle,
      jsonb_build_object(
        'rechazado_online_at', o.rechazado_online_at,
        'comentario_rechazo', o.comentario_rechazo) AS data,
      json_build_object(
        'nombre', cl.nombre, 'apellido', cl.apellido,
        'razon_social', cl.razon_social, 'tipo_persona', cl.tipo_persona
      ) AS cliente
    FROM operaciones o
    JOIN clientes cl ON cl.id = o.cliente_id
    WHERE (o.aprobado_online_at IS NOT NULL
        OR o.respuesta_cliente_at IS NOT NULL
        OR o.rechazado_online_at IS NOT NULL)
      AND o.notif_leida = false

    UNION ALL

    SELECT 'remito' AS tipo, r.id, r.numero, NULL::timestamptz, NULL::text,
      NULL::numeric, r.recepcion_at AS evento_at,
      r.recepcion_estado, r.recepcion_obs, NULL::text AS detalle,
      NULL::jsonb AS data,
      json_build_object(
        'nombre', cl.nombre, 'apellido', cl.apellido,
        'razon_social', cl.razon_social, 'tipo_persona', cl.tipo_persona
      ) AS cliente
    FROM remitos r
    JOIN clientes cl ON cl.id = r.cliente_id
    WHERE r.recepcion_estado IN ('con_observaciones', 'no_conforme')
      AND r.notif_leida = false

    UNION ALL

    SELECT 'oportunidad' AS tipo, op.id, NULL::text AS numero, NULL::timestamptz, NULL::text,
      NULL::numeric, (op.fecha_recontacto + TIME '09:00')::timestamptz AS evento_at,
      NULL::text AS recepcion_estado, NULL::text AS recepcion_obs, op.motivo AS detalle,
      NULL::jsonb AS data,
      json_build_object(
        'nombre', cl.nombre, 'apellido', cl.apellido,
        'razon_social', cl.razon_social, 'tipo_persona', cl.tipo_persona
      ) AS cliente
    FROM oportunidades op
    JOIN clientes cl ON cl.id = op.cliente_id
    WHERE op.estado = 'pendiente'
      AND op.fecha_recontacto <= CURRENT_DATE
      AND op.notif_leida = false

    UNION ALL

    SELECT 'entrega_dia_antes' AS tipo, r.id, r.numero, NULL::timestamptz, NULL::text,
      NULL::numeric, (r.fecha_entrega_est - 1 + TIME '09:00')::timestamptz AS evento_at,
      NULL::text AS recepcion_estado, NULL::text AS recepcion_obs,
      NULL::text AS detalle,
      jsonb_build_object('telefono', cl.telefono, 'direccion_entrega', r.direccion_entrega) AS data,
      json_build_object(
        'nombre', cl.nombre, 'apellido', cl.apellido,
        'razon_social', cl.razon_social, 'tipo_persona', cl.tipo_persona
      ) AS cliente
    FROM remitos r
    JOIN clientes cl ON cl.id = r.cliente_id
    WHERE r.estado = 'emitido'
      AND r.fecha_entrega_est = CURRENT_DATE + 1
      AND r.recordatorio_dia_antes_visto = false

    UNION ALL

    SELECT 'entrega_hora_antes' AS tipo, r.id, r.numero, NULL::timestamptz, NULL::text,
      NULL::numeric,
      ((r.fecha_entrega_est + r.hora_entrega_est)::timestamptz - INTERVAL '1 hour') AS evento_at,
      NULL::text AS recepcion_estado, NULL::text AS recepcion_obs,
      to_char(r.hora_entrega_est, 'HH24:MI') AS detalle,
      jsonb_build_object('telefono', cl.telefono, 'direccion_entrega', r.direccion_entrega) AS data,
      json_build_object(
        'nombre', cl.nombre, 'apellido', cl.apellido,
        'razon_social', cl.razon_social, 'tipo_persona', cl.tipo_persona
      ) AS cliente
    FROM remitos r
    JOIN clientes cl ON cl.id = r.cliente_id
    WHERE r.estado = 'emitido'
      AND r.hora_entrega_est IS NOT NULL
      AND (r.fecha_entrega_est + r.hora_entrega_est)::timestamptz BETWEEN NOW() AND NOW() + INTERVAL '1 hour'
      AND r.recordatorio_hora_antes_visto = false

    UNION ALL

    -- Compras: OC con la fecha prometida vencida y todavía esperando mercadería.
    -- No hace falta cron: la demora se calcula al leer (fecha_prometida < hoy) y el
    -- flag demora_notif_leida se resetea cuando el proveedor da una fecha nueva.
    SELECT 'compra_demorada' AS tipo, p.id, p.numero, NULL::timestamptz, NULL::text,
      p.total AS precio_total,
      (p.fecha_prometida + TIME '09:00')::timestamptz AS evento_at,
      NULL::text AS recepcion_estado, NULL::text AS recepcion_obs,
      (CURRENT_DATE - p.fecha_prometida)::text AS detalle,
      jsonb_build_object(
        'proveedor', prov.nombre, 'telefono', prov.telefono,
        'dias_demora', (CURRENT_DATE - p.fecha_prometida)::int,
        'estado_logistica', p.estado_logistica) AS data,
      CASE WHEN cl.id IS NOT NULL
        THEN json_build_object('nombre', cl.nombre, 'apellido', cl.apellido,
               'razon_social', cl.razon_social, 'tipo_persona', cl.tipo_persona)
        ELSE json_build_object('nombre', prov.nombre, 'apellido', NULL,
               'razon_social', NULL, 'tipo_persona', 'fisica') END AS cliente
    FROM pedidos p
    JOIN proveedores prov ON prov.id = p.proveedor_id
    LEFT JOIN operaciones o ON o.id = p.operacion_id
    LEFT JOIN clientes cl ON cl.id = o.cliente_id
    WHERE p.fecha_prometida IS NOT NULL
      AND p.fecha_prometida < CURRENT_DATE
      AND p.estado_logistica NOT IN ('borrador', 'recibida', 'cerrada', 'cancelada')
      AND p.demora_notif_leida = false

    UNION ALL

    -- Reintegros: plata que salió de caja hacia un cliente. Se avisa a los administradores cada vez.
    SELECT 'reintegro' AS tipo, rei.id, rei.numero, NULL::timestamptz, NULL::text,
      rei.monto AS precio_total, rei.created_at AS evento_at,
      NULL::text AS recepcion_estado, NULL::text AS recepcion_obs,
      rei.forma_pago AS detalle,
      jsonb_build_object('por', u.nombre, 'por_id', rei.created_by, 'forma_pago', rei.forma_pago, 'devolucion_numero', d.numero) AS data,
      json_build_object(
        'nombre', cl.nombre, 'apellido', cl.apellido,
        'razon_social', cl.razon_social, 'tipo_persona', cl.tipo_persona
      ) AS cliente
    FROM reintegros rei
    JOIN clientes cl ON cl.id = rei.cliente_id
    LEFT JOIN usuarios u ON u.id = rei.created_by
    LEFT JOIN devoluciones d ON d.id = rei.devolucion_id
    WHERE $1::boolean AND rei.estado = 'emitido' AND rei.notif_leida = false

    UNION ALL

    -- Devoluciones registradas por alguien que NO es admin: el administrador se entera (stock que vuelve,
    -- saldo a favor, cambio). Las que hace un admin no avisan: ya lo sabe.
    SELECT 'devolucion' AS tipo, dv.id, dv.numero, NULL::timestamptz, NULL::text,
      dv.valor_total AS precio_total, dv.created_at AS evento_at,
      NULL::text AS recepcion_estado, NULL::text AS recepcion_obs,
      dv.motivo AS detalle,
      jsonb_build_object('por', u.nombre, 'por_id', dv.created_by, 'cambio', oc.numero,
        'credito', dv.credito_monto, 'reintegro', dv.reintegro_monto) AS data,
      json_build_object(
        'nombre', cl.nombre, 'apellido', cl.apellido,
        'razon_social', cl.razon_social, 'tipo_persona', cl.tipo_persona
      ) AS cliente
    FROM devoluciones dv
    JOIN clientes cl ON cl.id = dv.cliente_id
    LEFT JOIN usuarios u ON u.id = dv.created_by
    LEFT JOIN operaciones oc ON oc.id = dv.operacion_cambio_id
    WHERE $1::boolean AND dv.estado = 'emitida' AND dv.notif_leida = false
      AND u.rol IS DISTINCT FROM 'admin'

    UNION ALL

    -- Post venta: el cliente respondió la encuesta y algún puntaje es 2 o menos (cliente insatisfecho)
    SELECT 'postventa_insatisfecho' AS tipo, ps.id, op.numero, NULL::timestamptz, NULL::text,
      NULL::numeric, ps.respondido_at AS evento_at,
      NULL::text AS recepcion_estado, NULL::text AS recepcion_obs,
      ps.comentario AS detalle,
      jsonb_build_object('productos', ps.puntaje_productos, 'entrega', ps.puntaje_entrega, 'atencion', ps.puntaje_atencion,
        'telefono', cl.telefono) AS data,
      json_build_object(
        'nombre', cl.nombre, 'apellido', cl.apellido,
        'razon_social', cl.razon_social, 'tipo_persona', cl.tipo_persona
      ) AS cliente
    FROM postventa_seguimientos ps
    JOIN clientes cl ON cl.id = ps.cliente_id
    JOIN operaciones op ON op.id = ps.operacion_id
    WHERE ps.estado = 'respondido' AND ps.notif_leida = false
      AND LEAST(COALESCE(ps.puntaje_productos, 5), COALESCE(ps.puntaje_entrega, 5), COALESCE(ps.puntaje_atencion, 5)) <= 2

    UNION ALL

    -- Pagos online (Mercado Pago): cobros aprobados y, sobre todo, devoluciones y contracargos.
    SELECT 'pago_online' AS tipo, po.id, o.numero, NULL::timestamptz, NULL::text,
      po.monto AS precio_total, COALESCE(po.aprobado_at, po.updated_at) AS evento_at,
      NULL::text AS recepcion_estado, NULL::text AS recepcion_obs,
      CASE po.estado WHEN 'aprobado' THEN 'Pago online recibido'
                     WHEN 'reembolsado' THEN 'Pago devuelto por Mercado Pago'
                     ELSE 'Contracargo de Mercado Pago' END AS detalle,
      jsonb_build_object('operacion_id', po.operacion_id, 'numero', o.numero,
        'monto', COALESCE(po.monto_pagado, po.monto), 'recibo_numero', rc.numero, 'estado', po.estado) AS data,
      json_build_object(
        'nombre', cl.nombre, 'apellido', cl.apellido,
        'razon_social', cl.razon_social, 'tipo_persona', cl.tipo_persona
      ) AS cliente
    FROM pagos_online po
    JOIN operaciones o ON o.id = po.operacion_id
    JOIN clientes cl ON cl.id = o.cliente_id
    LEFT JOIN recibos rc ON rc.id = po.recibo_id
    WHERE po.notif_leida = false AND po.estado IN ('aprobado', 'reembolsado', 'contracargo')

    UNION ALL

    -- Transferencias informadas (comprobante enviado por el cliente o cargado por un operador), a verificar. Solo admin.
    SELECT 'transferencia_informada' AS tipo, po.id, o.numero, NULL::timestamptz, NULL::text,
      po.monto AS precio_total, COALESCE(po.informado_at, po.created_at) AS evento_at,
      NULL::text AS recepcion_estado, NULL::text AS recepcion_obs,
      'Transferencia informada' AS detalle,
      jsonb_build_object('pago_id', po.id, 'operacion_id', po.operacion_id, 'numero', o.numero, 'monto', po.monto,
        'origen', po.origen, 'cliente', trim(COALESCE(cl.razon_social, cl.nombre || ' ' || COALESCE(cl.apellido, '')))) AS data,
      json_build_object(
        'nombre', cl.nombre, 'apellido', cl.apellido,
        'razon_social', cl.razon_social, 'tipo_persona', cl.tipo_persona
      ) AS cliente
    FROM pagos_online po
    JOIN operaciones o ON o.id = po.operacion_id
    JOIN clientes cl ON cl.id = o.cliente_id
    WHERE $1::boolean AND po.canal = 'transferencia' AND po.estado = 'informado' AND po.notif_leida = false

    UNION ALL

    -- Vencimientos de la plataforma (hosting, dominio, sistema…): alarma a 10 días, a 3 y vencido. Solo admin.
    -- Se listan los avisos del vencimiento vigente; al renovar quedan leídos y no se vuelven a generar.
    SELECT 'vencimiento_plataforma' AS tipo, va.id, NULL::text, NULL::timestamptz, NULL::text,
      vp.monto_ref AS precio_total, va.created_at AS evento_at,
      NULL::text AS recepcion_estado, NULL::text AS recepcion_obs,
      CASE va.nivel
        WHEN 'vencido' THEN 'VENCIDO: ' || vp.nombre || ' — renovar ya'
        WHEN '3_dias' THEN 'Vence en ' || GREATEST(vp.vence_el - $2::date, 0) || ' días: ' || vp.nombre
        ELSE 'Faltan ' || GREATEST(vp.vence_el - $2::date, 0) || ' días para renovar ' || vp.nombre END AS detalle,
      jsonb_build_object('vencimiento_id', vp.id, 'nombre', vp.nombre, 'vence_el', to_char(vp.vence_el, 'YYYY-MM-DD'),
        'dias_restantes', (vp.vence_el - $2::date)::int, 'nivel', va.nivel) AS data,
      json_build_object('nombre', vp.nombre, 'apellido', NULL, 'razon_social', NULL, 'tipo_persona', 'fisica') AS cliente
    FROM vencimiento_avisos va
    JOIN vencimientos_plataforma vp ON vp.id = va.vencimiento_id
    WHERE $1::boolean AND vp.activo AND va.vence_el = vp.vence_el AND va.notif_leida = false

    ORDER BY evento_at DESC
    LIMIT 50
  `, [esAdmin, hoy]);
  return c.json(rows);
});

// PATCH /notificaciones/vista — marca UNA sola como leída.
// La usa el aviso emergente al darle "Aceptar": si solo existiera "marcar todas",
// aceptar un aviso borraría de la campanita los otros que todavía no se vieron.
const MARCAR_UNA: Record<string, string> = {
  presupuesto:        `UPDATE operaciones SET notif_leida = true WHERE id = $1`,
  remito:             `UPDATE remitos SET notif_leida = true WHERE id = $1`,
  oportunidad:        `UPDATE oportunidades SET notif_leida = true WHERE id = $1`,
  entrega_dia_antes:  `UPDATE remitos SET recordatorio_dia_antes_visto = true WHERE id = $1`,
  entrega_hora_antes: `UPDATE remitos SET recordatorio_hora_antes_visto = true WHERE id = $1`,
  compra_demorada:    `UPDATE pedidos SET demora_notif_leida = true WHERE id = $1`,
  reintegro:          `UPDATE reintegros SET notif_leida = true WHERE id = $1`,
  devolucion:         `UPDATE devoluciones SET notif_leida = true WHERE id = $1`,
  postventa_insatisfecho: `UPDATE postventa_seguimientos SET notif_leida = true WHERE id = $1`,
  pago_online:        `UPDATE pagos_online SET notif_leida = true WHERE id = $1 AND estado <> 'informado'`,
  // Solo admin (ver el chequeo en el handler).
  transferencia_informada: `UPDATE pagos_online SET notif_leida = true WHERE id = $1 AND estado = 'informado'`,
  // Solo admin (ver el chequeo en el handler): el flag es global.
  vencimiento_plataforma: `UPDATE vencimiento_avisos SET notif_leida = true WHERE id = $1`,
};

notificaciones.patch('/vista', async (c) => {
  const b = await c.req.json().catch(() => ({}));
  const tipo = typeof b?.tipo === 'string' ? b.tipo : '';
  const id   = typeof b?.id === 'string' ? b.id : '';
  const sql  = MARCAR_UNA[tipo];
  if (!sql || !id) return c.json({ error: 'tipo o id inválido' }, 400);
  // Los avisos de vencimientos son solo de administradores: un vendedor no los marca (respuesta OK sin cambios).
  if ((tipo === 'vencimiento_plataforma' || tipo === 'transferencia_informada') && (c.get('user') as { rol?: string } | undefined)?.rol !== 'admin') {
    return c.json({ ok: true, sin_cambios: true });
  }
  await db.query(sql, [id]);
  return c.json({ ok: true });
});

// PATCH /notificaciones/marcar-leidas — marca todas como leídas
notificaciones.patch('/marcar-leidas', async (c) => {
  await db.query(
    `UPDATE operaciones SET notif_leida = true
     WHERE (aprobado_online_at IS NOT NULL OR respuesta_cliente_at IS NOT NULL) AND notif_leida = false`
  );
  await db.query(
    `UPDATE remitos SET notif_leida = true
     WHERE recepcion_estado IN ('con_observaciones', 'no_conforme') AND notif_leida = false`
  );
  await db.query(
    `UPDATE oportunidades SET notif_leida = true
     WHERE estado = 'pendiente' AND fecha_recontacto <= CURRENT_DATE AND notif_leida = false`
  );
  await db.query(
    `UPDATE remitos SET recordatorio_dia_antes_visto = true
     WHERE estado = 'emitido' AND fecha_entrega_est = CURRENT_DATE + 1 AND recordatorio_dia_antes_visto = false`
  );
  await db.query(
    `UPDATE remitos SET recordatorio_hora_antes_visto = true
     WHERE estado = 'emitido' AND hora_entrega_est IS NOT NULL
       AND (fecha_entrega_est + hora_entrega_est)::timestamptz BETWEEN NOW() AND NOW() + INTERVAL '1 hour'
       AND recordatorio_hora_antes_visto = false`
  );
  await db.query(
    `UPDATE pedidos SET demora_notif_leida = true
     WHERE fecha_prometida IS NOT NULL AND fecha_prometida < CURRENT_DATE
       AND estado_logistica NOT IN ('borrador','recibida','cerrada','cancelada')
       AND demora_notif_leida = false`
  );
  await db.query(`UPDATE postventa_seguimientos SET notif_leida = true WHERE estado = 'respondido' AND notif_leida = false`);
  await db.query(`UPDATE pagos_online SET notif_leida = true WHERE notif_leida = false AND estado <> 'informado'`);
  // Solo un admin marca como leídos los avisos de reintegros: un vendedor que toca "marcar leídas"
  // no puede borrarle al administrador un aviso que nunca vio.
  if ((c.get('user') as { rol?: string } | undefined)?.rol === 'admin') {
    await db.query(`UPDATE reintegros SET notif_leida = true WHERE notif_leida = false`);
    await db.query(`UPDATE devoluciones SET notif_leida = true WHERE notif_leida = false`);
    await db.query(`UPDATE vencimiento_avisos SET notif_leida = true WHERE notif_leida = false`);
    await db.query(`UPDATE pagos_online SET notif_leida = true WHERE notif_leida = false AND estado = 'informado'`);
  }
  return c.json({ ok: true });
});

export default notificaciones;
