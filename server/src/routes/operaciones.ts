import { normalizarNumeroAR, enviarWhatsapp } from '../lib/whatsapp.js';
import { obtenerParaRecuperar, armarMensajeRecontacto } from '../lib/recuperar.js';
import { guardarBonificacion } from '../lib/bonificacion.js';
import { descartarSeguimientoDeOperacion } from '../lib/postventa.js';
import { Hono } from 'hono';
import { bloquearYValidarStock, insertarItemsOperacion, entregarDeMostrador, VentaError } from '../lib/ventaRapida.js';
import { liberarReservas } from '../lib/reservas.js';
import { mkdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { db } from '../db.js';
import { sincronizarTareaVisita, completarTarea } from '../lib/tareas.js';
import { sqlStockCubreTodo, sqlItemsTotal, sqlItemsEnPedidoInclReposicion } from '../lib/coverage.js';
import { validateBody } from '../lib/validate.js';
import { OperacionSchema, EstadoOperacionSchema, VentaRapidaSchema, CompletarRelevamientoSchema, AnularOperacionSchema } from '../lib/schemas.js';
import { sendProformaCompartida } from '../email.js';
import { registrarActividad } from '../lib/actividad.js';
import { siguienteNumero } from '../lib/numeracion.js';
import { facturadoDe } from '../lib/fiscal/origenes.js';

const operaciones = new Hono();

// Presupuesto con ítems identificados + una visita técnica vinculada para relevar lo
// que falta: no se comparte ni se aprueba hasta completarlo, porque el precio todavía
// puede cambiar. Devuelve el número de la visita pendiente, o null si no hay ninguna.
async function visitaPendiente(operacionId: string): Promise<string | null> {
  // Chequeo primario: ¿quedan renglones "a relevar" sin resolver? Esto cubre tanto
  // el caso con visita ya generada como el de un ítem agregado que todavía no tiene
  // ninguna visita vinculada (recién creado, antes de generarla).
  const { rows: [item] } = await db.query(
    `SELECT 1 FROM operacion_items WHERE operacion_id = $1 AND tipo_item = 'a_relevar' LIMIT 1`,
    [operacionId]
  );
  if (!item) return null;

  const { rows: [vt] } = await db.query(
    `SELECT numero FROM visitas_tecnicas WHERE operacion_id = $1 AND estado NOT IN ('convertida', 'cancelada')`,
    [operacionId]
  );
  return vt?.numero ?? 'sin generar';
}

// Revisión enviada: cada vez que se comparte la proforma (link / WhatsApp / email)
// se congela un snapshot con su propio token único. Se reutiliza la última revisión
// mientras el contenido no haya cambiado (detectado por hash, no por updated_at —
// aprobar/rechazar/responder pisan esa columna), para que compartir por varios
// canales no invalide el link recién mandado por otro. Un rechazo fuerza revisión
// nueva aunque el contenido coincida (reabrir = arranque limpio).
interface RevisionResult { token: string; revision: number; nueva: boolean }

async function obtenerOCrearRevision(
  id: string, userId: string | null | undefined, canal: string
): Promise<RevisionResult> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    // Lock de fila: evita que dos envíos simultáneos (WhatsApp + email desde el
    // mismo panel) generen dos revisiones con el mismo número.
    const { rows: [op] } = await client.query(
      `SELECT estado FROM operaciones WHERE id = $1 FOR UPDATE`, [id]
    );
    if (!op) throw new Error('Operación no encontrada');

    const { rows: [{ snapshot, hash }] } = await client.query(
      `SELECT proforma_snapshot($1) AS snapshot, proforma_hash(proforma_snapshot($1)) AS hash`, [id]
    );

    const { rows: [ultima] } = await client.query(
      `SELECT revision, token, contenido_hash FROM operacion_revisiones
       WHERE operacion_id = $1 ORDER BY revision DESC LIMIT 1`, [id]
    );

    // Sobre un presupuesto ya cerrado (aprobado/cancelado) no se crea revisión
    // nueva: se devuelve la última que ya existe (o se falla si nunca se envió).
    if (!['presupuesto', 'enviado', 'rechazado'].includes(op.estado)) {
      if (!ultima) throw new Error(`No se puede compartir un presupuesto en estado "${op.estado}"`);
      await client.query('COMMIT');
      return { token: ultima.token, revision: ultima.revision, nueva: false };
    }

    let resultado: RevisionResult;
    if (ultima && ultima.contenido_hash === hash && op.estado !== 'rechazado') {
      resultado = { token: ultima.token, revision: ultima.revision, nueva: false };
    } else {
      const nextRevision = (ultima?.revision ?? 0) + 1;
      const { rows: [creada] } = await client.query(
        `INSERT INTO operacion_revisiones (operacion_id, revision, snapshot, contenido_hash, enviada_por, canal)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING token, revision`,
        [id, nextRevision, snapshot, hash, userId ?? null, canal]
      );
      resultado = { token: creada.token, revision: creada.revision, nueva: true };
    }

    const estadoNuevo = op.estado === 'rechazado' ? 'enviado' : op.estado;
    // Reenviar la proforma cierra cualquier respuesta intermedia pendiente (ej. "pidió modificar")
    await client.query(
      `UPDATE operaciones SET token_acceso = $1, token_acceso_at = now(), estado = $2,
         respuesta_cliente = NULL, respuesta_cliente_at = NULL
       WHERE id = $3`,
      [resultado.token, estadoNuevo, id]
    );

    await client.query('COMMIT');
    return resultado;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// Mensaje de presupuesto/aprobación — misma plantilla (editable en Configuración)
// para WhatsApp y email, así el cliente recibe el mismo texto por los dos canales.
async function renderMensajePresupuesto(nombre: string, numero: string, url: string): Promise<string> {
  const { rows: [tpl] } = await db.query(
    `SELECT contenido FROM mensajes_plantilla WHERE clave = 'presupuesto_aprobacion'`
  );
  return tpl?.contenido
    ? tpl.contenido
        .replace(/\{\{nombre\}\}/g, nombre)
        .replace(/\{\{numero\}\}/g, numero)
        .replace(/\{\{url\}\}/g, url)
    : `Hola ${nombre}, te enviamos el presupuesto *${numero}* para tu revisión.\n\nPodés aprobarlo desde este enlace:\n${url}`;
}

// ── Venta rápida de mostrador ────────────────────────────────────────────
// Crea operación (ya aprobada) + recibo (emitido) + remito (emitido/entregado) + descuento
// de stock, todo en una sola transacción. Debe ir ANTES de GET /:id.
operaciones.post('/venta-rapida', async (c) => {
  const user = c.get('user');
  const b = await validateBody(c, VentaRapidaSchema);
  if (b instanceof Response) return b;

  const esEnvioDomicilio = b.forma_entrega === 'envio_domicilio';
  if (esEnvioDomicilio && !b.medio_envio) {
    return c.json({ error: 'Elegí el medio de envío' }, 400);
  }
  // Si se envía a domicilio no se puede cerrar "entregado" en el momento — eso
  // es solo para el retiro en mostrador.
  const retira = esEnvioDomicilio ? false : b.retira;
  const formaEnvioOp    = esEnvioDomicilio ? 'envio_destino' : 'retiro_local';
  const medioEnvioRemito = esEnvioDomicilio ? b.medio_envio! : 'retiro_local';

  const client = await db.connect();
  try {
    await client.query('BEGIN');

    // Stock suficiente con las filas bloqueadas (ver lib/ventaRapida.ts: por qué dos SELECT y el lock)
    await bloquearYValidarStock(client, b.items);

    // 1. Operación — venta directa, ya aprobada (sin negociación previa)
    const { rows: [op] } = await client.query(`
      INSERT INTO operaciones (tipo, estado, cliente_id, vendedor_id, created_by, forma_pago, forma_envio, notas, es_venta_rapida)
      VALUES ('estandar','aprobado',$1,$2,$3,$4,$5,'Venta rápida de mostrador',true)
      RETURNING *
    `, [b.cliente_id, user.id, user.id, b.forma_pago, formaEnvioOp]);

    // 2. Ítems de la operación
    await insertarItemsOperacion(client, op.id, b.items);

    // El trigger recalcular_totales_operacion ya completó operaciones.precio_total
    const { rows: [{ precio_total }] } = await client.query(
      `SELECT precio_total FROM operaciones WHERE id=$1`, [op.id]
    );
    const montoProductos = Number(precio_total);

    // 3. Bonificación — igual que NuevoRecibo.tsx: solo sobre el subtotal de productos
    const montoDescuento = b.descuento_pct > 0
      ? Math.round(montoProductos * (b.descuento_pct / 100) * 100) / 100
      : Number(b.monto_descuento ?? 0);
    const montoFinal = montoProductos - montoDescuento;

    // 4. Recibo (emitido por default de columna)
    const numeroRecibo = await siguienteNumero(client, 'recibos', 'REC');
    const { rows: [recibo] } = await client.query(`
      INSERT INTO recibos
        (numero, cliente_id, operacion_id, monto_total, forma_pago, concepto,
         descuento_pct, monto_lista, monto_descuento, created_by)
      VALUES ($1,$2,$3,$4,$5,'Venta rápida de mostrador',$6,$7,$8,$9)
      RETURNING *
    `, [numeroRecibo, b.cliente_id, op.id, montoFinal, b.forma_pago, b.descuento_pct, montoProductos, montoDescuento, user.id]);

    for (const [idx, item] of b.items.entries()) {
      await client.query(`
        INSERT INTO recibo_items (recibo_id, descripcion, producto_id, cantidad, monto, orden)
        VALUES ($1,$2,$3,$4,$5,$6)
      `, [recibo.id, item.descripcion, item.producto_id, item.cantidad, item.precio_unitario * item.cantidad, idx]);
    }

    // 4b. Recibo del costo de envío — aparte del de productos, porque ese importe
    // puede terminar en manos de un transportista externo y hay que poder
    // registrarlo/contabilizarlo por separado (no es parte de precio_total).
    let reciboEnvio: { id: string; numero: string } | null = null;
    if (esEnvioDomicilio && b.costo_envio > 0) {
      // Mismo client que el recibo de productos: ve ese INSERT sin confirmar y da el
      // número siguiente (con el pool daría el mismo número dos veces).
      const numeroReciboEnvio = await siguienteNumero(client, 'recibos', 'REC');

      const { rows: [reciboE] } = await client.query(`
        INSERT INTO recibos (numero, cliente_id, operacion_id, monto_total, forma_pago, concepto, created_by)
        VALUES ($1,$2,$3,$4,$5,'Costo de envío',$6)
        RETURNING *
      `, [numeroReciboEnvio, b.cliente_id, op.id, b.costo_envio, b.forma_pago, user.id]);
      await client.query(`
        INSERT INTO recibo_items (recibo_id, descripcion, cantidad, monto, orden)
        VALUES ($1,'Costo de envío',1,$2,0)
      `, [reciboE.id, b.costo_envio]);
      reciboEnvio = { id: reciboE.id, numero: reciboE.numero };
    }

    // 5-7. Remito (borrador → emitido descontando stock → entregado si retira ahora)
    const remito = await entregarDeMostrador(client, {
      operacion_id: op.id, cliente_id: b.cliente_id, items: b.items, nota: 'Venta rápida de mostrador',
      motivoStock: 'Venta rápida de mostrador', medioEnvio: medioEnvioRemito, direccionEntrega: b.direccion_entrega,
      costoEnvio: b.costo_envio, retiraAhora: retira, userId: user.id,
    });
    const estadoRemitoFinal = remito.estado;

    await client.query('COMMIT');
    registrarActividad(c, {
      entidad: 'presupuesto', entidad_id: op.id, entidad_numero: op.numero,
      accion: 'venta_rapida',
      detalle: `Venta rápida — recibo ${recibo.numero}, remito ${remito.numero}`,
    });
    registrarActividad(c, {
      entidad: 'recibo', entidad_id: recibo.id, entidad_numero: recibo.numero,
      accion: 'crear', detalle: `Venta rápida de ${op.numero}`,
    });
    registrarActividad(c, {
      entidad: 'remito', entidad_id: remito.id, entidad_numero: remito.numero,
      accion: 'crear', detalle: `Venta rápida de ${op.numero}`,
    });
    return c.json({
      operacion_id: op.id, numero_operacion: op.numero,
      recibo_id: recibo.id, numero_recibo: recibo.numero,
      remito_id: remito.id, numero_remito: remito.numero,
      estado_remito: estadoRemitoFinal,
      recibo_envio_id: reciboEnvio?.id ?? null,
      numero_recibo_envio: reciboEnvio?.numero ?? null,
    }, 201);
  } catch (err) {
    await client.query('ROLLBACK');
    if (err instanceof VentaError) return c.json({ error: err.message }, err.status);
    throw err;
  } finally {
    client.release();
  }
});

// ── Upload del cálculo del software externo (por abertura a medida) ────
// Debe ir ANTES de GET /:id — Hono matchea en orden de registro
operaciones.post('/upload-calculo', async (c) => {
  const body = await c.req.formData();
  const file = body.get('calculo') as File | null;
  if (!file || !file.size) return c.json({ error: 'No se recibió imagen' }, 400);

  const ext = (file.name.split('.').pop() ?? 'jpg').toLowerCase();
  const allowed = ['jpg', 'jpeg', 'png', 'webp'];
  if (!allowed.includes(ext)) return c.json({ error: 'Formato no permitido' }, 400);

  const filename = `${randomUUID()}.webp`;
  const dir = './uploads/calculos';
  await mkdir(dir, { recursive: true });

  const optimizado = await sharp(Buffer.from(await file.arrayBuffer()))
    .rotate()
    .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 85 })
    .toBuffer();

  await writeFile(`${dir}/${filename}`, optimizado);

  return c.json({ url: `/uploads/calculos/${filename}` });
});

