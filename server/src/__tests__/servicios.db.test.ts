import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { existsSync } from 'node:fs';

// El PDF necesita un Chrome/Chromium: el del host si no hay CHROMIUM_PATH (server/.env lo trae para el backend nativo).
const CHROME = process.env.CHROMIUM_PATH ?? ['/usr/bin/google-chrome', '/usr/bin/chromium-browser', '/usr/bin/chromium'].find(p => existsSync(p));
if (CHROME) process.env.CHROMIUM_PATH = CHROME;

// Garantías y servicios técnicos contra la base local: alta desde un seguimiento de post venta, programación con
// tarea espejo en la agenda, reprogramar desde la agenda, completar la visita, estados y permisos.
//   DATABASE_URL=… npx vitest run servicios

describe.skipIf(!process.env.DATABASE_URL)('servicios técnicos', () => {
  type Db = typeof import('../db.js')['db'];
  let db: Db;
  let app: import('hono').Hono;
  let rol = 'admin';
  const ids: Record<string, string> = {};
  const servicios: string[] = [];

  const req = async (method: string, path: string, body?: unknown) => {
    const r = await app.request(`/api${path}`, {
      method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, json: await r.json().catch(() => null) };
  };

  beforeAll(async () => {
    ({ db } = await import('../db.js'));
    const { Hono } = await import('hono');
    ids.usr = (await db.query(`INSERT INTO usuarios (nombre, email, password_hash, rol) VALUES ('Técnico Test', 'servicios@test.local', 'x', 'admin') RETURNING id`)).rows[0].id;
    ids.cli = (await db.query(`INSERT INTO clientes (tipo_persona, nombre, apellido, telefono) VALUES ('fisica','Servicio','Zzz','3794000000') RETURNING id`)).rows[0].id;
    ids.op = (await db.query(`INSERT INTO operaciones (tipo, cliente_id, estado, precio_total) VALUES ('estandar', $1, 'entregado', 100000) RETURNING id`, [ids.cli])).rows[0].id;
    ids.oi = (await db.query(`INSERT INTO operacion_items (operacion_id, descripcion, cantidad, precio_unitario, orden, tipo_item) VALUES ($1, 'Ventana corrediza 150x110', 1, 100000, 0, 'a_medida') RETURNING id`, [ids.op])).rows[0].id;
    ids.rem = (await db.query(`INSERT INTO remitos (numero, cliente_id, operacion_id, estado, fecha_entrega_real) VALUES ('R-TEST-SERV', $1, $2, 'entregado', CURRENT_DATE - 60) RETURNING id`, [ids.cli, ids.op])).rows[0].id;
    ids.ri = (await db.query(`INSERT INTO remito_items (remito_id, descripcion, cantidad, operacion_item_id) VALUES ($1, 'Ventana corrediza 150x110', 1, $2) RETURNING id`, [ids.rem, ids.oi])).rows[0].id;
    ids.pv = (await db.query(`INSERT INTO postventa_seguimientos (cliente_id, operacion_id, remito_id, fecha_entrega, fecha_contacto, estado, puntaje_productos, comentario)
      VALUES ($1, $2, $3, CURRENT_DATE - 60, CURRENT_DATE - 57, 'respondido', 2, 'La hoja se traba') RETURNING id`, [ids.cli, ids.op, ids.rem])).rows[0].id;
    ids.prov = (await db.query(`INSERT INTO proveedores (nombre) VALUES ('__test_servicios__') RETURNING id`)).rows[0].id;
    ids.ped = (await db.query(`INSERT INTO pedidos (numero, proveedor_id, operacion_id, estado_logistica) VALUES ('OC-TEST-SERV', $1, $2, 'recibida') RETURNING id`, [ids.prov, ids.op])).rows[0].id;
    ids.pi = (await db.query(`INSERT INTO pedido_items (pedido_id, descripcion, cantidad, operacion_item_id) VALUES ($1, 'Ventana corrediza 150x110', 1, $2) RETURNING id`, [ids.ped, ids.oi])).rows[0].id;
    app = new Hono();
    app.use('*', async (c, next) => { (c as unknown as { set: (k: string, v: unknown) => void }).set('user', { id: ids.usr, rol, nombre: 'Técnico Test' }); await next(); });
    app.route('/api/servicios-tecnicos', (await import('../routes/serviciosTecnicos.js')).serviciosTecnicos);
    app.route('/api/agenda', (await import('../routes/agenda.js')).default);
    app.route('/api/tareas', (await import('../routes/tareas.js')).default);
  });

  afterAll(async () => {
    const { rows } = await db.query(`SELECT id, tarea_id, recontacto_tarea_id FROM servicios_tecnicos WHERE cliente_id = $1`, [ids.cli]);
    for (const s of rows) {
      await db.query(`DELETE FROM servicios_tecnicos WHERE id = $1`, [s.id]);
      for (const t of [s.tarea_id, s.recontacto_tarea_id].filter(Boolean)) await db.query(`DELETE FROM tareas WHERE id = $1`, [t]);
    }
    await db.query(`DELETE FROM compras_incidencias WHERE pedido_id = $1`, [ids.ped]);
    await db.query(`DELETE FROM pedido_items WHERE pedido_id = $1`, [ids.ped]);
    await db.query(`DELETE FROM pedidos WHERE id = $1`, [ids.ped]);
    await db.query(`DELETE FROM proveedores WHERE id = $1`, [ids.prov]);
    const { rows: scs } = await db.query(`SELECT id FROM compras_solicitudes WHERE cliente_id = $1`, [ids.cli]);
    for (const sc of scs) {
      await db.query(`DELETE FROM compras_solicitud_items WHERE solicitud_id = $1`, [sc.id]);
      await db.query(`DELETE FROM compras_solicitudes WHERE id = $1`, [sc.id]);
    }
    const { rows: recs } = await db.query(`SELECT id FROM recibos WHERE cliente_id = $1`, [ids.cli]);
    for (const r of recs) {
      await db.query(`DELETE FROM recibo_items WHERE recibo_id = $1`, [r.id]);
      await db.query(`DELETE FROM recibos WHERE id = $1`, [r.id]);
    }
    await db.query(`DELETE FROM tareas WHERE cliente_id = $1`, [ids.cli]);
    await db.query(`DELETE FROM interacciones WHERE cliente_id = $1`, [ids.cli]);
    await db.query(`DELETE FROM postventa_seguimientos WHERE id = $1`, [ids.pv]);
    await db.query(`DELETE FROM remito_items WHERE remito_id = $1`, [ids.rem]);
    await db.query(`DELETE FROM remitos WHERE id = $1`, [ids.rem]);
    await db.query(`DELETE FROM operacion_items WHERE operacion_id = $1`, [ids.op]);
    await db.query(`DELETE FROM operaciones WHERE id = $1`, [ids.op]);
    await db.query(`DELETE FROM clientes WHERE id = $1`, [ids.cli]);
    await db.query(`DELETE FROM actividad_log WHERE usuario_id = $1`, [ids.usr]).catch(() => {});
    await db.query(`DELETE FROM usuarios WHERE id = $1`, [ids.usr]);
  });

  it('rechaza un presupuesto o remito de otro cliente aunque no venga el renglón de remito', async () => {
    const otro = (await db.query(`INSERT INTO clientes (tipo_persona, nombre, apellido) VALUES ('fisica','Otro','ZzServicioAjeno') RETURNING id`)).rows[0].id;
    try {
      const base = { cliente_id: otro, tipo: 'garantia', problema: 'No cierra', fecha_reclamo: '2026-10-27' };
      const r1 = await req('POST', '/servicios-tecnicos', { ...base, operacion_id: ids.op });
      expect(r1.status).toBe(422);
      expect(r1.json.error).toMatch(/no es de este cliente/);
      expect((await req('POST', '/servicios-tecnicos', { ...base, remito_id: ids.rem })).status).toBe(422);
    } finally {
      await db.query(`DELETE FROM servicios_tecnicos WHERE cliente_id = $1`, [otro]);
      await db.query(`DELETE FROM clientes WHERE id = $1`, [otro]);
    }
  });

  it('desde post venta: precarga, programa, va a la agenda, se reprograma y se completa', async () => {
    const prep = await req('GET', `/servicios-tecnicos/preparar?postventa_id=${ids.pv}`);
    expect(prep.status).toBe(200);
    expect(prep.json).toMatchObject({ origen: 'postventa', operacion_id: ids.op, remito_id: ids.rem, problema: 'La hoja se traba' });
    expect(prep.json.cliente.id).toBe(ids.cli);

    const prods = await req('GET', `/servicios-tecnicos/productos-cliente?cliente_id=${ids.cli}&operacion_id=${ids.op}`);
    expect(prods.json.productos).toHaveLength(1);
    expect(prods.json.productos[0]).toMatchObject({ remito_item_id: ids.ri, remito_numero: 'R-TEST-SERV', servicios_previos: 0 });

    const alta = await req('POST', '/servicios-tecnicos', {
      cliente_id: ids.cli, tipo: 'garantia', problema: 'La hoja se traba', fecha_reclamo: '2026-10-27',
      remito_item_id: ids.ri, origen: 'postventa', postventa_seguimiento_id: ids.pv, adjuntos: ['/uploads/servicios/x.mp4'],
    });
    expect(alta.status).toBe(201);
    expect(alta.json.numero).toMatch(/^ST-\d{6}-\d{4}$/);
    const id = alta.json.id;
    servicios.push(id);

    let d = (await req('GET', `/servicios-tecnicos/${id}`)).json;
    expect(d).toMatchObject({ estado: 'pendiente_coordinar', operacion_id: ids.op, remito_id: ids.rem, operacion_item_id: ids.oi,
      producto_descripcion: 'Ventana corrediza 150x110', remito_numero: 'R-TEST-SERV' });
    const { rows: inter } = await db.query(`SELECT tipo FROM interacciones WHERE cliente_id = $1`, [ids.cli]);
    expect(inter.map(i => i.tipo)).toContain('garantia');

    // Programar → tarea espejo en la agenda con el responsable
    const prog = await req('PATCH', `/servicios-tecnicos/${id}/programar`, { responsable_nombre: 'Carlos (externo)', fecha_visita: '2099-01-10', hora_visita: '10:30' });
    expect(prog.json.estado).toBe('visita_programada');
    d = (await req('GET', `/servicios-tecnicos/${id}`)).json;
    const { rows: [t] } = await db.query(`SELECT tipo_accion, vencimiento::text AS v, hora::text AS h, descripcion FROM tareas WHERE id = $1`, [d.tarea_id]);
    expect(t).toMatchObject({ tipo_accion: 'servicio', v: '2099-01-10', h: '10:30:00' });
    expect(t.descripcion).toContain('Carlos (externo)');

    // Reprogramar desde la agenda mueve la visita del servicio
    expect((await req('PATCH', '/agenda/reprogramar', { tarea_ids: [d.tarea_id], fecha: '2099-01-12', hora: '09:00' })).status).toBe(200);
    d = (await req('GET', `/servicios-tecnicos/${id}`)).json;
    expect(d).toMatchObject({ fecha_visita: '2099-01-12', hora_visita: '09:00', estado: 'visita_programada' });

    // Completar la visita desde la agenda → en proceso
    expect((await req('PATCH', `/tareas/${d.tarea_id}/completar`, { completada: true })).status).toBe(200);
    d = (await req('GET', `/servicios-tecnicos/${id}`)).json;
    expect(d.estado).toBe('en_proceso');

    // El segundo producto del mismo ítem ve el historial
    const otro = await req('POST', '/servicios-tecnicos', { cliente_id: ids.cli, tipo: 'mantenimiento', problema: 'Ajuste anual', fecha_reclamo: '2026-10-27', remito_item_id: ids.ri });
    servicios.push(otro.json.id);
    const d2 = (await req('GET', `/servicios-tecnicos/${otro.json.id}`)).json;
    expect(d2.otros_servicios.map((o: { id: string }) => o.id)).toEqual([id]);
    expect((await req('GET', `/servicios-tecnicos/productos-cliente?cliente_id=${ids.cli}`)).json.productos[0].servicios_previos).toBe(2);

    // Lista por cliente y por pestaña
    const porCliente = (await req('GET', `/servicios-tecnicos?cliente_id=${ids.cli}`)).json;
    expect(porCliente.servicios).toHaveLength(2);
    const enProceso = (await req('GET', `/servicios-tecnicos?tab=en_proceso&q=Servicio`)).json;
    expect(enProceso.servicios.some((s: { id: string }) => s.id === id)).toBe(true);
  });

  it('estados: transiciones válidas, cancelar con motivo, reabrir y quitar la fecha', async () => {
    const id = servicios[1];
    expect((await req('PATCH', `/servicios-tecnicos/${id}/estado`, { estado: 'visita_programada' })).status).toBe(409);
    expect((await req('PATCH', `/servicios-tecnicos/${id}/programar`, { fecha_visita: '2099-02-01' })).json.estado).toBe('visita_programada');
    expect((await req('PATCH', `/servicios-tecnicos/${id}/programar`, { fecha_visita: null })).json.estado).toBe('pendiente_coordinar');
    const { rows: [s] } = await db.query(`SELECT tarea_id FROM servicios_tecnicos WHERE id = $1`, [id]);
    expect(s.tarea_id).toBeNull();
    expect((await req('PATCH', `/servicios-tecnicos/${id}/cancelar`, { motivo: '' })).status).toBe(400);
    expect((await req('PATCH', `/servicios-tecnicos/${id}/cancelar`, { motivo: 'Lo resolvió el cliente' })).status).toBe(200);
    expect((await req('PATCH', `/servicios-tecnicos/${id}/cancelar`, { motivo: 'Otra vez' })).status).toBe(409);
    expect((await req('PATCH', `/servicios-tecnicos/${id}/programar`, { fecha_visita: '2099-02-01' })).status).toBe(409);
    expect((await req('PATCH', `/servicios-tecnicos/${id}/estado`, { estado: 'finalizado' })).status).toBe(409);
    expect((await req('PATCH', `/servicios-tecnicos/${id}/estado`, { estado: 'pendiente_coordinar' })).status).toBe(200);
  });

  it('visitas: nueva visita, segunda visita resuelta, firma, inmutable y PDF', async () => {
    const id = servicios[0];   // en proceso
    const visita = (extra: object) => ({ fecha: '2026-10-27', tecnico_nombre: 'Carlos', trabajo_tipo: 'ajuste',
      trabajo_detalle: 'Se ajustaron las ruedas', con_cargo: false, resultado: 'resuelto', ...extra });

    const v1 = await req('POST', `/servicios-tecnicos/${id}/intervenciones`, visita({ resultado: 'pendiente_repuesto', pendientes: 'Cambiar la rueda' }));
    expect(v1.status).toBe(201);
    expect(v1.json.orden).toBe(1);
    expect((await req('GET', `/servicios-tecnicos/${id}`)).json.estado).toBe('pendiente_repuesto');

    // Programar otra visita crea una tarea nueva (la anterior quedó hecha)
    await req('PATCH', `/servicios-tecnicos/${id}/programar`, { fecha_visita: '2099-03-01' });
    const tarea2 = (await req('GET', `/servicios-tecnicos/${id}`)).json.tarea_id;
    expect(tarea2).toBeTruthy();

    const v2 = await req('POST', `/servicios-tecnicos/${id}/intervenciones`, visita({ trabajo_tipo: 'cambio_pieza',
      materiales: [{ descripcion: 'Rueda corrediza', cantidad: 2 }], fotos_antes: ['/uploads/servicios/a.webp'] }));
    expect(v2.json.orden).toBe(2);
    let d = (await req('GET', `/servicios-tecnicos/${id}`)).json;
    expect(d).toMatchObject({ estado: 'en_proceso', tarea_id: null, fecha_visita: null });
    expect((await db.query(`SELECT completada FROM tareas WHERE id = $1`, [tarea2])).rows[0].completada).toBe(true);
    expect(d.intervenciones.map((i: { orden: number }) => i.orden)).toEqual([1, 2]);

    // Sin firma ni motivo → 400; con observaciones exige el texto
    expect((await req('POST', `/servicios-tecnicos/${id}/intervenciones/${v2.json.id}/firmar`, { recibio_nombre: 'Juan', conformidad: 'conforme' })).status).toBe(400);
    expect((await req('POST', `/servicios-tecnicos/${id}/intervenciones/${v2.json.id}/firmar`,
      { recibio_nombre: 'Juan', conformidad: 'con_observaciones', firma_url: '/uploads/servicios/f.webp' })).status).toBe(400);
    // No se puede enviar sin firmar
    expect((await req('POST', `/servicios-tecnicos/${id}/intervenciones/${v2.json.id}/enviar-whatsapp`, {})).status).toBe(409);

    const f = await req('POST', `/servicios-tecnicos/${id}/intervenciones/${v2.json.id}/firmar`,
      { recibio_nombre: 'Juan Pérez', recibio_dni: '30111222', conformidad: 'con_observaciones', conformidad_obs: 'Quedó un leve ruido', firma_url: '/uploads/servicios/f.webp' });
    expect(f.json).toMatchObject({ ok: true, finalizado: true });
    d = (await req('GET', `/servicios-tecnicos/${id}`)).json;
    expect(d.estado).toBe('finalizado');

    // Firmada: no se edita ni se borra
    expect((await req('PUT', `/servicios-tecnicos/${id}/intervenciones/${v2.json.id}`, visita({}))).status).toBe(409);
    expect((await req('DELETE', `/servicios-tecnicos/${id}/intervenciones/${v2.json.id}`)).status).toBe(409);
    // La primera (sin firmar) no se borra porque no es la última
    expect((await req('DELETE', `/servicios-tecnicos/${id}/intervenciones/${v1.json.id}`)).status).toBe(409);

    if (!CHROME) return;   // sin navegador no hay PDF que probar
    const pdf = await app.request(`/api/servicios-tecnicos/${id}/intervenciones/${v2.json.id}/pdf`);
    expect(pdf.status).toBe(200);
    const bytes = Buffer.from(await pdf.arrayBuffer());
    expect(bytes.subarray(0, 4).toString()).toBe('%PDF');
  }, 60_000);

  it('cobro, reclamo al proveedor (con OC y sin OC) y consulta posterior', async () => {
    const id = servicios[0];   // finalizado por la firma
    let d = (await req('GET', `/servicios-tecnicos/${id}`)).json;
    // La firma que cerró el servicio agendó la consulta posterior
    expect(d.recontacto_fecha).toBeTruthy();
    const { rows: [t] } = await db.query(`SELECT tipo_accion, completada FROM tareas WHERE id = (SELECT recontacto_tarea_id FROM servicios_tecnicos WHERE id = $1)`, [id]);
    expect(t).toMatchObject({ tipo_accion: 'seguimiento', completada: false });

    // Cobro directo
    expect((await req('POST', `/servicios-tecnicos/${id}/cobrar`, { monto: 15000, forma_pago: 'Saldo a favor' })).status).toBe(400);
    const cobro = await req('POST', `/servicios-tecnicos/${id}/cobrar`, { monto: 15000, forma_pago: 'Efectivo' });
    expect(cobro.status).toBe(201);
    d = (await req('GET', `/servicios-tecnicos/${id}`)).json;
    expect(d.recibos).toHaveLength(1);
    expect(Number(d.recibos[0].monto_total)).toBe(15000);

    // Sigue con problemas → se reabre y deja la consulta hecha
    expect((await req('PATCH', `/servicios-tecnicos/${id}/recontacto`, { resultado: 'sigue_con_problemas' })).status).toBe(200);
    d = (await req('GET', `/servicios-tecnicos/${id}`)).json;
    expect(d).toMatchObject({ estado: 'pendiente_coordinar', recontacto_resultado: 'sigue_con_problemas' });
    expect((await req('PATCH', `/servicios-tecnicos/${id}/recontacto`, { resultado: 'funciona' })).status).toBe(409);

    // Reclamo: el producto vino de una OC → incidencia sobre esa línea
    const rec = await req('POST', `/servicios-tecnicos/${id}/reclamo-proveedor`, { tipo: 'error_fabricacion', descripcion: 'Rueda defectuosa', cantidad: 1 });
    expect(rec.status).toBe(201);
    expect(rec.json.clase).toBe('incidencia');
    const { rows: [inc] } = await db.query(`SELECT pedido_item_id, servicio_tecnico_id, estado FROM compras_incidencias WHERE id = $1`, [rec.json.id]);
    expect(inc).toMatchObject({ pedido_item_id: ids.pi, servicio_tecnico_id: id, estado: 'abierta' });
    expect((await db.query(`SELECT estado_calidad FROM pedidos WHERE id = $1`, [ids.ped])).rows[0].estado_calidad).not.toBe('sin_reclamos');
    d = (await req('GET', `/servicios-tecnicos/${id}`)).json;
    expect(d.estado).toBe('pendiente_repuesto');
    expect(d.reclamos.map((r: { clase: string }) => r.clase)).toEqual(['incidencia']);

    // Sin OC (producto escrito a mano) → solicitud de compra de garantía
    const suelto = await req('POST', '/servicios-tecnicos', { cliente_id: ids.cli, tipo: 'reparacion', problema: 'Persiana trabada', fecha_reclamo: '2026-10-27', producto_descripcion: 'Persiana del dormitorio' });
    servicios.push(suelto.json.id);
    const sc = await req('POST', `/servicios-tecnicos/${suelto.json.id}/reclamo-proveedor`, { tipo: 'otro', descripcion: 'Necesitamos la cinta', cantidad: 2 });
    expect(sc.json.clase).toBe('solicitud');
    const { rows: [scr] } = await db.query(`SELECT origen, servicio_tecnico_id, (SELECT cantidad FROM compras_solicitud_items WHERE solicitud_id = s.id) AS cant FROM compras_solicitudes s WHERE id = $1`, [sc.json.id]);
    expect(scr).toMatchObject({ origen: 'garantia', servicio_tecnico_id: suelto.json.id, cant: '2.00' });

    // Finalizar a mano → nueva consulta; reabrir la anula; finalizar y "funciona" la cierra
    expect((await req('PATCH', `/servicios-tecnicos/${id}/estado`, { estado: 'finalizado' })).status).toBe(200);
    const tarea1 = (await db.query(`SELECT recontacto_tarea_id AS t FROM servicios_tecnicos WHERE id = $1`, [id])).rows[0].t;
    expect(tarea1).toBeTruthy();
    expect((await req('PATCH', `/servicios-tecnicos/${id}/estado`, { estado: 'pendiente_coordinar' })).status).toBe(200);
    expect((await db.query(`SELECT count(*)::int AS n FROM tareas WHERE id = $1`, [tarea1])).rows[0].n).toBe(0);
    await req('PATCH', `/servicios-tecnicos/${id}/estado`, { estado: 'finalizado' });
    expect((await req('PATCH', `/servicios-tecnicos/${id}/recontacto`, { resultado: 'funciona' })).status).toBe(200);
    d = (await req('GET', `/servicios-tecnicos/${id}`)).json;
    expect(d).toMatchObject({ estado: 'finalizado', recontacto_resultado: 'funciona' });
    expect((await db.query(`SELECT completada FROM tareas WHERE id = (SELECT recontacto_tarea_id FROM servicios_tecnicos WHERE id = $1)`, [id])).rows[0].completada).toBe(true);
  });

  it('valida el producto y el rol consulta solo lee', async () => {
    const ajeno = (await db.query(`INSERT INTO clientes (tipo_persona, nombre) VALUES ('fisica','Ajeno Zzz') RETURNING id`)).rows[0].id;
    try {
      const r = await req('POST', '/servicios-tecnicos', { cliente_id: ajeno, tipo: 'reparacion', problema: 'xxx', fecha_reclamo: '2026-10-27', remito_item_id: ids.ri });
      expect(r.status).toBe(422);
    } finally {
      await db.query(`DELETE FROM clientes WHERE id = $1`, [ajeno]);
    }
    rol = 'consulta';
    try {
      expect((await req('GET', `/servicios-tecnicos/${servicios[0]}`)).status).toBe(200);
      expect((await req('POST', '/servicios-tecnicos', { cliente_id: ids.cli, tipo: 'reparacion', problema: 'xxx', fecha_reclamo: '2026-10-27' })).status).toBe(403);
      expect((await req('PATCH', `/servicios-tecnicos/${servicios[0]}/estado`, { estado: 'finalizado' })).status).toBe(403);
    } finally {
      rol = 'admin';
    }
  });
  it('visita en el domicilio: tareas, horario y firma en una sola operación', async () => {
    const nuevo = async () => {
      const r = await req('POST', '/servicios-tecnicos', { cliente_id: ids.cli, tipo: 'reparacion', problema: 'Puerta ventana trabada', fecha_reclamo: '2026-12-09' });
      servicios.push(r.json.id);
      return r.json.id as string;
    };
    const base = { fecha: '2026-12-09', tecnico_nombre: 'Carlos', trabajo_tipo: 'ajuste', con_cargo: false, resultado: 'resuelto' };
    const firma = { recibio_nombre: 'Ana Gómez', recibio_dni: '30111222', conformidad: 'conforme', firma_url: '/uploads/servicios/f.webp' };

    // Sin tareas ni detalle → rechazada (el validador del proyecto responde 400)
    const id1 = await nuevo();
    expect((await req('POST', `/servicios-tecnicos/${id1}/intervenciones`, { ...base })).status).toBe(400);
    expect((await req('POST', `/servicios-tecnicos/${id1}/intervenciones`, { ...base, trabajo_detalle: 'x', tareas: [] })).status).toBe(400);

    // Solo tareas: es válida y el detalle se arma uniéndolas
    const v = await req('POST', `/servicios-tecnicos/${id1}/intervenciones`, { ...base, tareas: [{ texto: 'Ajuste de hojas' }, { texto: 'Lubricación de rieles' }] });
    expect(v.status).toBe(201);
    const { rows: [i1] } = await db.query(`SELECT trabajo_detalle, tareas FROM servicio_intervenciones WHERE id = $1`, [v.json.id]);
    expect(i1.trabajo_detalle).toBe('Ajuste de hojas. Lubricación de rieles');
    expect(i1.tareas).toEqual([{ texto: 'Ajuste de hojas' }, { texto: 'Lubricación de rieles' }]);

    // En el domicilio: crea y firma, con horario, y el servicio finaliza
    const id2 = await nuevo();
    const inicio = new Date(Date.now() - 45 * 60000).toISOString();
    const e = await req('POST', `/servicios-tecnicos/${id2}/intervenciones/en-sitio`,
      { visita: { ...base, tareas: [{ texto: 'Cambio de ruedas/roldanas' }], hora_inicio: inicio }, firma });
    expect(e.status).toBe(201);
    expect(e.json.finalizado).toBe(true);
    const d = (await req('GET', `/servicios-tecnicos/${id2}`)).json;
    expect(d.estado).toBe('finalizado');
    expect(d.intervenciones).toHaveLength(1);
    const i2 = d.intervenciones[0];
    expect(i2.tareas).toEqual([{ texto: 'Cambio de ruedas/roldanas' }]);
    expect(i2.firmada_at).toBeTruthy();
    expect(i2.recibio_nombre).toBe('Ana Gómez');
    expect(new Date(i2.hora_inicio).toISOString()).toBe(inicio);
    expect(new Date(i2.hora_fin).getTime()).toBeGreaterThan(new Date(inicio).getTime());
    // Firmada: no se modifica
    expect((await req('PUT', `/servicios-tecnicos/${id2}/intervenciones/${i2.id}`, { ...base, tareas: [{ texto: 'otra' }] })).status).toBe(409);

    // Datos inválidos: no queda nada a medias (la visita y la firma van en la misma transacción)
    const id3 = await nuevo();
    expect((await req('POST', `/servicios-tecnicos/${id3}/intervenciones/en-sitio`,
      { visita: { ...base, tareas: [{ texto: 'Ajuste de hojas' }] }, firma: { recibio_nombre: 'Ana', conformidad: 'conforme' } })).status).toBe(400);
    expect((await req('GET', `/servicios-tecnicos/${id3}`)).json.intervenciones).toHaveLength(0);

    // Sin firma (cliente ausente): con motivo, queda constancia y no finaliza si hay otra visita pendiente
    const s = await req('POST', `/servicios-tecnicos/${id3}/intervenciones/en-sitio`,
      { visita: { ...base, resultado: 'nueva_visita', tareas: [{ texto: 'Ajuste de hojas' }] },
        firma: { recibio_nombre: 'Vecino del 2B', conformidad: 'conforme', sin_firma_motivo: 'El titular no estaba' } });
    expect(s.status).toBe(201);
    expect(s.json.finalizado).toBe(false);
    const { rows: [i3] } = await db.query(`SELECT firma_url, sin_firma_motivo, firmada_at FROM servicio_intervenciones WHERE id = $1`, [s.json.id]);
    expect(i3).toMatchObject({ firma_url: null, sin_firma_motivo: 'El titular no estaba' });
    expect(i3.firmada_at).toBeTruthy();
    expect((await req('GET', `/servicios-tecnicos/${id3}`)).json.estado).toBe('pendiente_repuesto');

    // Sin firma y sin nombre: alcanza con el motivo
    const id4 = await nuevo();
    const s4 = await req('POST', `/servicios-tecnicos/${id4}/intervenciones/en-sitio`,
      { visita: { ...base, tareas: [{ texto: 'Ajuste de hojas' }] },
        firma: { conformidad: 'conforme', sin_firma_motivo: 'Nadie en el domicilio' } });
    expect(s4.status).toBe(201);

    // Horarios: salida antes de la llegada → 400; en sitio la salida la fija el servidor y una llegada futura se descarta
    expect((await req('POST', `/servicios-tecnicos/${id4}/intervenciones`,
      { ...base, tareas: [{ texto: 'x' }], hora_inicio: '2026-12-01T12:00:00-03:00', hora_fin: '2026-12-01T11:00:00-03:00' })).status).toBe(400);
    const id5 = await nuevo();
    const futuro = new Date(Date.now() + 3600_000).toISOString();
    const s5 = await req('POST', `/servicios-tecnicos/${id5}/intervenciones/en-sitio`,
      { visita: { ...base, tareas: [{ texto: 'Ajuste de hojas' }], hora_inicio: futuro },
        firma: { conformidad: 'conforme', sin_firma_motivo: 'Nadie en el domicilio' } });
    expect(s5.status).toBe(201);
    const { rows: [i5] } = await db.query(`SELECT hora_inicio, hora_fin FROM servicio_intervenciones WHERE id = $1`, [s5.json.id]);
    expect(i5.hora_inicio).toBeNull();
    expect(Math.abs(new Date(i5.hora_fin).getTime() - Date.now())).toBeLessThan(60_000);
  });
});
