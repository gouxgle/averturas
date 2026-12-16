import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { Hono } from 'hono';

// "Para recuperar": cada presupuesto no cerrado cae en UN solo segmento, medido por operación.
describe.skipIf(!process.env.DATABASE_URL)('para recuperar', () => {
  let db: typeof import('../db.js')['db'];
  let app: Hono;
  let cli = '';
  let cli2 = '';
  const ids: Record<string, string> = {};
  const evo = { url: process.env.EVOLUTION_API_URL, key: process.env.EVOLUTION_API_KEY, inst: process.env.EVOLUTION_INSTANCE };

  const op = async (clave: string, estado: string, extra: { dias?: number; validez?: string; resp?: string; wa?: number; rapida?: boolean; cliente?: string; total?: number; motivo?: string } = {}) => {
    const { rows: [o] } = await db.query(
      `INSERT INTO operaciones (tipo, cliente_id, estado, precio_total, fecha_validez, respuesta_cliente, es_venta_rapida, motivo_rechazo,
         created_at, enviado_wa_at)
       VALUES ('estandar',$1,$2,$3,$4,$5,$6,$7, now() - make_interval(days => $8),
         CASE WHEN $9::int IS NULL THEN NULL ELSE now() - make_interval(days => $9::int) END) RETURNING id`,
      [extra.cliente ?? cli, estado, extra.total ?? 1000, extra.validez ?? null, extra.resp ?? null, extra.rapida ?? false,
       extra.motivo ?? null, extra.dias ?? 30, extra.wa ?? null]);
    ids[clave] = o.id;
    return o.id as string;
  };
  const get = async (q = '') => (await (await app.request(`/operaciones/para-recuperar${q}`)).json());
  const mias = (filas: Array<{ id: string; segmento: string; cliente: { id: string } }>) => filas.filter(f => [cli, cli2].includes(f.cliente.id));
  const seg = (filas: Array<{ id: string; segmento: string }>, clave: string) => filas.filter(f => f.id === ids[clave]).map(f => f.segmento);

  beforeAll(async () => {
    ({ db } = await import('../db.js'));
    app = new Hono();
    app.use('*', async (c, next) => { c.set('user' as never, { id: null, rol: 'admin', nombre: 'Test' } as never); await next(); });
    app.route('/operaciones', (await import('../routes/operaciones.js')).default);
    cli = (await db.query(`INSERT INTO clientes (tipo_persona, nombre, apellido, telefono) VALUES ('fisica','Test','ZzRecuperar','3794000000') RETURNING id`)).rows[0].id;
    cli2 = (await db.query(`INSERT INTO clientes (tipo_persona, nombre, apellido) VALUES ('fisica','Test','ZzRecuperar2') RETURNING id`)).rows[0].id;
  }, 30000);

  afterEach(() => {
    vi.unstubAllGlobals();
    for (const [k, v] of [['EVOLUTION_API_URL', evo.url], ['EVOLUTION_API_KEY', evo.key], ['EVOLUTION_INSTANCE', evo.inst]] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });

  afterAll(async () => {
    await db.query(`DELETE FROM interacciones WHERE cliente_id IN ($1,$2)`, [cli, cli2]);
    await db.query(`DELETE FROM oportunidades WHERE cliente_id IN ($1,$2)`, [cli, cli2]);
    await db.query(`DELETE FROM tareas WHERE cliente_id IN ($1,$2) OR operacion_id IN (SELECT id FROM operaciones WHERE cliente_id IN ($1,$2))`, [cli, cli2]);
    await db.query(`DELETE FROM visitas_tecnicas WHERE cliente_id IN ($1,$2)`, [cli, cli2]);
    await db.query(`DELETE FROM operacion_revisiones WHERE operacion_id IN (SELECT id FROM operaciones WHERE cliente_id IN ($1,$2))`, [cli, cli2]);
    await db.query(`DELETE FROM operaciones WHERE cliente_id IN ($1,$2)`, [cli, cli2]);
    await db.query(`DELETE FROM clientes WHERE id IN ($1,$2)`, [cli, cli2]);
  });

  it('clasifica cada presupuesto en un solo segmento y deja afuera lo vendido', async () => {
    await op('interes', 'enviado', { resp: 'mas_tiempo', wa: 20, total: 5000 });
    await op('interes_vencido', 'enviado', { resp: 'consulta', wa: 20, validez: '2020-01-01' });   // interés gana a vencidos
    await op('sinresp', 'enviado', { wa: 10, validez: '2999-01-01', total: 4000 });
    await op('sinresp_reciente', 'enviado', { wa: 3 });                                           // < 7 días: no entra
    await op('vencido', 'enviado', { wa: 3, validez: '2020-01-01', total: 3000 });
    await op('vencido_pres', 'presupuesto', { validez: '2020-01-01', total: 2000 });
    await op('rechazado', 'rechazado', { motivo: 'El precio no me cierra', total: 6000 });
    await op('rechazado2', 'rechazado', { motivo: 'El precio no me cierra', total: 1000 });
    await op('sinenviar', 'presupuesto', { dias: 10, total: 1500 });
    await op('sinenviar_nuevo', 'presupuesto', { dias: 2 });
    await op('aprobado', 'aprobado');
    await op('entregado', 'entregado');
    await op('anulado', 'cancelado');
    await op('rapida', 'presupuesto', { dias: 30, rapida: true });
    await op('vieja', 'presupuesto', { dias: 400 });
    await db.query(`UPDATE operaciones SET es_cambio = true WHERE id = $1`, [await op('cambio', 'presupuesto', { dias: 30 })]);

    const { filas } = await get();
    const m = mias(filas);
    expect(seg(m, 'interes')).toEqual(['con_interes']);
    expect(seg(m, 'interes_vencido')).toEqual(['con_interes']);
    expect(seg(m, 'sinresp')).toEqual(['sin_respuesta']);
    expect(seg(m, 'sinresp_reciente')).toEqual([]);
    expect(seg(m, 'vencido')).toEqual(['vencidos']);
    expect(seg(m, 'vencido_pres')).toEqual(['vencidos']);
    expect(seg(m, 'rechazado')).toEqual(['rechazados']);
    expect(seg(m, 'sinenviar')).toEqual(['sin_enviar']);
    expect(seg(m, 'sinenviar_nuevo')).toEqual([]);
    for (const k of ['aprobado', 'entregado', 'anulado', 'rapida', 'vieja', 'cambio']) expect(seg(m, k)).toEqual([]);
    // una sola vez cada operación
    expect(new Set(m.map(f => f.id)).size).toBe(m.length);
  });

  it('orden: segmento y monto desc; resumen y motivos de rechazo', async () => {
    const { filas, resumen } = await get();
    const m = mias(filas) as Array<{ segmento: string; precio_total: number }>;
    const orden = ['con_interes', 'sin_respuesta', 'vencidos', 'rechazados', 'sin_enviar'];
    const idx = m.map(f => orden.indexOf(f.segmento));
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
    const rech = m.filter(f => f.segmento === 'rechazados').map(f => f.precio_total);
    expect([...rech].sort((a, b) => b - a)).toEqual(rech);
    // El resumen incluye datos ajenos: verificamos que contenga al menos lo nuestro
    expect(resumen.por_segmento.rechazados.cantidad).toBeGreaterThanOrEqual(2);
    expect(resumen.total.cantidad).toBe(filas.length);
    const motivo = resumen.motivos_rechazo.find((x: { motivo: string }) => x.motivo === 'El precio no me cierra');
    expect(motivo.cantidad).toBeGreaterThanOrEqual(2);
    expect(Object.keys(resumen.por_segmento).sort()).toEqual(['con_interes', 'rechazados', 'sin_enviar', 'sin_respuesta', 'vencidos']);
    const solo = await get('?resumen=1');
    expect(solo.filas).toBeUndefined();
    expect(solo.resumen.total.cantidad).toBe(filas.length);
  });

  it('los días se miden por operación, no por cliente', async () => {
    // Otra operación del mismo cliente tiene un contacto de hoy; la de sinresp tiene uno de hace 5 días
    await db.query(`INSERT INTO interacciones (cliente_id, operacion_id, tipo, descripcion) VALUES ($1,$2,'nota','x')`, [cli, ids.vencido]);
    await db.query(`INSERT INTO interacciones (cliente_id, operacion_id, tipo, descripcion, created_at) VALUES ($1,$2,'nota','y', now() - interval '5 days')`, [cli, ids.sinresp]);
    await db.query(`UPDATE clientes SET ultima_interaccion = now() WHERE id = $1`, [cli]);
    const { filas } = await get();
    const f = (k: string) => filas.find((x: { id: string }) => x.id === ids[k]);
    expect(f('sinresp').dias_desde_contacto).toBe(5);
    expect(f('sinresp').dias_desde_envio).toBe(10);
    expect(f('vencido').dias_desde_contacto).toBe(0);
    expect(f('rechazado').dias_desde_contacto).toBeNull();
    expect(f('sinresp').visto).toBe(false);
  });

  it('oportunidad pendiente y recotizar pendiente por operación', async () => {
    await db.query(`INSERT INTO oportunidades (cliente_id, operacion_id_origen, motivo, fecha_recontacto, origen) VALUES ($1,$2,'test','2999-03-01','presupuesto')`, [cli, ids.vencido]);
    await db.query(`INSERT INTO tareas (cliente_id, operacion_id, tipo_accion, descripcion) VALUES ($1,$2,'recotizar','Recotizar test')`, [cli, ids.rechazado]);
    const { filas } = await get();
    const f = (k: string) => filas.find((x: { id: string }) => x.id === ids[k]);
    expect(f('vencido').oportunidad_pendiente).toMatch(/^2999-03-01/);
    expect(f('rechazado').oportunidad_pendiente).toBeNull();
    expect(f('rechazado').recotizar_pendiente).toBe(true);
    expect(f('vencido').recotizar_pendiente).toBe(false);
  });

  it('visitas sin presupuesto y clientes con varios presupuestos', async () => {
    await db.query(`INSERT INTO visitas_tecnicas (numero, cliente_id, estado) VALUES ('VT-ZZREC-1',$1,'relevada')`, [cli]);
    await db.query(`INSERT INTO visitas_tecnicas (numero, cliente_id, estado) VALUES ('VT-ZZREC-2',$1,'pendiente')`, [cli]);
    const { visitas_sin_presupuesto, clientes_multiples, resumen } = await get();
    const vts = visitas_sin_presupuesto.filter((v: { numero: string }) => v.numero.startsWith('VT-ZZREC'));
    expect(vts.map((v: { numero: string }) => v.numero)).toEqual(['VT-ZZREC-1']);
    expect(vts[0].cobrada).toBe(false);
    expect(resumen.visitas_sin_presupuesto).toBe(visitas_sin_presupuesto.length);
    // cli tiene presupuestos pero también ventas (aprobado/entregado): no es "múltiple"
    expect(clientes_multiples.find((x: { id: string }) => x.id === cli)).toBeUndefined();
    await op('m1', 'presupuesto', { cliente: cli2, total: 100 });
    await op('m2', 'rechazado', { cliente: cli2, total: 250 });
    const r = await get();
    const mult = r.clientes_multiples.find((x: { id: string }) => x.id === cli2);
    expect(mult).toMatchObject({ cantidad: 2, monto: 350 });
    expect(r.resumen.clientes_multiples).toBe(r.clientes_multiples.length);
  });

  it('en_riesgo_total cuenta una sola vez lo que está vencido y sin respuesta', async () => {
    const stats = async () => (await (await app.request('/operaciones/ventas-panel')).json()).stats;
    const antes = await stats();
    // vencido Y sin respuesta (cliente sin interacción): antes sumaba su monto dos veces
    await op('ambos', 'enviado', { cliente: cli2, validez: '2020-01-01', wa: 30, total: 7777 });
    await db.query(`UPDATE clientes SET ultima_interaccion = NULL WHERE id = $1`, [cli2]);
    const despues = await stats();
    expect(despues.en_riesgo_total - antes.en_riesgo_total).toBeGreaterThanOrEqual(7777);
    // cli2 también tiene otros presupuestos de prueba "enviado"? solo este: delta exacto salvo los otros (presupuesto/rechazado no cuentan vencido)
    expect(despues.en_riesgo_total - antes.en_riesgo_total).toBeLessThan(7777 * 2);
  });

  it('recontactar: mensaje propuesto con y sin link; sin Evolution falla controlado y no registra nada', async () => {
    await db.query(`INSERT INTO operacion_revisiones (operacion_id, revision, snapshot, contenido_hash, enviada_at) VALUES ($1,1,'{}'::jsonb,'hash-zzrec', now() - interval '10 days')`, [ids.sinresp]);
    const con = await (await app.request(`/operaciones/${ids.sinresp}/recontactar/mensaje`)).json();
    expect(con.con_link).toBe(true);
    expect(con.mensaje).toContain('/p/');
    expect(con.mensaje).toContain('Test');
    expect(con.mensaje).toMatch(/PRO-/);
    const sin = await (await app.request(`/operaciones/${ids.vencido}/recontactar/mensaje`)).json();
    expect(sin.con_link).toBe(false);
    expect(sin.mensaje).not.toContain('/p/');
    expect(sin.mensaje).not.toContain('{{');

    for (const k of ['EVOLUTION_API_URL', 'EVOLUTION_API_KEY', 'EVOLUTION_INSTANCE']) delete process.env[k];
    const before = (await db.query(`SELECT count(*)::int n FROM interacciones WHERE operacion_id = $1 AND tipo='whatsapp'`, [ids.sinresp])).rows[0].n;
    const r = await app.request(`/operaciones/${ids.sinresp}/recontactar`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    expect(r.status).toBe(500);
    const after = (await db.query(`SELECT count(*)::int n FROM interacciones WHERE operacion_id = $1 AND tipo='whatsapp'`, [ids.sinresp])).rows[0].n;
    expect(after).toBe(before);
  });

  it('recontactar: con envío exitoso usa el texto editado y registra la interacción con operacion_id', async () => {
    process.env.EVOLUTION_API_URL = 'http://evo.test'; process.env.EVOLUTION_API_KEY = 'k'; process.env.EVOLUTION_INSTANCE = 'i';
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const r = await app.request(`/operaciones/${ids.sinresp}/recontactar`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mensaje: 'Hola, texto editado' }),
    });
    expect(r.status).toBe(200);
    const enviado = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, { body: string }])[1].body);
    expect(enviado.text).toBe('Hola, texto editado');
    const { rows } = await db.query(`SELECT descripcion FROM interacciones WHERE operacion_id = $1 AND tipo = 'whatsapp'`, [ids.sinresp]);
    expect(rows).toHaveLength(1);
    expect(rows[0].descripcion).toBe('Recontacto de presupuesto PRO-' + (await db.query(`SELECT numero FROM operaciones WHERE id=$1`, [ids.sinresp])).rows[0].numero.replace(/^OP-/, ''));
    expect((await db.query(`SELECT ultima_interaccion FROM clientes WHERE id=$1`, [cli])).rows[0].ultima_interaccion).not.toBeNull();
    // el contacto reciente se ve en la lista, por operación
    const f = (await get()).filas.find((x: { id: string }) => x.id === ids.sinresp);
    expect(f.dias_desde_contacto).toBe(0);
    // mensaje vacío → 400
    expect((await app.request(`/operaciones/${ids.sinresp}/recontactar`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mensaje: '  ' }) })).status).toBe(400);
  });
});