// Predicado SQL: ¿se entregó TODO lo de la operación? Antes el tablero (y este
// mismo filtro `sin_remito`) miraban solo si existía algún remito activo, así
// que una entrega parcial mandaba la operación entera a "Entregadas"/"ya tiene
// remito" y lo pendiente desaparecía del circuito. Ahora se compara, ítem por
// ítem, lo entregado contra lo vendido.
//
// Los remitos viejos no tienen el vínculo remito_items.operacion_item_id (se
// agregó en 20260910000008 y el backfill no siempre puede resolverlo). Para esos
// se mantiene el criterio anterior — remito activo = entregado — y así no
// reaparecen operaciones históricas ya cerradas.
const ENTREGA_COMPLETA = `(
  EXISTS (SELECT 1 FROM remitos r WHERE r.operacion_id = o.id AND r.estado != 'cancelado')
  AND (
    EXISTS (
      SELECT 1 FROM remitos r
      JOIN remito_items ri ON ri.remito_id = r.id
      WHERE r.operacion_id = o.id AND r.estado != 'cancelado'
        AND ri.operacion_item_id IS NULL
    )
    OR NOT EXISTS (
      SELECT 1 FROM operacion_items oi
      WHERE oi.operacion_id = o.id
        AND COALESCE((
          SELECT SUM(ri.cantidad) FROM remito_items ri
          JOIN remitos r2 ON r2.id = ri.remito_id
          WHERE r2.operacion_id = o.id AND r2.estado != 'cancelado'
            AND ri.operacion_item_id = oi.id
        ), 0) < oi.cantidad
    )
  )
)`;

// Tope de filas de la lista de Presupuestos. Era 200 y, con 227 presupuestos en estado visible, dejaba afuera los
// aprobados más recientes (los ordena al final: baja prioridad + cliente con contacto reciente) — no aparecían en
// la lista ni en la búsqueda, que filtra en el navegador. El navegador pagina de a PER_PAGE, así que alcanza con subir
// el tope; si algún día pasa de acá, hay que paginar en el servidor y no volver a recortar sin avisar.
export const LIMITE_LISTA_PRESUPUESTOS = 2000;

operaciones.get('/', async (c) => {
  const estado     = c.req.query('estado');
  const estados    = c.req.query('estados');    // comma-separated
  const search     = c.req.query('search')     ?? '';
  const cliente_id = c.req.query('cliente_id') ?? '';
  const params: unknown[] = [];
  let where = 'WHERE 1=1';

  if (estados) {
    const list = estados.split(',').map(s => s.trim()).filter(Boolean);
    if (list.length) {
      params.push(list);
      where += ` AND o.estado = ANY($${params.length}::estado_operacion[])`;
    }
  } else if (estado && estado !== 'todos') {
    params.push(estado);
    where += ` AND o.estado = $${params.length}`;
  }

  if (search.trim()) {
    params.push(`%${search}%`);
    where += ` AND o.numero ILIKE $${params.length}`;
  }

  if (cliente_id) {
    params.push(cliente_id);
    where += ` AND o.cliente_id = $${params.length}`;
  }

  // Excluir operaciones ya entregadas del todo — no "que tengan cualquier
  // remito", porque una entrega parcial también tiene un remito activo y
  // necesita poder elegirse de nuevo para el remito que falta (ver
  // ENTREGA_COMPLETA arriba; antes de este fix, la primera entrega parcial
  // hacía desaparecer la operación de este selector para siempre).
  const sinRemito = c.req.query('sin_remito') === '1';
  if (sinRemito) {
    where += ` AND NOT ${ENTREGA_COMPLETA}`;
  }

  const { rows } = await db.query(`
    SELECT o.*,
      COALESCE((SELECT oc.cobrado FROM operacion_cobranza oc WHERE oc.operacion_id = o.id), 0)::numeric AS cobrado_total,
      COALESCE((SELECT oc.devuelto_a_saldo FROM operacion_cobranza oc WHERE oc.operacion_id = o.id), 0)::numeric AS devuelto_a_saldo,
      COALESCE((SELECT oc.saldo FROM operacion_cobranza oc WHERE oc.operacion_id = o.id), 0)::numeric AS saldo,
      json_build_object(
        'id', c.id, 'nombre', c.nombre,
        'apellido', c.apellido, 'telefono', c.telefono
      ) AS cliente
    FROM operaciones o
    JOIN clientes c ON c.id = o.cliente_id
    ${where}
    ORDER BY o.created_at DESC
    LIMIT 100
  `, params);

  return c.json(rows);
});

const STOCK_CUBRE_TODO = sqlStockCubreTodo('o.id');

operaciones.get('/tablero', async (c) => {
  const lunes = new Date();
  const dow = lunes.getDay() === 0 ? 6 : lunes.getDay() - 1;
  lunes.setDate(lunes.getDate() - dow);
  lunes.setHours(0, 0, 0, 0);

  const baseSelect = `
    SELECT o.id, o.numero, o.estado, o.tipo, o.precio_total::numeric,
      o.created_at, o.fecha_entrega_estimada, o.fecha_validez, o.updated_at,
      (CURRENT_DATE - o.updated_at::date) AS dias_en_estado,
      COALESCE((
        SELECT SUM(r2.monto_total) FROM recibos r2
        WHERE r2.operacion_id = o.id AND r2.estado = 'emitido'
      ), 0)::numeric AS cobrado_total,
      COALESCE((SELECT oc.saldo FROM operacion_cobranza oc WHERE oc.operacion_id = o.id), 0)::numeric AS saldo,
      json_build_object(
        'id', c.id, 'nombre', c.nombre, 'apellido', c.apellido,
        'razon_social', c.razon_social, 'tipo_persona', c.tipo_persona,
        'telefono', c.telefono
      ) AS cliente,
      (SELECT oi.descripcion FROM operacion_items oi
       WHERE oi.operacion_id = o.id ORDER BY oi.orden LIMIT 1) AS primer_item,
      (SELECT p.fecha_entrega_est FROM pedidos p
       WHERE p.operacion_id = o.id AND p.estado NOT IN ('cancelado', 'recibido')
       ORDER BY p.created_at DESC LIMIT 1) AS pedido_fecha_entrega_est,
      ${STOCK_CUBRE_TODO} AS stock_cubre_todo
    FROM operaciones o
    JOIN clientes c ON c.id = o.cliente_id
  `;

  const [
    statsRow, sinConfirmar, confirmadas, conPedido,
    listasEntregar, entregadas, canceladas, proximasRows,
  ] = await Promise.all([

    db.query(`
      SELECT
        COUNT(*) FILTER (WHERE estado NOT IN ('entregado','cancelado','rechazado'))::int AS total_activas,
        COALESCE(SUM(precio_total) FILTER (WHERE estado NOT IN ('entregado','cancelado','rechazado')), 0)::numeric AS valor_activas,
        COUNT(*) FILTER (WHERE estado IN ('presupuesto','enviado'))::int AS sin_confirmar,
        COUNT(*) FILTER (WHERE estado = 'entregado' AND updated_at >= $1)::int AS entregadas_semana,
        COALESCE(SUM(precio_total) FILTER (WHERE estado = 'entregado' AND updated_at >= $1), 0)::numeric AS valor_entregadas_semana
      FROM operaciones
    `, [lunes.toISOString()]),

    // 1. Sin confirmar: presupuestos enviados o en borrador
    db.query(`${baseSelect}
      WHERE o.estado IN ('presupuesto', 'enviado')
      ORDER BY o.created_at DESC LIMIT ${LIMITE_LISTA_PRESUPUESTOS}`),

    // 2. Confirmadas: aprobadas sin pedido activo al proveedor.
    //    Excluye las que ya están 100% cubiertas por stock (esas van a "lista p/ entregar").
    db.query(`${baseSelect}
      WHERE o.estado = 'aprobado'
        AND NOT EXISTS (
          SELECT 1 FROM pedidos p WHERE p.operacion_id = o.id AND p.estado != 'cancelado'
        )
        AND NOT ${STOCK_CUBRE_TODO}
      ORDER BY o.created_at DESC LIMIT ${LIMITE_LISTA_PRESUPUESTOS}`),

    // 3. Con pedido al proveedor: tiene al menos un pedido activo no recibido
    db.query(`${baseSelect}
      WHERE o.estado NOT IN ('cancelado', 'rechazado', 'presupuesto', 'enviado')
        AND EXISTS (
          SELECT 1 FROM pedidos p
          WHERE p.operacion_id = o.id AND p.estado NOT IN ('cancelado', 'recibido')
        )
      ORDER BY o.created_at DESC LIMIT ${LIMITE_LISTA_PRESUPUESTOS}`),

    // 4. Lista p/ entregar: sin remito activo, sin pedido pendiente, Y
    //    (todos los pedidos fueron recibidos) O (aprobada + todo cubierto por stock, sin necesidad de pedido)
    db.query(`${baseSelect}
      WHERE o.estado NOT IN ('cancelado', 'rechazado', 'entregado')
        AND NOT EXISTS (
          SELECT 1 FROM pedidos p WHERE p.operacion_id = o.id AND p.estado NOT IN ('cancelado', 'recibido')
        )
        AND NOT ${ENTREGA_COMPLETA}
        AND (
          EXISTS (SELECT 1 FROM pedidos p WHERE p.operacion_id = o.id AND p.estado = 'recibido')
          OR (o.estado = 'aprobado' AND ${STOCK_CUBRE_TODO})
        )
      ORDER BY o.created_at DESC LIMIT ${LIMITE_LISTA_PRESUPUESTOS}`),

    // 5. Entregadas: estado entregado O tiene remito activo
    db.query(`${baseSelect}
      WHERE o.estado NOT IN ('cancelado', 'rechazado')
        AND (
          o.estado = 'entregado'
          OR ${ENTREGA_COMPLETA}
        )
      ORDER BY o.updated_at DESC LIMIT ${LIMITE_LISTA_PRESUPUESTOS}`),

    // 6. Canceladas
    db.query(`${baseSelect}
      WHERE o.estado IN ('cancelado', 'rechazado')
      ORDER BY o.updated_at DESC LIMIT ${LIMITE_LISTA_PRESUPUESTOS}`),

    db.query(`
      SELECT o.id, o.numero, o.precio_total::numeric, o.estado, o.fecha_entrega_estimada,
        json_build_object('nombre', c.nombre, 'apellido', c.apellido,
          'razon_social', c.razon_social, 'tipo_persona', c.tipo_persona) AS cliente
      FROM operaciones o
      JOIN clientes c ON c.id = o.cliente_id
      WHERE o.estado NOT IN ('entregado','cancelado')
        AND o.fecha_entrega_estimada IS NOT NULL
        AND o.fecha_entrega_estimada >= CURRENT_DATE
        AND o.fecha_entrega_estimada <= CURRENT_DATE + INTERVAL '7 days'
      ORDER BY o.fecha_entrega_estimada ASC
      LIMIT 20
    `),
  ]);

  const s = statsRow.rows[0];
  const parseOps = (rows: any[]) => rows.map(o => ({
    ...o,
    precio_total:  parseFloat(o.precio_total),
    cobrado_total: parseFloat(o.cobrado_total),
  }));

  return c.json({
    stats: {
      total_activas:           s.total_activas,
      valor_activas:           parseFloat(s.valor_activas),
      sin_confirmar:           s.sin_confirmar,
      entregadas_semana:       s.entregadas_semana,
      valor_entregadas_semana: parseFloat(s.valor_entregadas_semana),
    },
    kanban: {
      sin_confirmar:   parseOps(sinConfirmar.rows),
      confirmadas:     parseOps(confirmadas.rows),
      con_pedido:      parseOps(conPedido.rows),
      listas_entregar: parseOps(listasEntregar.rows),
      entregadas:      parseOps(entregadas.rows),
      canceladas:      parseOps(canceladas.rows),
    },
    proximas: proximasRows.rows.map(r => ({ ...r, precio_total: parseFloat(r.precio_total) })),
  });
});

