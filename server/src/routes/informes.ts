import { Hono } from 'hono';
import { db } from '../db.js';
import { hoyAR } from '../lib/fechas.js';
import { z } from 'zod';
import { SQL_ESTADOS_VENDIDOS, obtenerBalance } from '../lib/informes.js';

const informes = new Hono();

informes.get('/resumen', async (c) => {
  const ahora = new Date();
  const primerDiaMes = new Date(ahora.getFullYear(), ahora.getMonth(), 1);

  const desde = c.req.query('desde') ?? primerDiaMes.toISOString().slice(0, 10);
  const hasta = c.req.query('hasta') ?? hoyAR(ahora);

  // Período anterior (misma duración, inmediatamente antes)
  const desdeDate = new Date(desde + 'T12:00:00');
  const hastaDate = new Date(hasta + 'T12:00:00');
  const duracionMs = hastaDate.getTime() - desdeDate.getTime() + 86400000;
  const desdePrev = new Date(desdeDate.getTime() - duracionMs).toISOString().slice(0, 10);
  const hastaPrev = new Date(desdeDate.getTime() - 86400000).toISOString().slice(0, 10);

  const [
    statsResult,
    statsPrevResult,
    evolucionResult,
    evolucionPrevResult,
    comercialResult,
    finanzasResult,
    topTiposResult,
    stockCountsResult,
    opsEstadosResult,
    comprasResult,
    topClientesResult,
    metodospagoResult,
    objetivoResult,
    descuentosResult,
    topClientesDescuentoResult,
    remitosRecientesResult,
    recibosRecientesResult,
    visitasTecnicasResult,
  ] = await Promise.all([

    // 1. KPIs principales (período actual) — "ventas" = remitos entregados en el período
    // (no aprobación): recién cuenta como venta cuando efectivamente se entregó, incluye venta rápida.
    db.query(`
      SELECT
        (SELECT COALESCE(SUM(o.precio_total), 0)::numeric
         FROM remitos rem JOIN operaciones o ON o.id = rem.operacion_id
         WHERE rem.estado = 'entregado' AND rem.fecha_entrega_real BETWEEN $1::date AND $2::date
        ) AS ventas_periodo,
        (SELECT COUNT(*)::int
         FROM remitos rem JOIN operaciones o ON o.id = rem.operacion_id
         WHERE rem.estado = 'entregado' AND rem.fecha_entrega_real BETWEEN $1::date AND $2::date
           AND o.es_venta_rapida = true
        ) AS ventas_rapidas_cant,
        (SELECT COALESCE(SUM(o.precio_total), 0)::numeric
         FROM remitos rem JOIN operaciones o ON o.id = rem.operacion_id
         WHERE rem.estado = 'entregado' AND rem.fecha_entrega_real BETWEEN $1::date AND $2::date
           AND o.es_venta_rapida = true
        ) AS ventas_rapidas_monto,
        -- Cobrado = lo que entró a caja: el saldo a favor aplicado es crédito de una compra ya cobrada
        (SELECT COALESCE(SUM(rpe.monto), 0)::numeric FROM recibo_pagos_efectivos rpe JOIN recibos r ON r.id = rpe.recibo_id
         WHERE r.estado = 'emitido' AND r.fecha BETWEEN $1::date AND $2::date AND NOT rpe.es_saldo_favor
        ) AS cobrado_periodo,
        (SELECT COALESCE(SUM(rpe.monto), 0)::numeric FROM recibo_pagos_efectivos rpe JOIN recibos r ON r.id = rpe.recibo_id
         WHERE r.estado = 'emitido' AND r.fecha BETWEEN $1::date AND $2::date AND rpe.es_saldo_favor
        ) AS saldo_favor_aplicado,
        -- Devoluciones del período (valor devuelto) y pérdidas: mercadería que volvió y no reingresó a stock, al costo
        (SELECT COALESCE(SUM(valor_total), 0)::numeric FROM devoluciones
         WHERE estado = 'emitida' AND fecha BETWEEN $1::date AND $2::date
        ) AS devoluciones_periodo,
        (SELECT COALESCE(SUM(di.cantidad * COALESCE(cp.costo_base, 0)), 0)::numeric
         FROM devolucion_items di JOIN devoluciones dv ON dv.id = di.devolucion_id
         LEFT JOIN catalogo_productos cp ON cp.id = di.producto_id
         WHERE dv.estado = 'emitida' AND dv.fecha BETWEEN $1::date AND $2::date AND di.destino = 'no_reingresa'
        ) AS perdidas_costo_periodo,
        (SELECT COALESCE(SUM(di.cantidad), 0)::int
         FROM devolucion_items di JOIN devoluciones dv ON dv.id = di.devolucion_id
         WHERE dv.estado = 'emitida' AND dv.fecha BETWEEN $1::date AND $2::date AND di.destino = 'no_reingresa'
        ) AS perdidas_unidades_periodo,
        -- Egresos de caja: dinero devuelto a clientes (reintegros). Caja neta = cobrado − reintegros.
        (SELECT COALESCE(SUM(monto), 0)::numeric FROM reintegros
         WHERE estado = 'emitido' AND fecha BETWEEN $1::date AND $2::date
        ) AS reintegros_periodo,
        (SELECT COALESCE(json_agg(json_build_object('forma_pago', x.forma_pago, 'monto', x.m) ORDER BY x.m DESC), '[]'::json)
         FROM (SELECT forma_pago, SUM(monto)::numeric AS m FROM reintegros
               WHERE estado = 'emitido' AND fecha BETWEEN $1::date AND $2::date GROUP BY forma_pago) x
        ) AS reintegros_por_metodo,
        (SELECT COALESCE(SUM(monto), 0)::numeric FROM compromisos_pago WHERE estado = 'pendiente') AS pendiente_cobro,
        (SELECT COUNT(*)::int FROM catalogo_productos cp
         WHERE cp.activo = true AND cp.stock_minimo > 0
           AND stock_fisico(cp.id) <= cp.stock_minimo
        ) AS stock_critico,
        (SELECT COUNT(*)::int FROM remitos
         WHERE estado = 'emitido' AND fecha_entrega_est IS NOT NULL AND fecha_entrega_est < CURRENT_DATE
        ) AS entregas_atrasadas
    `, [desde, hasta]),

    // 2. KPIs período anterior (solo ventas y cobrado para % cambio)
    db.query(`
      SELECT
        (SELECT COALESCE(SUM(o.precio_total), 0)::numeric
         FROM remitos rem JOIN operaciones o ON o.id = rem.operacion_id
         WHERE rem.estado = 'entregado' AND rem.fecha_entrega_real BETWEEN $1::date AND $2::date
        ) AS ventas_periodo,
        (SELECT COALESCE(SUM(rpe.monto), 0)::numeric FROM recibo_pagos_efectivos rpe JOIN recibos r ON r.id = rpe.recibo_id
         WHERE r.estado = 'emitido' AND r.fecha BETWEEN $1::date AND $2::date AND NOT rpe.es_saldo_favor
        ) AS cobrado_periodo
    `, [desdePrev, hastaPrev]),

    // 3. Evolución diaria actual (para chart) — por fecha de entrega del remito
    db.query(`
      WITH entregas AS (
        SELECT DISTINCT ON (o.id) o.id, rem.fecha_entrega_real AS fecha, o.precio_total
        FROM remitos rem
        JOIN operaciones o ON o.id = rem.operacion_id
        WHERE rem.estado = 'entregado' AND rem.fecha_entrega_real BETWEEN $1::date AND $2::date
        ORDER BY o.id, rem.fecha_entrega_real ASC
      )
      SELECT gs::date AS fecha, COALESCE(SUM(a.precio_total), 0)::numeric AS ventas
      FROM generate_series($1::date, $2::date, '1 day'::interval) gs
      LEFT JOIN entregas a ON a.fecha = gs::date
      GROUP BY gs ORDER BY gs
    `, [desde, hasta]),

    // 4. Evolución diaria período anterior
    db.query(`
      WITH entregas AS (
        SELECT DISTINCT ON (o.id) o.id, rem.fecha_entrega_real AS fecha, o.precio_total
        FROM remitos rem
        JOIN operaciones o ON o.id = rem.operacion_id
        WHERE rem.estado = 'entregado' AND rem.fecha_entrega_real BETWEEN $1::date AND $2::date
        ORDER BY o.id, rem.fecha_entrega_real ASC
      )
      SELECT gs::date AS fecha, COALESCE(SUM(a.precio_total), 0)::numeric AS ventas
      FROM generate_series($1::date, $2::date, '1 day'::interval) gs
      LEFT JOIN entregas a ON a.fecha = gs::date
      GROUP BY gs ORDER BY gs
    `, [desdePrev, hastaPrev]),

    // 5. Bloque Comercial
    db.query(`
      SELECT
        COUNT(*)::int AS total_generados,
        COUNT(*) FILTER (WHERE estado IN ${SQL_ESTADOS_VENDIDOS})::int AS aprobados,
        COUNT(*) FILTER (WHERE estado = 'rechazado')::int AS rechazados,
        COUNT(*) FILTER (WHERE estado = 'cancelado')::int AS cancelados,
        COUNT(*) FILTER (WHERE estado IN ('presupuesto','enviado'))::int AS en_proceso
      FROM operaciones
      WHERE created_at::date BETWEEN $1::date AND $2::date
    `, [desde, hasta]),

    // 6. Bloque Finanzas
    db.query(`
      SELECT
        (SELECT COALESCE(SUM(monto), 0)::numeric FROM compromisos_pago
         WHERE estado = 'pendiente' AND fecha_vencimiento < CURRENT_DATE) AS vencido,
        (SELECT ROUND(COALESCE(AVG(
           EXTRACT(EPOCH FROM (r.fecha::timestamp - o.created_at)) / 86400
         ), 0)::numeric, 1)
         FROM recibos r JOIN operaciones o ON o.id = r.operacion_id
         WHERE r.estado = 'emitido' AND r.fecha BETWEEN $1::date AND $2::date
        ) AS dias_promedio_cobro
    `, [desde, hasta]),

    // 7. Top tipos abertura por ventas en el período (remitos entregados)
    db.query(`
      SELECT
        COALESCE(ta.nombre, 'Sin clasificar') AS tipo,
        COALESCE(SUM(
          oi.precio_unitario * oi.cantidad
          + CASE WHEN oi.incluye_instalacion THEN COALESCE(oi.precio_instalacion,0) * oi.cantidad ELSE 0 END
        ), 0)::numeric AS monto_total,
        COALESCE(SUM(oi.cantidad), 0)::int AS cant_total
      FROM remitos rem
      JOIN operaciones o ON o.id = rem.operacion_id
      JOIN operacion_items oi ON oi.operacion_id = o.id
      LEFT JOIN tipos_abertura ta ON ta.id = oi.tipo_abertura_id
      WHERE rem.estado = 'entregado' AND rem.fecha_entrega_real BETWEEN $1::date AND $2::date
      GROUP BY ta.nombre
      ORDER BY monto_total DESC
      LIMIT 5
    `, [desde, hasta]),

    // 8. Conteos de stock
    db.query(`
      SELECT
        (SELECT COUNT(*)::int FROM catalogo_productos cp
         WHERE cp.activo = true
           AND NOT EXISTS (
             SELECT 1 FROM stock_movimientos sm
             WHERE sm.producto_id = cp.id AND sm.tipo LIKE 'egreso%'
               AND sm.created_at >= now() - INTERVAL '30 days'
           )
        ) AS sin_movimiento_30d,
        (SELECT COUNT(*)::int FROM catalogo_productos cp
         WHERE cp.activo = true AND cp.stock_minimo > 0
           AND stock_fisico(cp.id) <= 0
        ) AS sin_stock
    `),

    // 9. Operaciones estados + cumplimiento remitos
    db.query(`
      SELECT
        (SELECT COUNT(*)::int FROM operaciones WHERE estado = 'en_produccion') AS en_produccion,
        (SELECT COUNT(*)::int FROM operaciones WHERE estado = 'listo') AS listo,
        (SELECT COUNT(*)::int FROM operaciones
         WHERE estado IN ('en_produccion','listo')
           AND fecha_entrega_estimada IS NOT NULL AND fecha_entrega_estimada < CURRENT_DATE
        ) AS atrasadas,
        (SELECT COUNT(*)::int FROM remitos
         WHERE fecha_emision BETWEEN $1::date AND $2::date AND estado != 'cancelado') AS remitos_total,
        (SELECT COUNT(*)::int FROM remitos
         WHERE fecha_emision BETWEEN $1::date AND $2::date AND estado = 'entregado') AS remitos_entregados,
        (SELECT ROUND(COALESCE(AVG(
           EXTRACT(EPOCH FROM ((fecha_entrega_real::timestamp) - (fecha_emision::timestamp))) / 86400
         ), 0)::numeric, 1)
         FROM remitos
         WHERE fecha_emision BETWEEN $1::date AND $2::date
           AND estado = 'entregado' AND fecha_entrega_real IS NOT NULL
        ) AS dias_promedio_entrega
    `, [desde, hasta]),

    // 10. Compras del período
    db.query(`
      SELECT
        COALESCE(SUM(sm.cantidad * COALESCE(sm.costo_unitario, 0)), 0)::numeric AS compras_periodo,
        -- Deuda real del libro mayor (etapa 3 de Compras); los saldos a favor no restan
        (SELECT COALESCE(SUM(GREATEST(s.saldo, 0)), 0)::numeric
           FROM proveedor_saldos s JOIN proveedores p2 ON p2.id = s.proveedor_id
           WHERE p2.activo = true) AS deuda_proveedores
      FROM stock_lotes l
      JOIN stock_movimientos sm ON sm.lote_id = l.id AND sm.tipo = 'ingreso'
      WHERE l.fecha_ingreso::date BETWEEN $1::date AND $2::date
    `, [desde, hasta]),

    // 11. Top clientes (por remitos entregados en el período)
    db.query(`
      SELECT
        c.id, c.nombre, c.apellido, c.razon_social,
        COALESCE(SUM(o.precio_total), 0)::numeric AS total_ventas,
        COUNT(DISTINCT o.id)::int AS cant_ops
      FROM remitos rem
      JOIN operaciones o ON o.id = rem.operacion_id
      JOIN clientes c ON c.id = o.cliente_id
      WHERE rem.estado = 'entregado' AND rem.fecha_entrega_real BETWEEN $1::date AND $2::date
      GROUP BY c.id, c.nombre, c.apellido, c.razon_social
      ORDER BY total_ventas DESC
      LIMIT 5
    `, [desde, hasta]),

    // 12. Métodos de pago cobrado — por la vista y no por recibos.forma_pago, para
    //     que un recibo con pago combinado impute a cada medio lo que entró por él.
    db.query(`
      SELECT
        rpe.forma_pago,
        COUNT(*)::int AS cant,
        COALESCE(SUM(rpe.monto), 0)::numeric AS monto_total
      FROM recibo_pagos_efectivos rpe
      JOIN recibos r ON r.id = rpe.recibo_id
      WHERE r.estado = 'emitido' AND r.fecha BETWEEN $1::date AND $2::date
        AND NOT rpe.es_saldo_favor      -- crédito del cliente, no es caja (va aparte en kpis.saldo_favor_aplicado)
      GROUP BY rpe.forma_pago
      ORDER BY monto_total DESC
    `, [desde, hasta]),

    // 13. Objetivo ventas mensual
    db.query(`SELECT COALESCE(objetivo_ventas_mensual, 0)::numeric AS objetivo FROM empresa ORDER BY updated_at DESC LIMIT 1`),

    // 14. Resumen descuentos del período
    db.query(`
      SELECT
        COALESCE(SUM(monto_descuento), 0)::numeric AS total_descuentos,
        COALESCE(SUM(monto_lista),     0)::numeric AS total_lista,
        COUNT(*) FILTER (WHERE monto_descuento > 0)::int AS recibos_con_descuento
      FROM recibos
      WHERE estado = 'emitido' AND fecha BETWEEN $1::date AND $2::date
    `, [desde, hasta]),

    // 15. Top clientes por descuentos del período
    db.query(`
      SELECT
        c.id,
        c.tipo_persona,
        c.nombre,
        c.apellido,
        c.razon_social,
        COALESCE(SUM(r.monto_descuento), 0)::numeric AS total_descuento,
        COUNT(*)::int AS cant_recibos
      FROM recibos r
      JOIN clientes c ON c.id = r.cliente_id
      WHERE r.estado = 'emitido'
        AND r.fecha BETWEEN $1::date AND $2::date
        AND r.monto_descuento > 0
      GROUP BY c.id, c.tipo_persona, c.nombre, c.apellido, c.razon_social
      ORDER BY total_descuento DESC
      LIMIT 5
    `, [desde, hasta]),

    // 16. Remitos emitidos en el período (listado compacto, últimos primero)
    db.query(`
      SELECT r.id, r.numero, r.estado, r.fecha_emision, r.fecha_entrega_real,
        COALESCE(o.precio_total, 0)::numeric AS monto,
        o.es_venta_rapida,
        cl.tipo_persona, cl.nombre AS cliente_nombre, cl.apellido AS cliente_apellido, cl.razon_social AS cliente_razon_social
      FROM remitos r
      LEFT JOIN operaciones o ON o.id = r.operacion_id
      JOIN clientes cl ON cl.id = r.cliente_id
      WHERE r.fecha_emision BETWEEN $1::date AND $2::date AND r.estado != 'cancelado'
      ORDER BY r.fecha_emision DESC, r.created_at DESC
      LIMIT 10
    `, [desde, hasta]),

    // 17. Recibos emitidos en el período (listado compacto, últimos primero)
    db.query(`
      SELECT rec.id, rec.numero, rec.monto_total, rec.forma_pago, rec.fecha,
        cl.tipo_persona, cl.nombre AS cliente_nombre, cl.apellido AS cliente_apellido, cl.razon_social AS cliente_razon_social
      FROM recibos rec
      JOIN clientes cl ON cl.id = rec.cliente_id
      WHERE rec.fecha BETWEEN $1::date AND $2::date AND rec.estado = 'emitido'
      ORDER BY rec.fecha DESC, rec.created_at DESC
      LIMIT 10
    `, [desde, hasta]),

    // 18. Visitas técnicas del período.
    // Las visitas se cuentan por created_at, pero lo BONIFICADO por bonificada_at:
    // acreditar en agosto una visita de julio impacta en agosto, que es cuando se decidió.
    db.query(`
      SELECT
        COUNT(*) FILTER (WHERE vt.created_at::date BETWEEN $1::date AND $2::date)::int AS generadas,
        COUNT(*) FILTER (WHERE vt.cobro_estado = 'cobrada'
                           AND vt.created_at::date BETWEEN $1::date AND $2::date)::int AS cobradas,
        COUNT(*) FILTER (WHERE vt.cobro_estado = 'sin_cargo'
                           AND vt.created_at::date BETWEEN $1::date AND $2::date)::int AS sin_cargo,
        COALESCE(SUM(vt.costo_cobrado) FILTER (WHERE vt.cobro_estado = 'cobrada'
                           AND vt.created_at::date BETWEEN $1::date AND $2::date), 0)::numeric AS monto_cobrado,
        COALESCE(SUM(vt.costo_cobrado) FILTER (WHERE vt.cobro_estado = 'sin_cargo'
                           AND vt.created_at::date BETWEEN $1::date AND $2::date), 0)::numeric AS monto_sin_cargo,
        COUNT(*) FILTER (WHERE vt.bonificada_at::date BETWEEN $1::date AND $2::date)::int AS bonificadas,
        COALESCE(SUM(vt.costo_cobrado) FILTER (
                         WHERE vt.bonificada_at::date BETWEEN $1::date AND $2::date), 0)::numeric AS monto_bonificado,
        COALESCE(SUM(vt.costo_externo) FILTER (
                         WHERE vt.created_at::date BETWEEN $1::date AND $2::date), 0)::numeric AS costo_externo
      FROM visitas_tecnicas vt
    `, [desde, hasta]),
  ]);

  const pct = (cur: number, prev: number) =>
    prev > 0 ? Math.round((cur - prev) / prev * 100) : (cur > 0 ? 100 : 0);

  const stats    = statsResult.rows[0]    as any;
  const statsPrev = statsPrevResult.rows[0] as any;

  const ventas_periodo   = Number(stats?.ventas_periodo   ?? 0);
  const ventas_prev      = Number(statsPrev?.ventas_periodo ?? 0);
  const cobrado_periodo  = Number(stats?.cobrado_periodo  ?? 0);
  const cobrado_prev     = Number(statsPrev?.cobrado_periodo ?? 0);

  // Chart: alinear por índice (día 0, 1, 2...)
  const evolucion = evolucionResult.rows.map((row: any, i: number) => ({
    fecha:    String(row.fecha).slice(0, 10),
    actual:   Number(row.ventas),
    anterior: Number(evolucionPrevResult.rows[i]?.ventas ?? 0),
  }));

  // Comercial
  const com = comercialResult.rows[0] as any;
  const total_gen = Number(com?.total_generados ?? 0);
  const aprobados = Number(com?.aprobados ?? 0);
  const tasa_cierre = total_gen > 0 ? Math.round(aprobados / total_gen * 100) : 0;

  // Operaciones
  const ops = opsEstadosResult.rows[0] as any;
  const remitos_total      = Number(ops?.remitos_total ?? 0);
  const remitos_entregados = Number(ops?.remitos_entregados ?? 0);
  const cumplimiento_pct   = remitos_total > 0 ? Math.round(remitos_entregados / remitos_total * 100) : 100;

  const fin     = finanzasResult.rows[0] as any;
  const compras = comprasResult.rows[0]  as any;

  const objetivo_ventas    = Number(objetivoResult.rows[0]?.objetivo ?? 0);
  const cumplimiento_obj   = objetivo_ventas > 0 ? Math.round(ventas_periodo / objetivo_ventas * 100) : 0;

  const nombreCliente = (r: any) => r.tipo_persona === 'juridica'
    ? (r.cliente_razon_social || '—')
    : [r.cliente_apellido, r.cliente_nombre].filter(Boolean).join(' ') || '—';

  // Alertas dinámicas
  const alertas: Array<{ tipo: string; mensaje: string; accion: string; ruta: string }> = [];

  if (Number(stats?.entregas_atrasadas ?? 0) > 0) {
    const n = stats.entregas_atrasadas;
    alertas.push({ tipo: 'entregas', mensaje: `${n} ${n === 1 ? 'entrega atrasada' : 'entregas atrasadas'} — fecha estimada vencida`, accion: 'Ver remitos', ruta: '/remitos' });
  }
  if (Number(fin?.vencido ?? 0) > 0) {
    alertas.push({ tipo: 'deuda', mensaje: `$${Number(fin.vencido).toLocaleString('es-AR')} en compromisos de pago vencidos`, accion: 'Ver cobranzas', ruta: '/estado-cuenta' });
  }
  if (Number(stats?.stock_critico ?? 0) > 0) {
    const n = stats.stock_critico;
    alertas.push({ tipo: 'stock', mensaje: `${n} ${n === 1 ? 'producto' : 'productos'} bajo el stock mínimo`, accion: 'Ver stock', ruta: '/stock' });
  }
  if (cobrado_prev > 0 && pct(cobrado_periodo, cobrado_prev) < -10) {
    alertas.push({ tipo: 'cobro', mensaje: `La cobranza bajó un ${Math.abs(pct(cobrado_periodo, cobrado_prev))}% vs el período anterior`, accion: 'Ver recibos', ruta: '/recibos' });
  }

  return c.json({
    periodo: { desde, hasta },
    kpis: {
      ventas_periodo,
      ventas_vs_anterior:   pct(ventas_periodo, ventas_prev),
      cobrado_periodo,
      cobrado_vs_anterior:  pct(cobrado_periodo, cobrado_prev),
      // Pagado con saldo a favor del cliente (devoluciones): baja deuda pero no es caja, por eso va aparte
      saldo_favor_aplicado: Number(stats?.saldo_favor_aplicado ?? 0),
      // Ventas netas = lo vendido (entregado) menos lo devuelto; pérdidas = lo que volvió y no reingresó, al costo
      devoluciones_periodo:  Number(stats?.devoluciones_periodo ?? 0),
      ventas_netas:          ventas_periodo - Number(stats?.devoluciones_periodo ?? 0),
      perdidas_costo_periodo: Number(stats?.perdidas_costo_periodo ?? 0),
      perdidas_unidades_periodo: Number(stats?.perdidas_unidades_periodo ?? 0),
      // Dinero devuelto a clientes y lo que queda en caja después de devolverlo
      reintegros_periodo:   Number(stats?.reintegros_periodo ?? 0),
      reintegros_por_metodo: (stats?.reintegros_por_metodo ?? []) as { forma_pago: string; monto: number }[],
      caja_neta:            cobrado_periodo - Number(stats?.reintegros_periodo ?? 0),
      pendiente_cobro:      Number(stats?.pendiente_cobro  ?? 0),
      stock_critico:        Number(stats?.stock_critico     ?? 0),
      entregas_atrasadas:   Number(stats?.entregas_atrasadas ?? 0),
      tasa_cierre,
      ventas_rapidas_cant:  Number(stats?.ventas_rapidas_cant  ?? 0),
      ventas_rapidas_monto: Number(stats?.ventas_rapidas_monto ?? 0),
    },
    evolucion,
    comercial: {
      total_generados: total_gen,
      aprobados,
      rechazados:  Number(com?.rechazados ?? 0),
      cancelados:  Number(com?.cancelados ?? 0),
      en_proceso:  Number(com?.en_proceso ?? 0),
      tasa_cierre,
    },
    finanzas: {
      cobrado:             cobrado_periodo,
      pendiente:           Number(stats?.pendiente_cobro ?? 0),
      vencido:             Number(fin?.vencido ?? 0),
      dias_promedio_cobro: Number(fin?.dias_promedio_cobro ?? 0),
    },
    top_tipos: topTiposResult.rows.map((r: any) => ({
      tipo:        r.tipo,
      monto_total: Number(r.monto_total),
      cant_total:  r.cant_total,
    })),
    stock_counts: {
      critico:            Number(stats?.stock_critico ?? 0),
      sin_movimiento_30d: Number(stockCountsResult.rows[0]?.sin_movimiento_30d ?? 0),
      sin_stock:          Number(stockCountsResult.rows[0]?.sin_stock ?? 0),
    },
    operaciones: {
      en_produccion:        Number(ops?.en_produccion ?? 0),
      listo:                Number(ops?.listo ?? 0),
      atrasadas:            Number(ops?.atrasadas ?? 0),
      remitos_total,
      remitos_entregados,
      cumplimiento_pct,
      dias_promedio_entrega: Number(ops?.dias_promedio_entrega ?? 0),
    },
    compras: {
      compras_periodo:    Number(compras?.compras_periodo ?? 0),
      deuda_proveedores:  Number(compras?.deuda_proveedores ?? 0),
    },
    visitas_tecnicas: (() => {
      const v = visitasTecnicasResult.rows[0] as any;
      const monto_cobrado    = Number(v?.monto_cobrado    ?? 0);
      const monto_bonificado = Number(v?.monto_bonificado ?? 0);
      const costo_externo    = Number(v?.costo_externo    ?? 0);
      return {
        generadas:        Number(v?.generadas   ?? 0),
        cobradas:         Number(v?.cobradas    ?? 0),
        sin_cargo:        Number(v?.sin_cargo   ?? 0),
        bonificadas:      Number(v?.bonificadas ?? 0),
        monto_cobrado,
        monto_sin_cargo:  Number(v?.monto_sin_cargo ?? 0),
        monto_bonificado,
        costo_externo,
        // Lo que efectivamente quedó del servicio de visitas
        retenido: monto_cobrado - monto_bonificado - costo_externo,
      };
    })(),
    top_clientes: topClientesResult.rows.map((r: any) => ({
      id:           r.id,
      nombre:       r.nombre,
      apellido:     r.apellido,
      razon_social: r.razon_social,
      total_ventas: Number(r.total_ventas),
      cant_ops:     r.cant_ops,
    })),
    metodos_pago: metodospagoResult.rows.map((r: any) => ({
      forma_pago:  r.forma_pago,
      cant:        r.cant,
      monto_total: Number(r.monto_total),
    })),
    objetivo: {
      objetivo_ventas,
      ventas_actuales:  ventas_periodo,
      cumplimiento_pct: cumplimiento_obj,
    },
    alertas,
    descuentos: {
      total_descuentos:    Number(descuentosResult.rows[0]?.total_descuentos    ?? 0),
      total_lista:         Number(descuentosResult.rows[0]?.total_lista          ?? 0),
      recibos_con_descuento: Number(descuentosResult.rows[0]?.recibos_con_descuento ?? 0),
      top_clientes: topClientesDescuentoResult.rows.map((r: any) => ({
        id:              r.id,
        nombre:          r.tipo_persona === 'juridica'
                           ? (r.razon_social || '—')
                           : [r.apellido, r.nombre].filter(Boolean).join(', ') || '—',
        total_descuento: Number(r.total_descuento),
        cant_recibos:    r.cant_recibos,
      })),
    },
    remitos_recientes: remitosRecientesResult.rows.map((r: any) => ({
      id: r.id, numero: r.numero, estado: r.estado,
      fecha_emision: String(r.fecha_emision).slice(0, 10),
      fecha_entrega_real: r.fecha_entrega_real ? String(r.fecha_entrega_real).slice(0, 10) : null,
      monto: Number(r.monto), es_venta_rapida: r.es_venta_rapida ?? false,
      cliente_nombre: nombreCliente(r),
    })),
    recibos_recientes: recibosRecientesResult.rows.map((r: any) => ({
      id: r.id, numero: r.numero, monto_total: Number(r.monto_total),
      forma_pago: r.forma_pago, fecha: String(r.fecha).slice(0, 10),
      cliente_nombre: nombreCliente(r),
    })),
  });
});

/** GET /informes/balance?anio=YYYY — definiciones en lib/informes.ts (balanceDeAnio). */
const AnioSchema = z.coerce.number().int().min(2020).max(2100);
informes.get('/balance', async (c) => {
  const hoy = hoyAR();
  const raw = c.req.query('anio');
  const parsed = AnioSchema.safeParse(raw ?? hoy.slice(0, 4));
  if (!parsed.success) return c.json({ error: 'anio inválido (2020..2100)' }, 422);
  return c.json(await obtenerBalance(parsed.data, hoy));
});

export default informes;
