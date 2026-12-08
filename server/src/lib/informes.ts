import { db } from '../db.js';

/**
 * ÚNICA definición de "vendido": una operación que el cliente aprobó y no se cayó.
 * `rechazado` y `cancelado` NO son ventas; `consulta`, `presupuesto` y `enviado` todavía no.
 * Cualquier informe/dashboard que cuente ventas usa esta lista (no copiar el NOT IN).
 */
export const ESTADOS_VENDIDOS = ['aprobado', 'en_produccion', 'listo', 'instalado', 'entregado'] as const;

/** Fragmento SQL listo para `estado IN ${SQL_ESTADOS_VENDIDOS}` (valores fijos, sin entrada de usuario). */
export const SQL_ESTADOS_VENDIDOS = `(${ESTADOS_VENDIDOS.map(e => `'${e}'`).join(',')})`;

const V = SQL_ESTADOS_VENDIDOS;
const TZ = `'America/Argentina/Buenos_Aires'`;
/** Timestamp (timestamptz) pasado a hora local de Argentina. */
const ar = (col: string) => `(${col} AT TIME ZONE ${TZ})`;
/** Filtro "el año $1" sobre una columna timestamptz (hora AR). */
const enAnioTs = (col: string) => `${ar(col)} >= make_date($1,1,1) AND ${ar(col)} < make_date($1+1,1,1)`;
/** Filtro "el año $1" sobre una columna date. */
const enAnioDate = (col: string) => `${col} >= make_date($1,1,1) AND ${col} < make_date($1+1,1,1)`;

const num = (v: unknown): number => Number(v ?? 0);

export interface BalanceMes {
  mes: number;
  presupuestos: number;
  vendidos: number;
  vendidos_monto: number;
  venta_rapida_cant: number;
  venta_rapida_monto: number;
  entregas: number;
  entregas_monto: number;
  cobrado: number;
  nuevos: number;
  importados: number;
  devoluciones: number;
  reintegros: number;
}

export interface BalanceAnio {
  anio: number;
  tiene_datos: boolean;
  meses: BalanceMes[];
  presupuestos: {
    emitidos: number; emitidos_monto: number;
    vendidos: number; vendidos_monto: number;
    rechazados: number; rechazados_monto: number;
    anulados: number; anulados_monto: number;
    pendientes: number; pendientes_monto: number;
    pendientes_vencidos: number;
    en_curso: number; en_curso_monto: number;
    entregados: number; entregados_monto: number;
    conversion_cant_pct: number;
    conversion_monto_pct: number;
    ticket_promedio: number;
  };
  venta_rapida: { cant: number; monto: number };
  /** Vendido (presupuestos vendidos + venta rápida) y ventas netas de devoluciones. */
  ventas_total: number;
  ventas_netas: number;
  entregas: { remitos: number; operaciones_monto: number };
  cobrado: {
    total: number;
    por_medio: { forma_pago: string; monto: number }[];
  };
  /** Foto de HOY de las ventas de este año que todavía tienen saldo > 1. */
  pendiente_cobro: { cant: number; monto: number };
  devoluciones: { cant: number; monto: number };
  reintegros: { cant: number; monto: number };
  clientes: {
    nuevos: number;
    importados: number;
    dias_importacion: { fecha: string; cant: number }[];
    compraron: number;
    nuevos_que_compraron: number;
  };
  top_clientes: { id: string; nombre: string; apellido: string | null; razon_social: string | null; monto: number; cant_ops: number }[];
  top_familias: { familia: string; unidades: number; monto: number }[];
  top_productos: { producto_id: string; nombre: string; unidades: number; monto: number }[];
  vendedores: { usuario_id: string; nombre: string; presupuestos: number; vendidos: number; vendidos_monto: number }[];
  visitas: { total: number; convertidas: number; cobradas: number; bonificadas: number; sin_cargo: number; monto_cobrado: number };
  compras: { oc_cant: number; oc_total: number; facturas_cant: number; facturas_total: number; deuda_actual: number };
  postventa: {
    seguimientos: number; respondidos: number;
    prom_productos: number | null; prom_entrega: number | null; prom_atencion: number | null;
  };
}

export interface Balance {
  anio: number;
  hoy: string;
  /** Fecha (AR) de la primera operación de la base: avisa desde cuándo hay datos. */
  primer_dato: string | null;
  actual: BalanceAnio;
  anterior: BalanceAnio;
  /** Foto de HOY: saldo de TODAS las ventas con saldo > 1, sin importar el año. */
  pendiente_cobro_total: { cant: number; monto: number };
}