operaciones.get('/ventas-panel', async (c) => {
  const [statsRow, listRows, seguimientoRows] = await Promise.all([

    db.query(`
      SELECT
        COUNT(*) FILTER (WHERE o.estado IN ('presupuesto','enviado'))::int AS total_activos,
        COALESCE(SUM(o.precio_total) FILTER (WHERE o.estado IN ('presupuesto','enviado')), 0)::numeric AS importe_total,
        COUNT(*) FILTER (
          WHERE o.estado = 'enviado'
            AND COALESCE(CURRENT_DATE - c.ultima_interaccion::date, 999) > 3
        )::int AS sin_respuesta_count,
        COALESCE(SUM(o.precio_total) FILTER (
          WHERE o.estado = 'enviado'
            AND COALESCE(CURRENT_DATE - c.ultima_interaccion::date, 999) > 3
        ), 0)::numeric AS sin_respuesta_monto,
        COUNT(*) FILTER (
          WHERE o.estado IN ('presupuesto','enviado') AND o.fecha_validez IS NOT NULL AND o.fecha_validez < CURRENT_DATE
        )::int AS vencidos_count,
        COALESCE(SUM(o.precio_total) FILTER (
          WHERE o.estado IN ('presupuesto','enviado') AND o.fecha_validez IS NOT NULL AND o.fecha_validez < CURRENT_DATE
        ), 0)::numeric AS vencidos_monto,
        -- Vencidos O sin respuesta, cada presupuesto una sola vez (sumar los dos montos contaba dos veces los que son ambas cosas)
        COALESCE(SUM(o.precio_total) FILTER (
          WHERE o.estado IN ('presupuesto','enviado') AND (
            (o.fecha_validez IS NOT NULL AND o.fecha_validez < CURRENT_DATE)
            OR (o.estado = 'enviado' AND COALESCE(CURRENT_DATE - c.ultima_interaccion::date, 999) > 3)
          )
        ), 0)::numeric AS en_riesgo_monto,
        COALESCE(ROUND(
          100.0 * COUNT(*) FILTER (WHERE o.estado = 'aprobado' AND o.created_at >= now() - INTERVAL '30 days') /
          NULLIF(COUNT(*) FILTER (WHERE o.estado IN ('aprobado','cancelado','rechazado') AND o.created_at >= now() - INTERVAL '30 days'), 0)
        , 0), 0)::int AS tasa_cierre_pct
      FROM operaciones o
      JOIN clientes c ON c.id = o.cliente_id
    `),

    db.query(`
      SELECT
        o.id, o.numero, o.tipo, o.estado, o.precio_total::numeric,
        o.created_at, o.fecha_validez, o.aprobado_online_at, o.motivo_rechazo, o.anulacion_motivo, o.anulacion_detalle,
        (o.token_acceso IS NOT NULL) AS link_enviado,
        -- Si el cliente abrió el último link enviado (y cuándo): "ya lo vio".
        (SELECT r.primera_vista_at FROM operacion_revisiones r
          WHERE r.operacion_id = o.id ORDER BY r.revision DESC LIMIT 1) AS link_visto_at,
        (SELECT r.vistas FROM operacion_revisiones r
          WHERE r.operacion_id = o.id ORDER BY r.revision DESC LIMIT 1) AS link_vistas,
        o.enviado_wa_at,
        o.respuesta_cliente, o.respuesta_cliente_at,
        (o.enviado_wa_at IS NULL AND o.estado IN ('presupuesto','enviado')) AS pendiente_envio,
        (CURRENT_DATE - o.fecha_validez)                                       AS dias_vencido,
        (o.fecha_validez - CURRENT_DATE)                                       AS dias_hasta_vencimiento,
        COALESCE(CURRENT_DATE - c.ultima_interaccion::date, 999)               AS dias_sin_respuesta,
        (SELECT i.tipo FROM interacciones i WHERE i.cliente_id = c.id ORDER BY i.created_at DESC LIMIT 1) AS ultimo_contacto_canal,
        json_build_object(
          'id', c.id, 'nombre', c.nombre, 'apellido', c.apellido,
          'razon_social', c.razon_social, 'tipo_persona', c.tipo_persona,
          'telefono', c.telefono, 'email', c.email
        ) AS cliente,
        CASE
          WHEN o.estado IN ('aprobado','cancelado','rechazado') THEN 'baja'
          WHEN o.fecha_validez IS NOT NULL AND o.fecha_validez < CURRENT_DATE THEN 'alta'
          WHEN o.fecha_validez IS NOT NULL AND o.fecha_validez <= CURRENT_DATE + 3 THEN 'alta'
          WHEN COALESCE(CURRENT_DATE - c.ultima_interaccion::date, 999) > 7 THEN 'alta'
          WHEN o.fecha_validez IS NOT NULL AND o.fecha_validez <= CURRENT_DATE + 7 THEN 'media'
          WHEN COALESCE(CURRENT_DATE - c.ultima_interaccion::date, 999) > 3 THEN 'media'
          ELSE 'baja'
        END AS prioridad,
        cob.cobrado_total,
        cob.descuentos_total,
        cob.devuelto_a_saldo,
        -- Única definición del saldo: vista operacion_cobranza (también para no vendidos)
        COALESCE((SELECT oc.saldo FROM operacion_cobranza oc WHERE oc.operacion_id = o.id), o.precio_total)::numeric AS saldo,
        cob.credito_visita,
        vtp.numero AS visita_pendiente_numero,
        EXISTS (
          SELECT 1 FROM operacion_items oi WHERE oi.operacion_id = o.id AND oi.tipo_item = 'a_relevar'
        ) AS tiene_items_a_relevar,
        CASE
          WHEN o.estado NOT IN ('aprobado','en_produccion','listo','instalado','entregado') THEN NULL
          WHEN cob.cobrado_total < 0.01 THEN 'sin_cobrar'
          WHEN cob.cobrado_total + cob.descuentos_total + cob.devuelto_a_saldo >= o.precio_total - 0.01 THEN 'cobrado'
          ELSE 'seña'
        END AS estado_cobro,
        COALESCE(ped.tiene_pedido, false) AS tiene_pedido,
        ped.pedido_estado,
        ${sqlItemsTotal('o.id')} AS items_total,
        ${sqlItemsEnPedidoInclReposicion('o.id')} AS items_en_pedido,
        (SELECT COUNT(*)::int FROM operacion_versiones ov WHERE ov.operacion_id = o.id) AS version_count
      FROM operaciones o
      JOIN clientes c ON c.id = o.cliente_id
      LEFT JOIN LATERAL (
        SELECT
          COALESCE(SUM(r.monto_total),    0)::numeric AS cobrado_total,
          (COALESCE(SUM(r.monto_descuento),0) + operacion_bonif_pendiente(o.id))::numeric AS descuentos_total,
          -- Lo que las devoluciones aplicaron a la deuda (vista operacion_cobranza)
          COALESCE((SELECT oc.devuelto_a_saldo FROM operacion_cobranza oc WHERE oc.operacion_id = o.id), 0)::numeric AS devuelto_a_saldo,
          -- Parte del cobrado que viene de acreditar una visita técnica (no es seña del cliente)
          COALESCE(SUM(r.monto_total) FILTER (
            WHERE EXISTS (SELECT 1 FROM visitas_tecnicas vt WHERE vt.recibo_id = r.id)
          ), 0)::numeric AS credito_visita
        FROM recibos r WHERE r.operacion_id = o.id AND r.estado = 'emitido'
      ) cob ON true
      LEFT JOIN LATERAL (
        SELECT
          (COUNT(*) > 0) AS tiene_pedido,
          (SELECT p2.estado FROM pedidos p2 WHERE p2.operacion_id = o.id AND p2.estado != 'cancelado' ORDER BY p2.created_at DESC LIMIT 1) AS pedido_estado
        FROM pedidos p WHERE p.operacion_id = o.id AND p.estado != 'cancelado'
      ) ped ON true
      LEFT JOIN LATERAL (
        SELECT numero FROM visitas_tecnicas vt
        WHERE vt.operacion_id = o.id AND vt.estado NOT IN ('convertida', 'cancelada')
        LIMIT 1
      ) vtp ON true
      WHERE o.estado IN ('presupuesto','enviado','aprobado','cancelado','rechazado')
      ORDER BY
        CASE WHEN o.estado IN ('presupuesto','enviado') THEN 0 ELSE 1 END,
        CASE
          WHEN o.fecha_validez IS NOT NULL AND o.fecha_validez < CURRENT_DATE THEN 0
          WHEN COALESCE(CURRENT_DATE - c.ultima_interaccion::date, 999) > 7 THEN 1
          ELSE 2
        END,
        o.precio_total DESC
      LIMIT ${LIMITE_LISTA_PRESUPUESTOS}
    `),

    db.query(`
      SELECT
        o.id, o.numero, o.precio_total::numeric, o.estado, o.fecha_validez,
        COALESCE(CURRENT_DATE - c.ultima_interaccion::date, 999)::int AS dias_sin_respuesta,
        (SELECT i.tipo FROM interacciones i WHERE i.cliente_id = c.id ORDER BY i.created_at DESC LIMIT 1) AS ultimo_contacto_canal,
        json_build_object(
          'id', c.id, 'nombre', c.nombre, 'apellido', c.apellido,
          'razon_social', c.razon_social, 'tipo_persona', c.tipo_persona,
          'telefono', c.telefono
        ) AS cliente
      FROM operaciones o
      JOIN clientes c ON c.id = o.cliente_id
      WHERE o.estado IN ('presupuesto','enviado')
        AND COALESCE(CURRENT_DATE - c.ultima_interaccion::date, 999) > 2
      ORDER BY
        CASE WHEN o.fecha_validez IS NOT NULL AND o.fecha_validez < CURRENT_DATE THEN 0 ELSE 1 END,
        COALESCE(CURRENT_DATE - c.ultima_interaccion::date, 999) DESC,
        o.precio_total DESC
      LIMIT 5
    `),
  ]);

  const s = statsRow.rows[0];
  const lista = listRows.rows;
  const sinRespuestaMonto = parseFloat(s.sin_respuesta_monto);
  const vencidosMonto     = parseFloat(s.vencidos_monto);

  const activos  = lista.filter(r => ['presupuesto','enviado'].includes(r.estado));
  const probAlta = activos.filter(r => r.prioridad === 'baja').length;
  const probMedia = activos.filter(r => r.prioridad === 'media').length;
  const probBaja  = activos.filter(r => r.prioridad === 'alta').length;

  return c.json({
    stats: {
      total_activos:       s.total_activos,
      importe_total:       parseFloat(s.importe_total),
      sin_respuesta_count: s.sin_respuesta_count,
      sin_respuesta_monto: sinRespuestaMonto,
      vencidos_count:      s.vencidos_count,
      vencidos_monto:      vencidosMonto,
      tasa_cierre_pct:     s.tasa_cierre_pct,
      en_riesgo_total:     parseFloat(s.en_riesgo_monto),
    },
    presupuestos: lista.map(r => ({ ...r, precio_total: parseFloat(r.precio_total) })),
    seguimiento_sugerido: seguimientoRows.rows.map(r => ({ ...r, precio_total: parseFloat(r.precio_total) })),
    prob_cierre: { alta: probAlta, media: probMedia, baja: probBaja },
  });
});

// GET /para-recuperar — presupuestos que no se cerraron y ameritan recontacto (?resumen=1 → solo el resumen)
operaciones.get('/para-recuperar', async (c) => {
  return c.json(await obtenerParaRecuperar(c.req.query('resumen') === '1'));
});

// GET /:id/recontactar/mensaje — texto propuesto para recontactar (el usuario lo puede editar antes de mandar)
operaciones.get('/:id/recontactar/mensaje', async (c) => {
  const m = await armarMensajeRecontacto(c.req.param('id'));
  if (!m) return c.json({ error: 'No encontrado' }, 404);
  return c.json({ mensaje: m.mensaje, con_link: m.con_link, telefono: m.telefono });
});

// POST /:id/recontactar — manda el recontacto por WhatsApp y lo registra en el CRM contra la operación
operaciones.post('/:id/recontactar', async (c) => {
  const user = c.get('user');
  const { id } = c.req.param();
  const m = await armarMensajeRecontacto(id);
  if (!m) return c.json({ error: 'No encontrado' }, 404);
  if (await estaAnulado(id)) return c.json({ error: 'Este presupuesto está anulado' }, 409);
  if (!m.telefono) return c.json({ error: 'El cliente no tiene teléfono registrado' }, 422);

  const body = await c.req.json().catch(() => ({})) as { mensaje?: unknown };
  const editado = typeof body.mensaje === 'string' ? body.mensaje.trim() : '';
  if (typeof body.mensaje === 'string' && !editado) return c.json({ error: 'El mensaje no puede estar vacío' }, 400);
  const texto = (editado || m.mensaje).slice(0, 4000);

  const r = await enviarWhatsapp(m.telefono, texto);
  if (!r.ok) return c.json({ error: r.error }, r.status as 422 | 500 | 502);

  await db.query(
    `INSERT INTO interacciones (cliente_id, operacion_id, tipo, descripcion, created_by)
     VALUES ($1, $2, 'whatsapp', $3, $4)`,
    [m.cliente_id, id, `Recontacto de presupuesto ${m.numero}`, user?.id ?? null]
  );
  await db.query(`UPDATE clientes SET ultima_interaccion = now() WHERE id = $1`, [m.cliente_id]);
  registrarActividad(c, {
    entidad: 'presupuesto', entidad_id: id, entidad_numero: (m.numero as string).replace(/^PRO-/, 'OP-'),
    accion: 'enviar', detalle: 'Recontacto por WhatsApp (Para recuperar)', meta: { canal: 'whatsapp', recontacto: true },
  });
  return c.json({ enviado: true, numero: r.numero });
});

// POST /:id/generar-link — crea o regenera token de aprobación pública
operaciones.post('/:id/generar-link', async (c) => {
  const user = c.get('user');
  const { id } = c.req.param();
  const { rows: [op] } = await db.query(
    `SELECT id, numero, cliente_id, estado, token_acceso FROM operaciones WHERE id = $1`, [id]
  );
  if (!op) return c.json({ error: 'No encontrado' }, 404);

  if (await estaAnulado(id)) return c.json({ error: 'Este presupuesto está anulado' }, 409);

  const vtPendiente = await visitaPendiente(id);
  if (vtPendiente) {
    return c.json({ error: `Falta relevar la Visita de Relevamiento de Datos ${vtPendiente} antes de compartir este presupuesto` }, 409);
  }

  let rev: RevisionResult;
  try {
    rev = await obtenerOCrearRevision(id, user?.id, 'link');
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : 'No se pudo generar el link' }, 409);
  }
  const { token, revision, nueva } = rev;

  // Interacción CRM automática
  const proformaNumero = (op.numero as string).replace(/^OP-/, 'PRO-');
  db.query(
    `INSERT INTO interacciones (cliente_id, operacion_id, tipo, descripcion, created_by)
     VALUES ($1, $2, 'proforma_enviada', $3, $4)`,
    [op.cliente_id, id, `Proforma ${proformaNumero} enviada por link de aprobación (Rev. ${revision})`, user?.id ?? null]
  ).catch(err => console.error('[crm] Error al registrar interacción:', err));
  registrarActividad(c, {
    entidad: 'presupuesto', entidad_id: id, entidad_numero: op.numero,
    accion: 'enviar', detalle: `Link de aprobación generado — Rev. ${revision}${nueva ? '' : ' (mismo link, sin cambios)'}`,
    meta: { revision, canal: 'link', nueva },
  });

  if (!process.env.APP_URL) {
    console.error('[config] APP_URL no configurada — el link público puede no funcionar');
  }
  const appUrl = (process.env.APP_URL ?? 'http://localhost:3000').replace(/\/$/, '');
  return c.json({ token, url: `${appUrl}/p/${token}`, revision, nueva });
});

// POST /:id/enviar-whatsapp — genera token y envía mensaje via Evolution API
operaciones.post('/:id/enviar-whatsapp', async (c) => {
  const user = c.get('user');
  const { id } = c.req.param();

  const { rows: [op] } = await db.query(
    `SELECT o.id, o.numero, o.cliente_id, o.estado, o.fecha_validez, o.token_acceso,
       cl.nombre, cl.apellido, cl.razon_social, cl.tipo_persona, cl.telefono
     FROM operaciones o
     JOIN clientes cl ON cl.id = o.cliente_id
     WHERE o.id = $1`,
    [id]
  );
  if (!op) return c.json({ error: 'No encontrado' }, 404);

  if (await estaAnulado(id)) return c.json({ error: 'Este presupuesto está anulado' }, 409);

  const vtPendienteWa = await visitaPendiente(id);
  if (vtPendienteWa) {
    return c.json({ error: `Falta relevar la Visita de Relevamiento de Datos ${vtPendienteWa} antes de compartir este presupuesto` }, 409);
  }

  const telefono: string | null = op.telefono;
  if (!telefono) return c.json({ error: 'El cliente no tiene teléfono registrado' }, 422);

  // Evolution API: argentino → 549…, del exterior (+código de país) → tal cual
  const numero = normalizarNumeroAR(telefono);

  let rev: RevisionResult;
  try {
    rev = await obtenerOCrearRevision(id, user?.id, 'whatsapp');
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : 'No se pudo generar el link' }, 409);
  }
  const { token, revision, nueva } = rev;

  const appUrl = (process.env.APP_URL ?? 'http://localhost:3000').replace(/\/$/, '');
  const url = `${appUrl}/p/${token}`;

  const nombre = op.tipo_persona === 'juridica'
    ? (op.razon_social ?? 'estimado/a')
    : `${op.nombre ?? ''} ${op.apellido ?? ''}`.trim() || 'estimado/a';

  const proformaNumero = (op.numero as string).replace(/^OP-/, 'PRO-');
  const mensaje = await renderMensajePresupuesto(nombre, proformaNumero, url);

  // Enviar via Evolution API
  const evoUrl = process.env.EVOLUTION_API_URL;
  const evoKey = process.env.EVOLUTION_API_KEY;
  const evoInst = process.env.EVOLUTION_INSTANCE;

  if (!evoUrl || !evoKey || !evoInst) {
    return c.json({ error: 'Evolution API no configurada (faltan env vars)' }, 500);
  }

  const resp = await fetch(`${evoUrl}/message/sendText/${evoInst}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'apikey': evoKey },
    body: JSON.stringify({ number: numero, text: mensaje }),
  });

  if (!resp.ok) {
    const errBody = await resp.text().catch(() => '');
    console.error('[whatsapp] Evolution API error:', resp.status, errBody);

    try {
      const errJson = JSON.parse(errBody);
      const msgs: Array<{ exists?: boolean; number?: string }> = errJson?.response?.message ?? [];
      const noExiste = msgs.find(m => m.exists === false);
      if (noExiste) {
        return c.json({
          error: `El número ${noExiste.number ?? numero} no está registrado en WhatsApp. Verificá el número en la ficha del cliente.`
        }, 422);
      }
    } catch { /* no JSON */ }

    return c.json({ error: `Error al enviar WhatsApp (${resp.status})` }, 502);
  }

  // Interacción CRM
  db.query(
    `INSERT INTO interacciones (cliente_id, operacion_id, tipo, descripcion, created_by)
     VALUES ($1, $2, 'proforma_enviada', $3, $4)`,
    [op.cliente_id, id, `Proforma ${proformaNumero} enviada por WhatsApp (${numero}) — Rev. ${revision}`, user?.id ?? null]
  ).catch(err => console.error('[crm] Error al registrar interacción:', err));
  registrarActividad(c, {
    entidad: 'presupuesto', entidad_id: id, entidad_numero: op.numero,
    accion: 'enviar', detalle: `Enviada por WhatsApp — Rev. ${revision}${nueva ? '' : ' (mismo link, sin cambios)'}`,
    meta: { revision, canal: 'whatsapp', nueva },
  });

  await db.query(`UPDATE operaciones SET enviado_wa_at = now() WHERE id = $1`, [id]);

  return c.json({ enviado: true, numero, url, revision, nueva });
});

// POST /:id/enviar-email — genera token y envía la proforma por email (Resend)
operaciones.post('/:id/enviar-email', async (c) => {
  const user = c.get('user');
  const { id } = c.req.param();

  if (!process.env.SMTP_USER || !process.env.SMTP_PASS) {
    return c.json({ error: 'Envío de email no configurado en el servidor (falta SMTP_USER/SMTP_PASS)' }, 500);
  }

  const { rows: [op] } = await db.query(
    `SELECT o.id, o.numero, o.cliente_id, o.estado, (o.precio_total - o.bonificacion_monto) AS precio_total, o.token_acceso,
       cl.nombre, cl.apellido, cl.razon_social, cl.tipo_persona, cl.email
     FROM operaciones o
     JOIN clientes cl ON cl.id = o.cliente_id
     WHERE o.id = $1`,
    [id]
  );
  if (!op) return c.json({ error: 'No encontrado' }, 404);

  if (await estaAnulado(id)) return c.json({ error: 'Este presupuesto está anulado' }, 409);

  const vtPendienteEmail = await visitaPendiente(id);
  if (vtPendienteEmail) {
    return c.json({ error: `Falta relevar la Visita de Relevamiento de Datos ${vtPendienteEmail} antes de compartir este presupuesto` }, 409);
  }

  const emailCliente: string | null = op.email;
  if (!emailCliente) return c.json({ error: 'El cliente no tiene email registrado' }, 422);

  let rev: RevisionResult;
  try {
    rev = await obtenerOCrearRevision(id, user?.id, 'email');
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : 'No se pudo generar el link' }, 409);
  }
  const { token, revision, nueva } = rev;

  const appUrl = (process.env.APP_URL ?? 'http://localhost:3000').replace(/\/$/, '');
  const url = `${appUrl}/p/${token}`;

  const nombre = op.tipo_persona === 'juridica'
    ? (op.razon_social ?? 'estimado/a')
    : `${op.nombre ?? ''} ${op.apellido ?? ''}`.trim() || 'estimado/a';

  const proformaNumero = (op.numero as string).replace(/^OP-/, 'PRO-');
  const mensaje = await renderMensajePresupuesto(nombre, proformaNumero, url);

  const { rows: [empresa] } = await db.query(`SELECT nombre, telefono FROM empresa ORDER BY updated_at DESC LIMIT 1`);

  try {
    await sendProformaCompartida({
      to: emailCliente,
      clienteNombre: nombre,
      mensaje,
      proformaNumero,
      total: Number(op.precio_total),
      url,
      empresaNombre: empresa?.nombre ?? 'Aberturas',
      empresaTelefono: empresa?.telefono ?? null,
    });
  } catch (err) {
    console.error('[email] Error al enviar proforma:', err);
    return c.json({ error: 'No se pudo enviar el email' }, 502);
  }

  db.query(
    `INSERT INTO interacciones (cliente_id, operacion_id, tipo, descripcion, created_by)
     VALUES ($1, $2, 'proforma_enviada', $3, $4)`,
    [op.cliente_id, id, `Proforma ${proformaNumero} enviada por email (${emailCliente}) — Rev. ${revision}`, user?.id ?? null]
  ).catch(err => console.error('[crm] Error al registrar interacción:', err));
  registrarActividad(c, {
    entidad: 'presupuesto', entidad_id: id, entidad_numero: op.numero,
    accion: 'enviar', detalle: `Enviada por email — Rev. ${revision}${nueva ? '' : ' (mismo link, sin cambios)'}`,
    meta: { revision, canal: 'email', nueva },
  });

  return c.json({ enviado: true, email: emailCliente, url, revision, nueva });
});

// POST /:id/avisar-cliente — avisa al cliente que su operación está lista para entrega
operaciones.post('/:id/avisar-cliente', async (c) => {
  const user = c.get('user');
  const { id } = c.req.param();

  const { rows: [op] } = await db.query(
    `SELECT o.id, o.numero, o.cliente_id, o.estado,
       cl.nombre, cl.apellido, cl.razon_social, cl.tipo_persona, cl.telefono
     FROM operaciones o
     JOIN clientes cl ON cl.id = o.cliente_id
     WHERE o.id = $1`,
    [id]
  );
  if (!op) return c.json({ error: 'No encontrado' }, 404);

  const telefono: string | null = op.telefono;
  if (!telefono) return c.json({ error: 'El cliente no tiene teléfono registrado' }, 422);

  // Evolution API: argentino → 549…, del exterior (+código de país) → tal cual
  const numero = normalizarNumeroAR(telefono);

  const nombre = op.tipo_persona === 'juridica'
    ? (op.razon_social ?? 'estimado/a')
    : `${op.nombre ?? ''} ${op.apellido ?? ''}`.trim() || 'estimado/a';

  const { rows: [tpl] } = await db.query(
    `SELECT contenido FROM mensajes_plantilla WHERE clave = 'operacion_lista_entrega'`
  );
  const mensaje = tpl?.contenido
    ? tpl.contenido
        .replace(/\{\{nombre\}\}/g, nombre)
        .replace(/\{\{numero_op\}\}/g, op.numero)
    : `Hola ${nombre}! Tu pedido *${op.numero}* ya está listo para la entrega.\n\nNos comunicamos para coordinar. ¡Gracias! 🏠`;

  const evoUrl  = process.env.EVOLUTION_API_URL;
  const evoKey  = process.env.EVOLUTION_API_KEY;
  const evoInst = process.env.EVOLUTION_INSTANCE;
  if (!evoUrl || !evoKey || !evoInst)
    return c.json({ error: 'Evolution API no configurada (faltan env vars)' }, 500);

  const resp = await fetch(`${evoUrl}/message/sendText/${evoInst}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'apikey': evoKey },
    body: JSON.stringify({ number: numero, text: mensaje }),
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    console.error('[whatsapp-aviso-entrega] Evolution API error:', resp.status, errText);
    try {
      const errJson = JSON.parse(errText);
      const msgs: Array<{ exists?: boolean; number?: string }> = errJson?.response?.message ?? [];
      const noExiste = msgs.find(m => m.exists === false);
      if (noExiste)
        return c.json({ error: `El número ${noExiste.number ?? numero} no está en WhatsApp. Verificá la ficha del cliente.` }, 422);
    } catch { /* no JSON */ }
    return c.json({ error: `Error al enviar WhatsApp (${resp.status})` }, 502);
  }

  db.query(
    `INSERT INTO interacciones (cliente_id, tipo, descripcion, created_by)
     VALUES ($1, 'whatsapp', $2, $3)`,
    [op.cliente_id, `Aviso de operación lista para entrega (${op.numero}) enviado por WhatsApp`, user?.id ?? null]
  ).catch(err => console.error('[crm] interaccion aviso-entrega:', err));

  return c.json({ enviado: true, numero });
});