/** Umbral de altas en un mismo día a partir del cual se considera importación masiva. */
export const UMBRAL_IMPORTACION = 500;

/**
 * Balance de un año calendario (hora Argentina). DEFINICIONES:
 *
 * - Presupuestos: operaciones NO venta rápida (ni `consulta`) por `created_at`.
 *   emitidos = todas; vendidos = estado en ESTADOS_VENDIDOS; rechazados = `rechazado`;
 *   anulados = `cancelado`; pendientes = `presupuesto`/`enviado` (y de ésos, vencidos =
 *   `fecha_validez` < hoy); en curso = vendido sin entregar (aprobado/en_produccion/listo);
 *   entregados = entregado/instalado. Conversión = vendidos / emitidos (cantidad y monto).
 *   Ticket promedio = monto vendido / cantidad vendida. Montos = `precio_total`.
 * - Venta rápida: `es_venta_rapida` con estado vendido, por `created_at`.
 * - Ventas total = monto vendido + venta rápida; ventas netas = total − devoluciones emitidas.
 * - Entregas: remitos `entregado` por `fecha_entrega_real`; el monto es el de la OPERACIÓN
 *   (una sola vez aunque tenga varios remitos), en el año de su primera entrega.
 * - Cobrado: `recibo_pagos_efectivos` de recibos `emitido` por `recibos.fecha`, sin
 *   saldo a favor (no es caja nueva). Total, por mes y por medio de pago.
 * - Pendiente de cobro: SUM(`operacion_cobranza.saldo`) de las ventas del año con saldo > 1,
 *   medido HOY (foto actual).
 * - Devoluciones: `emitida` por `fecha`. Reintegros: `emitido` (no anulados) por `fecha`.
 * - Clientes nuevos: `clientes.created_at`; los días con más de UMBRAL_IMPORTACION altas se
 *   consideran importación masiva y van aparte (`importados`), no en `nuevos`.
 *   Compraron = clientes distintos con operación vendida en el año.
 * - Top clientes / familias / productos: sobre operaciones vendidas (incl. venta rápida) del año.
 * - Vendedores: `vendedor_id` o, si falta, `created_by`; vacío si menos de la mitad lo tiene.
 * - Visitas: `visitas_tecnicas.created_at`. Compras: OC no canceladas y facturas por fecha;
 *   deuda actual = foto de hoy. Post venta: seguimientos por `created_at`.
 */