// PATCH /:id/resolver-respuesta — cierra manualmente una respuesta intermedia del cliente
// (ej. ya lo llamaron, ya se respondió la consulta) sin necesidad de reenviar la proforma
operaciones.patch('/:id/resolver-respuesta', async (c) => {
  const user = c.get('user');
  const { id } = c.req.param();

  const { rows: [op] } = await db.query(
    `SELECT id, cliente_id, numero, respuesta_cliente FROM operaciones WHERE id = $1`, [id]
  );
  if (!op) return c.json({ error: 'No encontrado' }, 404);
  if (!op.respuesta_cliente) return c.json({ error: 'Esta operación no tiene una respuesta pendiente' }, 400);

  await db.query(
    `UPDATE operaciones SET respuesta_cliente = NULL, respuesta_cliente_at = NULL WHERE id = $1`,
    [id]
  );

  const proformaNumero = (op.numero as string).replace(/^OP-/, 'PRO-');
  db.query(
    `INSERT INTO interacciones (cliente_id, operacion_id, tipo, descripcion, created_by)
     VALUES ($1, $2, 'seguimiento_resuelto', $3, $4)`,
    [op.cliente_id, op.id, `Seguimiento resuelto manualmente — Proforma ${proformaNumero}`, user?.id ?? null]
  ).catch(err => console.error('[crm] Error al registrar interacción:', err));

  return c.json({ ok: true });
});

// PATCH /:id/extender-validez — suma N días a fecha_validez para darle más tiempo
// al cliente sin reabrir el formulario completo de edición. Si ya estaba vencido,
// extiende desde HOY (no desde la fecha vencida) — sino "+7 días" a un presupuesto
// vencido hace 10 días seguiría dando una fecha en el pasado.
operaciones.patch('/:id/extender-validez', async (c) => {
  const { id } = c.req.param();
  const b = await c.req.json().catch(() => ({}));
  const dias = Number(b.dias);
  if (!Number.isInteger(dias) || dias <= 0 || dias > 90) return c.json({ error: 'Cantidad de días inválida' }, 400);

  const { rows: [op] } = await db.query(
    `UPDATE operaciones
     SET fecha_validez = GREATEST(COALESCE(fecha_validez, CURRENT_DATE), CURRENT_DATE) + $2::int,
         updated_at = now()
     WHERE id = $1 AND estado IN ('presupuesto','enviado')
     RETURNING id, numero, fecha_validez`,
    [id, dias]
  );
  if (!op) return c.json({ error: 'Presupuesto no encontrado o no está en un estado activo' }, 400);
  return c.json(op);
});

// POST /:id/completar-relevamiento — resuelve los renglones "a relevar" de un
// presupuesto YA EXISTENTE con lo medido en la visita técnica vinculada. Cada
// ítem relevado ACTUALIZA EN EL LUGAR el placeholder correspondiente (matcheado
// por orden) — no se agregan ítems nuevos, se completan los que ya estaban.
operaciones.post('/:id/completar-relevamiento', async (c) => {
  const { id } = c.req.param();
  const b = await validateBody(c, CompletarRelevamientoSchema);
  if (b instanceof Response) return b;

  const client = await db.connect();
  try {
    await client.query('BEGIN');

    const { rows: [op] } = await client.query(
      `SELECT id, estado FROM operaciones WHERE id=$1 FOR UPDATE`, [id]
    );
    if (!op) { await client.query('ROLLBACK'); return c.json({ error: 'Presupuesto no encontrado' }, 404); }
    if (['aprobado', 'cancelado', 'rechazado'].includes(op.estado)) {
      await client.query('ROLLBACK');
      return c.json({ error: `No se puede completar un presupuesto ${op.estado}` }, 409);
    }

    const { rows: [vt] } = await client.query(
      `SELECT id, operacion_id, estado FROM visitas_tecnicas WHERE id=$1 FOR UPDATE`,
      [b.visita_tecnica_id]
    );
    if (!vt) { await client.query('ROLLBACK'); return c.json({ error: 'Visita de Relevamiento de Datos no encontrada' }, 404); }
    if (vt.operacion_id !== id) {
      await client.query('ROLLBACK');
      return c.json({ error: 'Esta visita no está vinculada a este presupuesto' }, 409);
    }
    if (vt.estado === 'convertida') {
      await client.query('ROLLBACK');
      return c.json({ error: 'Esta visita ya fue aplicada a este presupuesto' }, 409);
    }
    if (vt.estado === 'cancelada') {
      await client.query('ROLLBACK');
      return c.json({ error: 'Esta visita está cancelada' }, 409);
    }

    // Placeholders pendientes de este presupuesto, en el mismo orden en que se cargaron
    const { rows: pendientes } = await client.query(
      `SELECT id FROM operacion_items WHERE operacion_id=$1 AND tipo_item='a_relevar' ORDER BY orden, id FOR UPDATE`,
      [id]
    );
    if (pendientes.length === 0) {
      await client.query('ROLLBACK');
      return c.json({ error: 'Este presupuesto no tiene ítems pendientes de relevar' }, 409);
    }
    if (b.items.length !== pendientes.length) {
      await client.query('ROLLBACK');
      return c.json({
        error: `Relevaste ${b.items.length} ítem(s) pero el presupuesto tiene ${pendientes.length} pendiente(s) de relevar`,
      }, 409);
    }

    for (let i = 0; i < b.items.length; i++) {
      const item = b.items[i];
      const placeholderId = pendientes[i].id;

      // Precio/costo por tipo — mismo criterio que agregar un ítem nuevo en Nuevo Presupuesto:
      // estándar y servicio toman el precio del catálogo; a medida arranca en 0 (se carga a mano).
      let costoUnitario = 0, precioUnitario = 0;
      let vidrio = item.vidrio || null, premarco = item.premarco ?? false;
      let color = item.color || null, accesorios = item.accesorios ?? [];

      if (item.tipo_item === 'estandar' && item.producto_id) {
        const { rows: [prod] } = await client.query(
          `SELECT costo_base, precio_base, vidrio, premarco, color, accesorios FROM catalogo_productos WHERE id=$1`,
          [item.producto_id]
        );
        if (prod) {
          costoUnitario = Number(prod.costo_base) || 0;
          precioUnitario = Number(prod.precio_base) || 0;
          vidrio = prod.vidrio ?? vidrio;
          premarco = prod.premarco ?? premarco;
          color = prod.color ?? color;
          accesorios = prod.accesorios ?? accesorios;
        }
      } else if (item.tipo_item === 'servicio' && item.servicio_id) {
        const { rows: [serv] } = await client.query(
          `SELECT precio_base FROM catalogo_servicios WHERE id=$1`, [item.servicio_id]
        );
        if (serv) precioUnitario = Number(serv.precio_base) || 0;
      }

      await client.query(`
        UPDATE operacion_items SET
          tipo_abertura_id = $1, sistema_id = $2, descripcion = $3,
          medida_ancho = $4, medida_alto = $5,
          costo_unitario = $6, precio_unitario = $7,
          vidrio = $8, premarco = $9, origen = $10, color = $11, accesorios = $12,
          producto_id = $13, calculo_url = $14, tipo_item = $15, servicio_id = $16
        WHERE id = $17
      `, [
        item.tipo_abertura_id || null,
        item.sistema_id || null,
        item.descripcion || '',
        item.medida_ancho || null,
        item.medida_alto || null,
        costoUnitario, precioUnitario,
        vidrio, premarco,
        item.tipo_item === 'servicio' ? null : 'proveedor',
        color, accesorios,
        item.producto_id || null,
        item.calculo_url || null,
        item.tipo_item || 'a_medida',
        item.servicio_id || null,
        placeholderId,
      ]);
    }

    await client.query(
      `UPDATE visitas_tecnicas SET estado='convertida', updated_at=now() WHERE id=$1`,
      [b.visita_tecnica_id]
    );
    await sincronizarTareaVisita(client, b.visita_tecnica_id);

    await client.query('COMMIT');

    const { rows: [updated] } = await db.query(`SELECT * FROM operaciones WHERE id=$1`, [id]);
    return c.json(updated);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

operaciones.get('/:id', async (c) => {
  const { id } = c.req.param();

  const [{ rows: [op] }, { rows: items }, { rows: historial }, { rows: formas_pago_alternativas }, versiones, revisionVigente, { rows: pagos_online }] = await Promise.all([
    db.query(`
      SELECT o.*,
        (SELECT u.nombre FROM usuarios u WHERE u.id = o.anulado_por) AS anulado_por_nombre,
        -- Stock reservado por esta venta (nace con el primer pago, ver lib/reservas.ts)
        (SELECT COALESCE(json_agg(json_build_object('producto_id', x.producto_id, 'nombre', cp.nombre, 'codigo', cp.codigo, 'cantidad', x.cant)), '[]'::json)
           FROM (SELECT producto_id, (-SUM(cantidad))::int AS cant FROM stock_movimientos
                  WHERE operacion_id = o.id AND tipo = 'reserva' GROUP BY producto_id HAVING SUM(cantidad) < 0) x
           JOIN catalogo_productos cp ON cp.id = x.producto_id) AS reservas,
        COALESCE((SELECT oc.cobrado FROM operacion_cobranza oc WHERE oc.operacion_id = o.id), 0)::numeric AS cobrado_total,
        COALESCE((SELECT oc.descuentos FROM operacion_cobranza oc WHERE oc.operacion_id = o.id), 0)::numeric AS total_descuentos,
        -- Bonificación del presupuesto ya tomada por recibos emitidos (el recibo toma solo lo que falta)
        COALESCE((SELECT SUM(r.bonificacion_presupuesto_monto) FROM recibos r WHERE r.operacion_id = o.id AND r.estado = 'emitido'), 0)::numeric AS bonificacion_tomada,
        -- Lo que las devoluciones aplicaron a la deuda y el saldo resultante (vista operacion_cobranza)
        COALESCE((SELECT oc.devuelto_a_saldo FROM operacion_cobranza oc WHERE oc.operacion_id = o.id), 0)::numeric AS devuelto_a_saldo,
        COALESCE((SELECT oc.saldo FROM operacion_cobranza oc WHERE oc.operacion_id = o.id), 0)::numeric AS saldo,
        (
          SELECT i.descripcion FROM interacciones i
          WHERE i.operacion_id = o.id AND i.tipo = 'respuesta_proforma'
          ORDER BY i.created_at DESC LIMIT 1
        ) AS respuesta_cliente_detalle,
        ${STOCK_CUBRE_TODO} AS stock_cubre_todo,
        (
          SELECT json_build_object(
            'id', vt.id, 'numero', vt.numero, 'estado', vt.estado, 'cobro_estado', vt.cobro_estado,
            'costo_cobrado', vt.costo_cobrado, 'recibo_id', vt.recibo_id,
            'recibo_numero', rv.numero)
          FROM visitas_tecnicas vt
          LEFT JOIN recibos rv ON rv.id = vt.recibo_id
          WHERE vt.operacion_id = o.id
          ORDER BY vt.created_at DESC LIMIT 1
        ) AS visita_tecnica,
        EXISTS (
          SELECT 1 FROM operacion_items oi WHERE oi.operacion_id = o.id AND oi.tipo_item = 'a_relevar'
        ) AS tiene_items_a_relevar,
        COALESCE((
          SELECT SUM(r.monto_total) FROM recibos r
          JOIN visitas_tecnicas vt2 ON vt2.recibo_id = r.id
          WHERE r.operacion_id = o.id AND r.estado = 'emitido'
        ), 0)::numeric AS credito_visita,
        json_build_object(
          'id', c.id, 'nombre', c.nombre, 'apellido', c.apellido,
          'razon_social', c.razon_social, 'tipo_persona', c.tipo_persona,
          'telefono', c.telefono, 'email', c.email,
          'direccion', c.direccion, 'localidad', c.localidad,
          'documento_nro', c.documento_nro
        ) AS cliente
      FROM operaciones o
      JOIN clientes c ON c.id = o.cliente_id
      WHERE o.id = $1
    `, [id]),
    db.query(`
      SELECT oi.*,
        oi.medida_ancho AS ancho,
        oi.medida_alto  AS alto,
        (oi.precio_unitario + CASE WHEN oi.incluye_instalacion THEN oi.precio_instalacion ELSE 0 END) * oi.cantidad AS precio_total,
        ta.nombre AS tipo_abertura_nombre,
        s.nombre  AS sistema_nombre,
        cs.nombre AS servicio_nombre,
        cp.atributos    AS producto_atributos,
        cp.nombre       AS producto_nombre,
        cp.imagen_url   AS producto_imagen_url,
        cp.proveedor_sku AS producto_proveedor_sku,
        cp.costo_base   AS producto_costo_base,
        cp.disponibilidad_confirmada_at AS producto_disponibilidad_confirmada_at,
        (
          SELECT json_build_object('pedido_id', p2.id, 'pedido_numero', p2.numero)
          FROM pedido_items pi2
          JOIN pedidos p2 ON p2.id = pi2.pedido_id
          WHERE pi2.operacion_item_id = oi.id
            AND p2.estado != 'cancelado'
          LIMIT 1
        ) AS covered_by,
        CASE WHEN cp.id IS NOT NULL THEN
          stock_disponible(cp.id, oi.operacion_id)
          ELSE NULL END AS stock_actual,
        -- Cuánto de este ítem ya salió en remitos no cancelados — lo que necesita
        -- NuevoRemito.tsx para no volver a ofrecer la cantidad completa en una
        -- segunda entrega parcial (ver ENTREGA_COMPLETA, mismo criterio).
        COALESCE((
          SELECT SUM(ri.cantidad) FROM remito_items ri
          JOIN remitos r2 ON r2.id = ri.remito_id
          WHERE r2.estado != 'cancelado' AND ri.operacion_item_id = oi.id
        ), 0)::int AS cantidad_entregada
      FROM operacion_items oi
      LEFT JOIN tipos_abertura ta ON ta.id = oi.tipo_abertura_id
      LEFT JOIN sistemas s ON s.id = oi.sistema_id
      LEFT JOIN catalogo_productos cp ON cp.id = oi.producto_id
      LEFT JOIN catalogo_servicios cs ON cs.id = oi.servicio_id
      WHERE oi.operacion_id = $1
      ORDER BY oi.orden
    `, [id]),
    db.query(`
      SELECT * FROM estados_historial
      WHERE operacion_id = $1
      ORDER BY created_at DESC
    `, [id]),
    db.query(`
      SELECT * FROM operacion_formas_pago
      WHERE operacion_id = $1
      ORDER BY orden
    `, [id]),
    // Ediciones: total y cuántas fueron a pedido del cliente (las únicas que se
    // muestran en la proforma y en el link público). `ultima_cliente_at` es el
    // momento de la última edición pedida por el cliente → fecha de la revisión.
    db.query(`
      SELECT COUNT(*)::int AS total,
             COUNT(*) FILTER (WHERE origen = 'cliente')::int AS del_cliente,
             MAX(created_at) FILTER (WHERE origen = 'cliente') AS ultima_cliente_at
      FROM operacion_versiones WHERE operacion_id = $1
    `, [id]),
    // Última revisión ENVIADA (link/WhatsApp/email) y si coincide con el estado vivo
    // — si no coincide, se editó después del último envío y hay que reenviar.
    db.query(`
      SELECT revision, token, enviada_at, primera_vista_at, ultima_vista_at, vistas,
        (contenido_hash = proforma_hash(proforma_snapshot($1))) AS coincide_con_vivo
      FROM operacion_revisiones WHERE operacion_id = $1
      ORDER BY revision DESC LIMIT 1
    `, [id]),
    // Cobros online por Mercado Pago (la comisión y el neto son lo que queda en la cuenta de MP)
    db.query(`
      SELECT p.id, p.tipo, p.monto, p.estado, p.mp_payment_id, p.medio, p.canal, p.origen, p.nro_operacion, p.motivo_rechazo, p.informado_at, p.cuotas, p.comision, p.monto_neto,
             p.recibo_id, r.numero AS recibo_numero, p.created_at, p.aprobado_at
      FROM pagos_online p LEFT JOIN recibos r ON r.id = p.recibo_id
      WHERE p.operacion_id = $1 ORDER BY p.created_at
    `, [id]),
  ]);

  if (!op) return c.json({ error: 'Operación no encontrada' }, 404);
  const rv = revisionVigente.rows[0];
  return c.json({
    ...op, items, historial, formas_pago_alternativas, pagos_online,
    version_count: versiones.rows[0]?.total ?? 0,
    modificaciones_cliente: versiones.rows[0]?.del_cliente ?? 0,
    ultima_revision_cliente_at: versiones.rows[0]?.ultima_cliente_at ?? null,
    revision_vigente: rv
      ? { numero: rv.revision, token: rv.token, enviada_at: rv.enviada_at, coincide_con_vivo: rv.coincide_con_vivo,
          primera_vista_at: rv.primera_vista_at, ultima_vista_at: rv.ultima_vista_at, vistas: rv.vistas }
      : null,
  });
});

// GET /:id/revisiones — historial de envíos al cliente (Rev. 1, 2, 3...). A
// diferencia de /versiones (ediciones internas), acá cada fila es un snapshot
// congelado en el momento de un envío — es lo que el cliente efectivamente vio
// en cada link. Se usa en el panel (RevisionesEnviadas) para listar y comparar.
operaciones.get('/:id/revisiones', async (c) => {
  const { id } = c.req.param();
  const { rows } = await db.query(`
    SELECT r.id, r.revision, r.token, r.enviada_at, r.canal, r.aprobada_at, r.rechazada_at,
      r.primera_vista_at, r.ultima_vista_at, r.vistas,
      u.nombre AS enviada_por_nombre,
      (r.snapshot->>'precio_total')::numeric AS precio_total
    FROM operacion_revisiones r
    LEFT JOIN usuarios u ON u.id = r.enviada_por
    WHERE r.operacion_id = $1
    ORDER BY r.revision DESC
  `, [id]);
  return c.json(rows);
});

// GET /:id/revisiones/:n — snapshot completo de una revisión puntual, para
// reconstruir el PDF de esa versión (ImprimirPresupuesto?revision=N) o para
// alimentar el comparador desde el panel.
operaciones.get('/:id/revisiones/:n', async (c) => {
  const { id, n } = c.req.param();
  const { rows: [rev] } = await db.query(`
    SELECT revision, enviada_at, snapshot FROM operacion_revisiones
    WHERE operacion_id = $1 AND revision = $2
  `, [id, n]);
  if (!rev) return c.json({ error: 'Revisión no encontrada' }, 404);
  return c.json(rev);
});

// GET /:id/versiones — historial de ediciones (v1, v2, v3...). Cada versión es el
// snapshot del estado justo ANTES de esa edición; el estado vigente se lee en vivo
// de GET /:id, no aparece acá como una versión más.
operaciones.get('/:id/versiones', async (c) => {
  const { id } = c.req.param();
  const { rows } = await db.query(`
    SELECT v.id, v.version, v.snapshot, v.created_at, v.origen,
      u.nombre AS creado_por_nombre
    FROM operacion_versiones v
    LEFT JOIN usuarios u ON u.id = v.created_by
    WHERE v.operacion_id = $1
    ORDER BY v.version DESC
  `, [id]);

  // El snapshot guarda las filas crudas de operacion_items, sin los nombres que
  // vienen de JOIN (tipo de abertura, línea, producto). Para poder mostrar la
  // versión con el mismo formato que la proforma hay que resolverlos acá.
  // Ojo: se resuelven contra el catálogo ACTUAL — si un producto se renombró
  // después, se ve el nombre de hoy. El texto de la proforma (item.descripcion) sí
  // está congelado en el snapshot, que es lo que el cliente efectivamente leyó.
  type ItemSnap = Record<string, unknown>;
  const idsDe = (campo: string) => [...new Set(
    rows.flatMap(r => (r.snapshot?.items ?? []) as ItemSnap[])
        .map(it => it[campo]).filter((v): v is string => typeof v === 'string')
  )];
  const tipoIds = idsDe('tipo_abertura_id');
  const sistIds = idsDe('sistema_id');
  const prodIds = idsDe('producto_id');

  async function mapaDe(tabla: string, ids: string[], extra = '') {
    if (!ids.length) return {} as Record<string, { nombre: string; imagen_url?: string; atributos?: Record<string, unknown> }>;
    const { rows: r } = await db.query(
      `SELECT id, nombre${extra} FROM ${tabla} WHERE id = ANY($1::uuid[])`, [ids]
    );
    return Object.fromEntries(r.map(x => [x.id, x]));
  }
  const [tipos, sistemas, productos] = await Promise.all([
    mapaDe('tipos_abertura', tipoIds),
    mapaDe('sistemas', sistIds),
    // `atributos` es lo que permite calcular "hojas" en el frontend, igual que en
    // GET /:id (mismo patrón que `producto_atributos` de operaciones.ts:1189).
    mapaDe('catalogo_productos', prodIds, ', imagen_url, atributos'),
  ]);

  for (const r of rows) {
    for (const it of (r.snapshot?.items ?? []) as ItemSnap[]) {
      it.tipo_abertura_nombre  = tipos[it.tipo_abertura_id as string]?.nombre ?? null;
      it.sistema_nombre        = sistemas[it.sistema_id as string]?.nombre ?? null;
      it.producto_nombre       = productos[it.producto_id as string]?.nombre ?? null;
      it.producto_imagen_url   = productos[it.producto_id as string]?.imagen_url ?? null;
      it.producto_atributos    = productos[it.producto_id as string]?.atributos ?? null;
    }
  }
  return c.json(rows);
});

operaciones.post('/', async (c) => {
  const user = c.get('user');
  const b = await validateBody(c, OperacionSchema);
  if (b instanceof Response) return b;

  const client = await db.connect();
  try {
    await client.query('BEGIN');

    const { rows: [op] } = await client.query(`
      INSERT INTO operaciones
        (tipo, estado, cliente_id, vendedor_id, proveedor_id,
         incluye_instalacion, notas, notas_internas, fecha_validez, created_by,
         tipo_proyecto, forma_pago, tiempo_entrega, forma_envio, costo_envio)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
      RETURNING *
    `, [
      b.tipo ?? 'a_medida_proveedor',
      b.estado ?? 'presupuesto',
      b.cliente_id,
      user.id,
      b.proveedor_id || null,
      b.items?.some((i: any) => i.incluye_instalacion) ?? false,
      b.notas || null,
      b.notas_internas || null,
      b.fecha_validez || null,
      user.id,
      b.tipo_proyecto || null,
      b.forma_pago || null,
      b.tiempo_entrega ?? null,
      b.forma_envio ?? 'retiro_local',
      b.costo_envio ?? 0,
    ]);

    if (b.items?.length) {
      for (const [idx, item] of b.items.entries()) {
        await client.query(`
          INSERT INTO operacion_items
            (operacion_id, orden, tipo_abertura_id, sistema_id, descripcion,
             medida_ancho, medida_alto, cantidad, costo_unitario, precio_unitario,
             incluye_instalacion, costo_instalacion, precio_instalacion,
             vidrio, premarco, origen, color, accesorios, producto_id, calculo_url,
             tipo_item, servicio_id, precio_lista)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)
        `, [
          op.id,
          idx,
          item.tipo_abertura_id || null,
          item.sistema_id || null,
          item.descripcion || '',
          item.medida_ancho ?? null,
          item.medida_alto  ?? null,
          item.cantidad ?? 1,
          item.costo_unitario ?? 0,
          item.precio_unitario ?? 0,
          item.incluye_instalacion ?? false,
          item.costo_instalacion ?? 0,
          item.precio_instalacion ?? 0,
          item.vidrio || null,
          item.premarco ?? false,
          item.origen || null,
          item.color || null,
          item.accesorios ?? [],
          item.producto_id || null,
          item.calculo_url || null,
          item.tipo_item || 'estandar',
          item.servicio_id || null,
          item.precio_lista ?? null,
        ]);
      }
    }

    if (b.formas_pago_alternativas?.length) {
      for (const [idx, alt] of b.formas_pago_alternativas.entries()) {
        await client.query(`
          INSERT INTO operacion_formas_pago (operacion_id, forma_pago_id, nombre, descuento_pct, orden)
          VALUES ($1,$2,$3,$4,$5)
        `, [op.id, alt.forma_pago_id || null, alt.nombre, alt.descuento_pct ?? 0, alt.orden ?? idx]);
      }
    }

    await guardarBonificacion(client, op.id, b);

    if (b.servicio_tecnico_id) {
      // Solo si el servicio es del mismo cliente (si no, el presupuesto se guarda igual, sin vínculo)
      await client.query(`
        UPDATE operaciones o SET servicio_tecnico_id = s.id FROM servicios_tecnicos s
         WHERE o.id = $1 AND s.id = $2 AND s.cliente_id = o.cliente_id`, [op.id, b.servicio_tecnico_id]);
    }

    if (b.visita_tecnica_id) {
      await client.query(`
        UPDATE visitas_tecnicas SET operacion_id=$1, estado='convertida', updated_at=now()
        WHERE id=$2 AND estado != 'convertida'
      `, [op.id, b.visita_tecnica_id]);
      await sincronizarTareaVisita(client, b.visita_tecnica_id);
    }

    await client.query('COMMIT');
    registrarActividad(c, {
      entidad: 'presupuesto', entidad_id: op.id, entidad_numero: op.numero,
      accion: 'crear',
      detalle: b.visita_tecnica_id ? 'Desde visita de relevamiento' : null,
    });
    return c.json(op, 201);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

operaciones.put('/:id', async (c) => {
  const { id } = c.req.param();
  const user = c.get('user');
  const b = await validateBody(c, OperacionSchema);
  if (b instanceof Response) return b;

  const { rows: [existing] } = await db.query(
    'SELECT estado FROM operaciones WHERE id=$1', [id]
  );
  if (!existing) return c.json({ error: 'No encontrada' }, 404);
  if (existing.estado === 'cancelado') {
    return c.json({ error: 'No se puede editar un presupuesto anulado' }, 409);
  }
  if (existing.estado === 'aprobado') {
    return c.json({ error: 'No se puede editar un presupuesto aprobado' }, 409);
  }

  const client = await db.connect();
  try {
    await client.query('BEGIN');

    // Snapshot del estado ANTES de pisarlo — así queda el historial v1, v2, v3...
    // (el estado actual, post-guardado, siempre se lee en vivo de operaciones/operacion_items).
    const { rows: [opAnterior] } = await client.query(`SELECT * FROM operaciones WHERE id=$1`, [id]);
    const { rows: itemsAnteriores } = await client.query(
      `SELECT * FROM operacion_items WHERE operacion_id=$1 ORDER BY orden`, [id]
    );
    const { rows: formasAnteriores } = await client.query(
      `SELECT * FROM operacion_formas_pago WHERE operacion_id=$1 ORDER BY orden`, [id]
    );
    const { rows: [{ next_version }] } = await client.query(
      `SELECT COALESCE(MAX(version), 0) + 1 AS next_version FROM operacion_versiones WHERE operacion_id=$1`, [id]
    );
    await client.query(`
      INSERT INTO operacion_versiones (operacion_id, version, snapshot, created_by, origen)
      VALUES ($1, $2, $3, $4, $5)
    `, [
      id, next_version,
      JSON.stringify({ operacion: opAnterior, items: itemsAnteriores, formas_pago_alternativas: formasAnteriores }),
      user?.id || null,
      b.version_origen ?? 'interna',
    ]);

    const { rows: [op] } = await client.query(`
      UPDATE operaciones SET
        tipo              = $1,
        tipo_proyecto     = $2,
        forma_pago        = $3,
        tiempo_entrega    = $4,
        notas             = $5,
        notas_internas    = $6,
        fecha_validez     = $7,
        forma_envio       = $8,
        costo_envio       = $9,
        incluye_instalacion = $10,
        updated_at        = now()
      WHERE id = $11
      RETURNING *
    `, [
      b.tipo ?? 'a_medida_proveedor',
      b.tipo_proyecto || null,
      b.forma_pago || null,
      b.tiempo_entrega ?? null,
      b.notas || null,
      b.notas_internas || null,
      b.fecha_validez || null,
      b.forma_envio ?? 'retiro_local',
      b.costo_envio ?? 0,
      b.items?.some((i: any) => i.incluye_instalacion) ?? false,
      id,
    ]);

    await client.query('DELETE FROM operacion_items WHERE operacion_id=$1', [id]);

    if (b.items?.length) {
      for (const [idx, item] of b.items.entries()) {
        await client.query(`
          INSERT INTO operacion_items
            (operacion_id, orden, tipo_abertura_id, sistema_id, descripcion,
             medida_ancho, medida_alto, cantidad, costo_unitario, precio_unitario,
             incluye_instalacion, costo_instalacion, precio_instalacion,
             vidrio, premarco, origen, color, accesorios, producto_id, calculo_url,
             tipo_item, servicio_id, precio_lista)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)
        `, [
          id, idx,
          item.tipo_abertura_id || null,
          item.sistema_id || null,
          item.descripcion || '',
          item.medida_ancho ?? null,
          item.medida_alto  ?? null,
          item.cantidad ?? 1,
          item.costo_unitario ?? 0,
          item.precio_unitario ?? 0,
          item.incluye_instalacion ?? false,
          item.costo_instalacion ?? 0,
          item.precio_instalacion ?? 0,
          item.vidrio || null,
          item.premarco ?? false,
          item.origen || null,
          item.color || null,
          item.accesorios ?? [],
          item.producto_id || null,
          item.calculo_url || null,
          item.tipo_item || 'estandar',
          item.servicio_id || null,
          item.precio_lista ?? null,
        ]);
      }
    }

    await client.query('DELETE FROM operacion_formas_pago WHERE operacion_id=$1', [id]);
    if (b.formas_pago_alternativas?.length) {
      for (const [idx, alt] of b.formas_pago_alternativas.entries()) {
        await client.query(`
          INSERT INTO operacion_formas_pago (operacion_id, forma_pago_id, nombre, descuento_pct, orden)
          VALUES ($1,$2,$3,$4,$5)
        `, [id, alt.forma_pago_id || null, alt.nombre, alt.descuento_pct ?? 0, alt.orden ?? idx]);
      }
    }

    await guardarBonificacion(client, id, b);

    await client.query('COMMIT');
    registrarActividad(c, {
      entidad: 'presupuesto', entidad_id: id, entidad_numero: op.numero,
      accion: 'editar',
      detalle: `Modificación registrada como v${next_version}` +
        ((b.version_origen ?? 'interna') === 'cliente' ? ' · a pedido del cliente' : ' · corrección interna'),
      meta: { version: next_version, origen: b.version_origen ?? 'interna' },
    });
    return c.json(op);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

// POST /:id/desaprobar — deshacer una aprobación hecha por error (manual u online).
// Separado de PATCH /:id/estado a propósito: ese endpoint hace un UPDATE plano y no
// limpia aprobado_online_at, así que revertir por ahí dejaba la fila mostrando
// "✓ Aprobado Online" con un estado que ya no era 'aprobado' — la señal quedaba
// mintiendo. Acá además se bloquea si ya hay plata o mercadería en movimiento: eso
// no es un "deshacer", es una cancelación con más pasos (nota de crédito, devolución
// de stock) que hay que resolver a mano primero.
operaciones.post('/:id/desaprobar', async (c) => {
  const { id } = c.req.param();

  const { rows: [op] } = await db.query(
    `SELECT id, numero, estado FROM operaciones WHERE id = $1`, [id]
  );
  if (!op) return c.json({ error: 'Operación no encontrada' }, 404);
  if (op.estado !== 'aprobado') {
    return c.json({ error: 'Este presupuesto no está aprobado' }, 409);
  }
  const facturadoOp = await facturadoDe('operacion_id', id);
  if (facturadoOp > 0.009) {
    return c.json({ error: `Este presupuesto tiene facturas vigentes por $ ${facturadoOp.toLocaleString('es-AR')}: primero anulalas con una nota de crédito.` }, 409);
  }

  const { rows: [tiene] } = await db.query(`
    SELECT
      EXISTS (SELECT 1 FROM recibos r WHERE r.operacion_id = $1 AND r.estado = 'emitido') AS tiene_recibo,
      EXISTS (SELECT 1 FROM pedidos p WHERE p.operacion_id = $1 AND p.estado != 'cancelado') AS tiene_pedido,
      EXISTS (SELECT 1 FROM remitos rm WHERE rm.operacion_id = $1 AND rm.estado != 'cancelado') AS tiene_remito
  `, [id]);
  if (tiene.tiene_recibo || tiene.tiene_pedido || tiene.tiene_remito) {
    return c.json({
      error: 'No se puede deshacer: ya hay recibo, pedido al proveedor o remito generados sobre este presupuesto. Anulá esos documentos primero.'
    }, 409);
  }

  // Si nunca se compartió (aprobado a mano, sin pasar por "enviado"), vuelve a
  // "Pendiente de Aprobación" en vez de "Enviado" — no inventamos un envío que no pasó.
  const { rows: [{ existe: fueCompartido }] } = await db.query(
    `SELECT EXISTS (SELECT 1 FROM operacion_revisiones WHERE operacion_id = $1) AS existe`, [id]
  );
  const estadoDestino = fueCompartido ? 'enviado' : 'presupuesto';

  // La aprobación online reservó stock: al deshacerla se libera (al volver a aprobar se reserva de nuevo).
  const client = await db.connect();
  let row: { id: string; numero: string; estado: string };
  try {
    await client.query('BEGIN');
    const upd = await client.query(`
      UPDATE operaciones
      SET estado = $2, aprobado_online_at = NULL, updated_at = now()
      WHERE id = $1
      RETURNING id, numero, estado
    `, [id, estadoDestino]);
    row = upd.rows[0] as typeof row;
    await liberarReservas(client, id, 'Reserva liberada: aprobación deshecha', row.numero, c.get('user')?.id ?? null);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  registrarActividad(c, {
    entidad: 'presupuesto', entidad_id: row.id, entidad_numero: row.numero,
    accion: 'cambio_estado',
    detalle: `Aprobación deshecha — vuelve a "${estadoDestino === 'enviado' ? 'Enviado' : 'Pendiente de Aprobación'}"`,
    meta: { estado_anterior: 'aprobado', estado_nuevo: estadoDestino },
  });
  return c.json(row);
});

// POST /:id/liberar-reserva — suelta el stock reservado de una venta señada que no se va a entregar
// (o no por ahora). Si después se emite un remito o entra otro pago, la reserva se recalcula sola.
operaciones.post('/:id/liberar-reserva', async (c) => {
  const { id } = c.req.param();
  const user = c.get('user');
  if (user?.rol === 'consulta') return c.json({ error: 'Tu usuario es de solo consulta' }, 403);
  const { rows: [op] } = await db.query(`SELECT id, numero FROM operaciones WHERE id = $1`, [id]);
  if (!op) return c.json({ error: 'Presupuesto no encontrado' }, 404);
  const client = await db.connect();
  let n = 0;
  try {
    await client.query('BEGIN');
    n = await liberarReservas(client, id, 'Reserva liberada a mano', op.numero, user?.id ?? null);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  if (n) registrarActividad(c, { entidad: 'presupuesto', entidad_id: id, entidad_numero: op.numero, accion: 'editar',
    detalle: `Reserva de stock liberada a mano (${n} producto${n === 1 ? '' : 's'})` });
  return c.json({ liberados: n });
});

async function estaAnulado(id: string): Promise<boolean> {
  const { rows: [r] } = await db.query(`SELECT estado FROM operaciones WHERE id = $1`, [id]);
  return r?.estado === 'cancelado';
}

// POST /:id/anular — anula un presupuesto cargado por error (cliente equivocado, duplicado, etc.).
// Queda en estado 'cancelado' con quién, cuándo, motivo y detalle. Solo si no hay plata ni mercadería
// en juego: facturas, recibos del cliente, pedidos activos o remitos vigentes → 409 (anularlos primero).
// El recibo de una visita de relevamiento acreditada NO bloquea: se desacredita y la visita vuelve a
// quedar libre ("relevada", sin presupuesto) para armar el presupuesto correcto desde ella.
const MOTIVO_ANULACION_TXT: Record<string, string> = {
  error_carga: 'Error de carga', cliente_equivocado: 'Cliente equivocado', duplicado: 'Presupuesto duplicado',
  cliente_desistio: 'El cliente desistió', reemplazado: 'Reemplazado por otro presupuesto', otro: 'Otro motivo',
};
operaciones.post('/:id/anular', async (c) => {
  const { id } = c.req.param();
  const user = c.get('user');
  if (user?.rol === 'consulta') return c.json({ error: 'Tu usuario es de solo consulta' }, 403);
  const b = await validateBody(c, AnularOperacionSchema);
  if (b instanceof Response) return b;

  const facturadoOp = await facturadoDe('operacion_id', id);
  if (facturadoOp > 0.009) {
    return c.json({ error: `Tiene facturas vigentes por $ ${facturadoOp.toLocaleString('es-AR')}: primero anulalas con una nota de crédito.` }, 409);
  }

  const client = await db.connect();
  let op: { id: string; numero: string; estado: string };
  try {
    await client.query('BEGIN');
    const { rows: [o] } = await client.query(`SELECT id, numero, estado FROM operaciones WHERE id = $1 FOR UPDATE`, [id]);
    if (!o) { await client.query('ROLLBACK'); return c.json({ error: 'Presupuesto no encontrado' }, 404); }
    op = o;
    if (op.estado === 'cancelado') { await client.query('ROLLBACK'); return c.json({ error: 'Este presupuesto ya está anulado' }, 409); }

    const { rows: [t] } = await client.query(`
      SELECT
        (SELECT string_agg(r.numero, ', ') FROM recibos r WHERE r.operacion_id = $1 AND r.estado = 'emitido'
           AND NOT EXISTS (SELECT 1 FROM visitas_tecnicas vt WHERE vt.recibo_id = r.id)) AS recibos,
        (SELECT string_agg(COALESCE(p.numero, 'pedido'), ', ') FROM pedidos p WHERE p.operacion_id = $1 AND p.estado != 'cancelado') AS pedidos,
        (SELECT string_agg(rm.numero, ', ') FROM remitos rm WHERE rm.operacion_id = $1 AND rm.estado != 'cancelado') AS remitos
    `, [id]);
    const bloqueos = [
      t.recibos && `recibos ${t.recibos}`, t.pedidos && `pedidos al proveedor ${t.pedidos}`, t.remitos && `remitos ${t.remitos}`,
    ].filter(Boolean);
    if (bloqueos.length) {
      await client.query('ROLLBACK');
      return c.json({ error: `No se puede anular: tiene ${bloqueos.join(' y ')}. Anulá esos documentos primero.` }, 409);
    }

    await client.query(`
      UPDATE operaciones SET estado = 'cancelado', anulado_at = now(), anulado_por = $2,
        anulacion_motivo = $3, anulacion_detalle = $4, anulado_desde = estado, aprobado_online_at = NULL, updated_at = now()
      WHERE id = $1
    `, [id, user?.id ?? null, b.motivo, b.detalle?.trim() || null]);

    await liberarReservas(client, id, 'Reserva liberada: presupuesto anulado', op.numero, user?.id ?? null);
    await descartarSeguimientoDeOperacion(client, id, 'Presupuesto anulado');

    // Visita de relevamiento: se desacredita su recibo y queda libre para otro presupuesto.
    const { rows: visitas } = await client.query(
      `SELECT id, numero, recibo_id, cobro_estado FROM visitas_tecnicas WHERE operacion_id = $1 AND estado != 'cancelada' FOR UPDATE`, [id]);
    for (const v of visitas) {
      if (v.cobro_estado === 'bonificada' && v.recibo_id) {
        await client.query(`UPDATE recibos SET operacion_id = NULL, updated_at = now() WHERE id = $1`, [v.recibo_id]);
      }
      await client.query(`
        UPDATE visitas_tecnicas SET operacion_id = NULL,
          estado = CASE WHEN estado = 'convertida' THEN 'relevada' ELSE estado END,
          cobro_estado = CASE WHEN cobro_estado = 'bonificada' THEN 'cobrada' ELSE cobro_estado END,
          bonificada_at = NULL, bonificada_por = NULL, updated_at = now()
        WHERE id = $1`, [v.id]);
      await sincronizarTareaVisita(client, v.id);
    }

    // Lo pendiente de la agenda sobre este presupuesto ya no tiene sentido.
    const { rows: tareas } = await client.query(
      `SELECT id FROM tareas WHERE operacion_id = $1 AND NOT completada`, [id]);
    for (const tr of tareas) await completarTarea(client, tr.id, true, user?.id ?? null);

    await client.query('COMMIT');

    registrarActividad(c, {
      entidad: 'presupuesto', entidad_id: op.id, entidad_numero: op.numero,
      accion: 'anular',
      detalle: `Anulado: ${MOTIVO_ANULACION_TXT[b.motivo]}${b.detalle?.trim() ? ` — ${b.detalle.trim()}` : ''}`
        + (visitas.length ? ` · visita ${visitas.map(v => v.numero).join(', ')} liberada` : ''),
      meta: { estado_anterior: op.estado, estado_nuevo: 'cancelado', motivo: b.motivo, visitas_liberadas: visitas.map(v => v.numero) },
    });
    return c.json({ ok: true, numero: op.numero, visitas_liberadas: visitas.map(v => v.numero) });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

operaciones.patch('/:id/estado', async (c) => {
  const { id } = c.req.param();
  const b = await validateBody(c, EstadoOperacionSchema);
  if (b instanceof Response) return b;
  const { estado } = b;

  const estadosValidos = ['presupuesto', 'enviado', 'aprobado', 'en_produccion', 'listo', 'instalado', 'entregado', 'cancelado', 'rechazado'];
  if (!estadosValidos.includes(estado)) {
    return c.json({ error: 'Estado inválido' }, 400);
  }
  if (await estaAnulado(id)) return c.json({ error: 'Este presupuesto está anulado: no cambia de estado' }, 409);

  if (estado === 'aprobado') {
    const vtPendiente = await visitaPendiente(id);
    if (vtPendiente) {
      return c.json({ error: `Falta relevar la Visita de Relevamiento de Datos ${vtPendiente} antes de aprobar este presupuesto` }, 409);
    }
  }

  // La entrega se registra con su remito: es lo que descuenta stock, guarda quién recibió y agenda el
  // seguimiento post venta. Marcarla a mano dejaba ventas "entregadas" sin nada de eso.
  if (estado === 'entregado') {
    const { rows: [e] } = await db.query<{ actual: string; con_remito: boolean }>(`
      SELECT o.estado AS actual,
             EXISTS (SELECT 1 FROM remitos r WHERE r.operacion_id = o.id AND r.estado = 'entregado') AS con_remito
      FROM operaciones o WHERE o.id = $1
    `, [id]);
    if (e && e.actual !== 'entregado' && !e.con_remito) {
      return c.json({ error: 'Para marcarla como entregada, registrá la entrega en su remito' }, 409);
    }
  }

  // Cancelar o rechazar algo facturado deja facturas vigentes de una venta que no existe.
  if (['cancelado', 'rechazado', 'presupuesto', 'enviado'].includes(estado)) {
    const facturadoOp = await facturadoDe('operacion_id', id);
    if (facturadoOp > 0.009) {
      return c.json({ error: `Este presupuesto tiene facturas vigentes por $ ${facturadoOp.toLocaleString('es-AR')}: primero anulalas con una nota de crédito.` }, 409);
    }
  }

  const { rows: [prev] } = await db.query(`SELECT estado FROM operaciones WHERE id = $1`, [id]);

  // Si la venta deja de estar aprobada, el stock que reservó la aprobación online se libera
  // en la misma transacción (antes quedaba reservado para siempre).
  const client = await db.connect();
  let row: { id: string; numero: string; estado: string } | undefined;
  try {
    await client.query('BEGIN');
    const upd = await client.query(`
      UPDATE operaciones SET estado = $1 WHERE id = $2
      RETURNING id, numero, estado
    `, [estado, id]);
    row = upd.rows[0] as typeof row;
    if (row && ['cancelado', 'rechazado', 'presupuesto', 'enviado'].includes(estado)) {
      await liberarReservas(client, id, `Reserva liberada: presupuesto ${estado}`, row.numero, c.get('user')?.id ?? null);
    }
    if (row && ['cancelado', 'rechazado'].includes(estado)) {
      await descartarSeguimientoDeOperacion(client, id, `Operación ${estado}`);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  if (!row) return c.json({ error: 'Operación no encontrada' }, 404);

  if (prev && prev.estado !== row.estado) {
    registrarActividad(c, {
      entidad: 'presupuesto', entidad_id: row.id, entidad_numero: row.numero,
      accion: 'cambio_estado',
      detalle: `${prev.estado} → ${row.estado}`,
      meta: { estado_anterior: prev.estado, estado_nuevo: row.estado },
    });
  }
  return c.json(row);
});

export default operaciones;