export async function balanceDeAnio(anio: number, hoy: string): Promise<BalanceAnio> {
  const q = (sql: string, params: unknown[] = [anio]) => db.query(sql, params).then(r => r.rows as any[]);

  const [
    presMes, vrMes, entregasMes, entregasMonto, cobradoRows, pendiente,
    devMes, reintMes, cliMes, cliDiasImp, cliCompra, topCli, topFam, topProd, vend, vis,
    ocs, facts, deuda, pv,
  ] = await Promise.all([
    q(`SELECT EXTRACT(MONTH FROM ${ar('created_at')})::int AS mes,
        COUNT(*)::int AS emitidos, COALESCE(SUM(precio_total),0)::numeric AS emitidos_monto,
        COUNT(*) FILTER (WHERE estado IN ${V})::int AS vendidos,
        COALESCE(SUM(precio_total) FILTER (WHERE estado IN ${V}),0)::numeric AS vendidos_monto,
        COUNT(*) FILTER (WHERE estado = 'rechazado')::int AS rechazados,
        COALESCE(SUM(precio_total) FILTER (WHERE estado = 'rechazado'),0)::numeric AS rechazados_monto,
        COUNT(*) FILTER (WHERE estado = 'cancelado')::int AS anulados,
        COALESCE(SUM(precio_total) FILTER (WHERE estado = 'cancelado'),0)::numeric AS anulados_monto,
        COUNT(*) FILTER (WHERE estado IN ('presupuesto','enviado'))::int AS pendientes,
        COALESCE(SUM(precio_total) FILTER (WHERE estado IN ('presupuesto','enviado')),0)::numeric AS pendientes_monto,
        COUNT(*) FILTER (WHERE estado IN ('presupuesto','enviado') AND fecha_validez < $2::date)::int AS pendientes_vencidos,
        COUNT(*) FILTER (WHERE estado IN ('aprobado','en_produccion','listo'))::int AS en_curso,
        COALESCE(SUM(precio_total) FILTER (WHERE estado IN ('aprobado','en_produccion','listo')),0)::numeric AS en_curso_monto,
        COUNT(*) FILTER (WHERE estado IN ('entregado','instalado'))::int AS entregados,
        COALESCE(SUM(precio_total) FILTER (WHERE estado IN ('entregado','instalado')),0)::numeric AS entregados_monto
       FROM operaciones
       WHERE es_venta_rapida = false AND estado <> 'consulta' AND ${enAnioTs('created_at')}
       GROUP BY 1`, [anio, hoy]),
    q(`SELECT EXTRACT(MONTH FROM ${ar('created_at')})::int AS mes, COUNT(*)::int AS cant,
        COALESCE(SUM(precio_total),0)::numeric AS monto
       FROM operaciones WHERE es_venta_rapida = true AND estado IN ${V} AND ${enAnioTs('created_at')} GROUP BY 1`),
    q(`SELECT EXTRACT(MONTH FROM fecha_entrega_real)::int AS mes, COUNT(*)::int AS cant
       FROM remitos WHERE estado = 'entregado' AND ${enAnioDate('fecha_entrega_real')} GROUP BY 1`),
    q(`WITH e AS (
         SELECT o.id, o.precio_total, MIN(rem.fecha_entrega_real) AS f
         FROM remitos rem JOIN operaciones o ON o.id = rem.operacion_id
         WHERE rem.estado = 'entregado' AND rem.fecha_entrega_real IS NOT NULL
         GROUP BY o.id, o.precio_total)
       SELECT EXTRACT(MONTH FROM f)::int AS mes, COALESCE(SUM(precio_total),0)::numeric AS monto
       FROM e WHERE ${enAnioDate('f')} GROUP BY 1`),
    q(`SELECT EXTRACT(MONTH FROM r.fecha)::int AS mes, rpe.forma_pago, COALESCE(SUM(rpe.monto),0)::numeric AS monto
       FROM recibo_pagos_efectivos rpe JOIN recibos r ON r.id = rpe.recibo_id
       WHERE r.estado = 'emitido' AND NOT rpe.es_saldo_favor AND ${enAnioDate('r.fecha')}
       GROUP BY 1, 2`),
    q(`SELECT COUNT(*)::int AS cant, COALESCE(SUM(c.saldo),0)::numeric AS monto
       FROM operacion_cobranza c JOIN operaciones o ON o.id = c.operacion_id
       WHERE o.estado IN ${V} AND c.saldo > 1 AND ${enAnioTs('o.created_at')}`),
    q(`SELECT EXTRACT(MONTH FROM fecha)::int AS mes, COUNT(*)::int AS cant, COALESCE(SUM(valor_total),0)::numeric AS monto
       FROM devoluciones WHERE estado = 'emitida' AND ${enAnioDate('fecha')} GROUP BY 1`),
    q(`SELECT EXTRACT(MONTH FROM fecha)::int AS mes, COUNT(*)::int AS cant, COALESCE(SUM(monto),0)::numeric AS monto
       FROM reintegros WHERE estado = 'emitido' AND ${enAnioDate('fecha')} GROUP BY 1`),
    q(`SELECT EXTRACT(MONTH FROM ${ar('created_at')})::int AS mes, COUNT(*)::int AS cant
       FROM clientes WHERE ${enAnioTs('created_at')} GROUP BY 1`),
    q(`SELECT ${ar('created_at')}::date AS fecha, COUNT(*)::int AS cant
       FROM clientes WHERE ${enAnioTs('created_at')}
       GROUP BY 1 HAVING COUNT(*) > ${UMBRAL_IMPORTACION} ORDER BY 1`),
    q(`WITH compraron AS (
         SELECT DISTINCT cliente_id FROM operaciones WHERE estado IN ${V} AND ${enAnioTs('created_at')}),
       imp AS (
         SELECT ${ar('created_at')}::date AS d FROM clientes WHERE ${enAnioTs('created_at')}
         GROUP BY 1 HAVING COUNT(*) > ${UMBRAL_IMPORTACION})
       SELECT (SELECT COUNT(*) FROM compraron)::int AS compraron,
        (SELECT COUNT(*) FROM compraron k JOIN clientes c ON c.id = k.cliente_id
          WHERE ${enAnioTs('c.created_at')} AND ${ar('c.created_at')}::date NOT IN (SELECT d FROM imp))::int AS nuevos_que_compraron`),
    q(`SELECT c.id, c.nombre, c.apellido, c.razon_social, SUM(o.precio_total)::numeric AS monto, COUNT(*)::int AS cant_ops
       FROM operaciones o JOIN clientes c ON c.id = o.cliente_id
       WHERE o.estado IN ${V} AND ${enAnioTs('o.created_at')}
       GROUP BY c.id ORDER BY monto DESC, c.id LIMIT 10`),
    q(`SELECT COALESCE(ta.nombre, CASE oi.tipo_item WHEN 'servicio' THEN 'Servicios' WHEN 'a_relevar' THEN 'A relevar'
                                   WHEN 'a_medida' THEN 'A medida' WHEN 'estandar' THEN 'Estándar' ELSE 'Sin clasificar' END) AS familia,
        COALESCE(SUM(oi.cantidad),0)::int AS unidades,
        COALESCE(SUM(oi.precio_unitario * oi.cantidad
          + CASE WHEN oi.incluye_instalacion THEN COALESCE(oi.precio_instalacion,0) * oi.cantidad ELSE 0 END),0)::numeric AS monto
       FROM operacion_items oi JOIN operaciones o ON o.id = oi.operacion_id
       LEFT JOIN tipos_abertura ta ON ta.id = oi.tipo_abertura_id
       WHERE o.estado IN ${V} AND ${enAnioTs('o.created_at')}
       GROUP BY 1 ORDER BY monto DESC, familia LIMIT 10`),
    q(`SELECT cp.id AS producto_id, cp.nombre, COALESCE(SUM(oi.cantidad),0)::int AS unidades,
        COALESCE(SUM(oi.precio_unitario * oi.cantidad
          + CASE WHEN oi.incluye_instalacion THEN COALESCE(oi.precio_instalacion,0) * oi.cantidad ELSE 0 END),0)::numeric AS monto
       FROM operacion_items oi JOIN operaciones o ON o.id = oi.operacion_id
       JOIN catalogo_productos cp ON cp.id = oi.producto_id
       WHERE o.estado IN ${V} AND ${enAnioTs('o.created_at')}
       GROUP BY cp.id, cp.nombre ORDER BY monto DESC, cp.id LIMIT 10`),
    q(`SELECT COALESCE(o.vendedor_id, o.created_by) AS usuario_id, u.nombre,
        COUNT(*)::int AS presupuestos,
        COUNT(*) FILTER (WHERE o.estado IN ${V})::int AS vendidos,
        COALESCE(SUM(o.precio_total) FILTER (WHERE o.estado IN ${V}),0)::numeric AS vendidos_monto,
        COUNT(*) OVER ()::int AS _filas
       FROM operaciones o LEFT JOIN usuarios u ON u.id = COALESCE(o.vendedor_id, o.created_by)
       WHERE o.es_venta_rapida = false AND o.estado <> 'consulta' AND ${enAnioTs('o.created_at')}
       GROUP BY 1, 2 ORDER BY vendidos_monto DESC, presupuestos DESC`),
    q(`SELECT COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE estado = 'convertida')::int AS convertidas,
        COUNT(*) FILTER (WHERE cobro_estado = 'cobrada')::int AS cobradas,
        COUNT(*) FILTER (WHERE bonificada_at IS NOT NULL)::int AS bonificadas,
        COUNT(*) FILTER (WHERE cobro_estado = 'sin_cargo')::int AS sin_cargo,
        COALESCE(SUM(costo_cobrado) FILTER (WHERE cobro_estado = 'cobrada'),0)::numeric AS monto_cobrado
       FROM visitas_tecnicas WHERE ${enAnioTs('created_at')}`),
    q(`SELECT COUNT(*)::int AS cant, COALESCE(SUM(COALESCE(NULLIF(total,0), monto_total)),0)::numeric AS total
       FROM pedidos WHERE estado <> 'cancelado' AND ${enAnioTs('created_at')}`),
    q(`SELECT COUNT(*)::int AS cant, COALESCE(SUM(total),0)::numeric AS total
       FROM compras_facturas WHERE ${enAnioDate('fecha')}`),
    q(`SELECT COALESCE(SUM(GREATEST(s.saldo, 0)),0)::numeric AS deuda
       FROM proveedor_saldos s JOIN proveedores p ON p.id = s.proveedor_id WHERE p.activo = true`, []),
    q(`SELECT COUNT(*)::int AS seguimientos, COUNT(*) FILTER (WHERE respondido_at IS NOT NULL)::int AS respondidos,
        ROUND(AVG(puntaje_productos)::numeric, 1) AS prom_productos,
        ROUND(AVG(puntaje_entrega)::numeric, 1) AS prom_entrega,
        ROUND(AVG(puntaje_atencion)::numeric, 1) AS prom_atencion
       FROM postventa_seguimientos WHERE ${enAnioTs('created_at')}`),
  ]);

  const porMes = (rows: any[], campo: string) => {
    const m = new Map<number, number>();
    for (const r of rows) m.set(num(r.mes), (m.get(num(r.mes)) ?? 0) + num(r[campo]));
    return m;
  };
  const get = (m: Map<number, number>, mes: number) => m.get(mes) ?? 0;

  const presM = new Map<number, any>(presMes.map(r => [num(r.mes), r]));
  const vrCant = porMes(vrMes, 'cant'), vrMonto = porMes(vrMes, 'monto');
  const entCant = porMes(entregasMes, 'cant'), entMonto = porMes(entregasMonto, 'monto');
  const cobM = porMes(cobradoRows, 'monto');
  const devCant = porMes(devMes, 'cant'), devMonto = porMes(devMes, 'monto');
  const reiCant = porMes(reintMes, 'cant'), reiMonto = porMes(reintMes, 'monto');
  const cliTot = porMes(cliMes, 'cant');

  // Importación masiva: días con más de UMBRAL altas, por mes.
  const impPorMes = new Map<number, number>();
  const dias_importacion = cliDiasImp.map(r => {
    const fecha = r.fecha instanceof Date ? r.fecha.toISOString().slice(0, 10) : String(r.fecha).slice(0, 10);
    const mes = Number(fecha.slice(5, 7));
    impPorMes.set(mes, (impPorMes.get(mes) ?? 0) + num(r.cant));
    return { fecha, cant: num(r.cant) };
  });

  const meses: BalanceMes[] = Array.from({ length: 12 }, (_, i) => {
    const mes = i + 1;
    const p = presM.get(mes);
    const imp = impPorMes.get(mes) ?? 0;
    return {
      mes,
      presupuestos: num(p?.emitidos),
      vendidos: num(p?.vendidos),
      vendidos_monto: num(p?.vendidos_monto),
      venta_rapida_cant: get(vrCant, mes),
      venta_rapida_monto: get(vrMonto, mes),
      entregas: get(entCant, mes),
      entregas_monto: get(entMonto, mes),
      cobrado: get(cobM, mes),
      nuevos: get(cliTot, mes) - imp,
      importados: imp,
      devoluciones: get(devMonto, mes),
      reintegros: get(reiMonto, mes),
    };
  });

  const sum = (campo: string) => presMes.reduce((s, r) => s + num(r[campo]), 0);
  const emitidos = sum('emitidos'), emitidos_monto = sum('emitidos_monto');
  const vendidos = sum('vendidos'), vendidos_monto = sum('vendidos_monto');
  const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : 0);

  const vr = { cant: meses.reduce((s, m) => s + m.venta_rapida_cant, 0), monto: meses.reduce((s, m) => s + m.venta_rapida_monto, 0) };
  const devolucionesTot = { cant: [...devCant.values()].reduce((a, b) => a + b, 0), monto: [...devMonto.values()].reduce((a, b) => a + b, 0) };
  const reintegrosTot = { cant: [...reiCant.values()].reduce((a, b) => a + b, 0), monto: [...reiMonto.values()].reduce((a, b) => a + b, 0) };
  const cobradoTotal = meses.reduce((s, m) => s + m.cobrado, 0);

  const medios = new Map<string, number>();
  for (const r of cobradoRows) medios.set(r.forma_pago, (medios.get(r.forma_pago) ?? 0) + num(r.monto));
  const por_medio = [...medios.entries()].map(([forma_pago, monto]) => ({ forma_pago, monto }))
    .sort((a, b) => b.monto - a.monto);

  const ventas_total = vendidos_monto + vr.monto;
  const nuevosTot = meses.reduce((s, m) => s + m.nuevos, 0);
  const importadosTot = meses.reduce((s, m) => s + m.importados, 0);

  // Vendedores: si menos de la mitad de los presupuestos tiene usuario, no es confiable.
  const conUsuario = vend.filter(r => r.usuario_id).reduce((s, r) => s + num(r.presupuestos), 0);
  const vendedores = emitidos > 0 && conUsuario / emitidos >= 0.5
    ? vend.filter(r => r.usuario_id).map(r => ({
        usuario_id: r.usuario_id as string, nombre: (r.nombre as string) ?? 'Sin nombre',
        presupuestos: num(r.presupuestos), vendidos: num(r.vendidos), vendidos_monto: num(r.vendidos_monto),
      }))
    : [];

  const v = vis[0] ?? {};
  const pvr = pv[0] ?? {};
  const prom = (x: unknown) => (x == null ? null : Number(x));

  return {
    anio,
    tiene_datos: emitidos > 0 || vr.cant > 0 || cobradoTotal > 0,
    meses,
    presupuestos: {
      emitidos, emitidos_monto, vendidos, vendidos_monto,
      rechazados: sum('rechazados'), rechazados_monto: sum('rechazados_monto'),
      anulados: sum('anulados'), anulados_monto: sum('anulados_monto'),
      pendientes: sum('pendientes'), pendientes_monto: sum('pendientes_monto'),
      pendientes_vencidos: sum('pendientes_vencidos'),
      en_curso: sum('en_curso'), en_curso_monto: sum('en_curso_monto'),
      entregados: sum('entregados'), entregados_monto: sum('entregados_monto'),
      conversion_cant_pct: pct(vendidos, emitidos),
      conversion_monto_pct: pct(vendidos_monto, emitidos_monto),
      ticket_promedio: vendidos > 0 ? Math.round(vendidos_monto / vendidos) : 0,
    },
    venta_rapida: vr,
    ventas_total,
    ventas_netas: ventas_total - devolucionesTot.monto,
    entregas: { remitos: meses.reduce((s, m) => s + m.entregas, 0), operaciones_monto: meses.reduce((s, m) => s + m.entregas_monto, 0) },
    cobrado: { total: cobradoTotal, por_medio },
    pendiente_cobro: { cant: num(pendiente[0]?.cant), monto: num(pendiente[0]?.monto) },
    devoluciones: devolucionesTot,
    reintegros: reintegrosTot,
    clientes: {
      nuevos: nuevosTot,
      importados: importadosTot,
      dias_importacion,
      compraron: num(cliCompra[0]?.compraron),
      nuevos_que_compraron: num(cliCompra[0]?.nuevos_que_compraron),
    },
    top_clientes: topCli.map(r => ({
      id: r.id, nombre: r.nombre, apellido: r.apellido, razon_social: r.razon_social,
      monto: num(r.monto), cant_ops: num(r.cant_ops),
    })),
    top_familias: topFam.map(r => ({ familia: r.familia, unidades: num(r.unidades), monto: num(r.monto) })),
    top_productos: topProd.map(r => ({ producto_id: r.producto_id, nombre: r.nombre, unidades: num(r.unidades), monto: num(r.monto) })),
    vendedores,
    visitas: {
      total: num(v.total), convertidas: num(v.convertidas), cobradas: num(v.cobradas),
      bonificadas: num(v.bonificadas), sin_cargo: num(v.sin_cargo), monto_cobrado: num(v.monto_cobrado),
    },
    compras: {
      oc_cant: num(ocs[0]?.cant), oc_total: num(ocs[0]?.total),
      facturas_cant: num(facts[0]?.cant), facturas_total: num(facts[0]?.total),
      deuda_actual: num(deuda[0]?.deuda),
    },
    postventa: {
      seguimientos: num(pvr.seguimientos), respondidos: num(pvr.respondidos),
      prom_productos: prom(pvr.prom_productos), prom_entrega: prom(pvr.prom_entrega), prom_atencion: prom(pvr.prom_atencion),
    },
  };
}

/** Balance del año pedido + el anterior (para comparar) + foto de hoy. */
export async function obtenerBalance(anio: number, hoy: string): Promise<Balance> {
  const [actual, anterior, primero, pend] = await Promise.all([
    balanceDeAnio(anio, hoy),
    balanceDeAnio(anio - 1, hoy),
    db.query(`SELECT MIN(${ar('created_at')})::date AS d FROM operaciones`),
    db.query(`SELECT COUNT(*)::int AS cant, COALESCE(SUM(c.saldo),0)::numeric AS monto
              FROM operacion_cobranza c JOIN operaciones o ON o.id = c.operacion_id
              WHERE o.estado IN ${V} AND c.saldo > 1`),
  ]);
  const d = primero.rows[0]?.d;
  return {
    anio, hoy,
    primer_dato: d ? (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10)) : null,
    actual, anterior,
    pendiente_cobro_total: { cant: num(pend.rows[0]?.cant), monto: num(pend.rows[0]?.monto) },
  };
}
