import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createHmac } from 'node:crypto';
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

// Pagos online con Mercado Pago contra un servidor FALSO de MP (nunca sale a internet).
describe.skipIf(!process.env.DATABASE_URL)('pagos online Mercado Pago', () => {
  let db: typeof import('../db.js')['db'];
  let calcularOpciones: typeof import('../lib/mercadopago.js')['calcularOpciones'];
  let app: Hono;
  let fake: Server;
  const preferencias: Record<string, unknown>[] = [];
  const pagosMP: Record<string, Record<string, unknown>> = {};
  const putsPref: { id: string; body: Record<string, unknown> }[] = [];
  const envPrevio = { ...process.env };
  const extraOps: string[] = [];
  let cli = '', prod = '', opA = '', opB = '', tokA = '';
  let empresaPrevia: Record<string, unknown> | null = null;
  const SECRETO = 'secreto-test';

  const firmar = (id: string, reqId = 'req-1', ts = '1700000000') => ({
    'x-signature': `ts=${ts},v1=${createHmac('sha256', SECRETO).update(`id:${id.toLowerCase()};request-id:${reqId};ts:${ts};`).digest('hex')}`,
    'x-request-id': reqId,
  });
  const webhook = (id: string, headers: Record<string, string> = firmar(id)) =>
    app.request(`/pub/mp/webhook?data.id=${id}&type=payment`, { method: 'POST', headers, body: '{}' });
  const post = (url: string, body: unknown) => app.request(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const recibosDe = async (op: string) => (await db.query(
    `SELECT * FROM recibos WHERE operacion_id = $1 AND estado = 'emitido' ORDER BY created_at`, [op])).rows;
  const pagoRow = async (id: string) => (await db.query(`SELECT * FROM pagos_online WHERE id = $1`, [id])).rows[0];
  const pagoDeTipo = async (op: string, tipo: string) => (await db.query(
    `SELECT * FROM pagos_online WHERE operacion_id = $1 AND tipo = $2 ORDER BY created_at DESC LIMIT 1`, [op, tipo])).rows[0];
  const configurar = (habilitado: boolean) => db.query(
    `UPDATE empresa SET mp_habilitado = $1, mp_sena_pct = 50, mp_cuotas_max = 3, mp_enviar_recibo = false
     WHERE id = (SELECT id FROM empresa ORDER BY updated_at DESC LIMIT 1)`, [habilitado]);
  const reciboDirecto = async (op: string, monto: number, n: number) => db.query(
    `INSERT INTO recibos (numero, cliente_id, operacion_id, monto_total, monto_lista, forma_pago)
     VALUES ($1,$2,$3,$4,$4,'Contado') RETURNING id`, [`REC-TEST-MP-${n}`, cli, op, monto]);

  beforeAll(async () => {
    // Servidor falso de Mercado Pago
    const mp = new Hono();
    mp.post('/checkout/preferences', async (c) => {
      preferencias.push(await c.req.json());
      return c.json({ id: `pref-${preferencias.length}`, init_point: 'https://mp.test/prod', sandbox_init_point: 'https://mp.test/sandbox' });
    });
    mp.put('/checkout/preferences/:id', async (c) => {
      putsPref.push({ id: c.req.param('id'), body: await c.req.json() });
      return c.json({ id: c.req.param('id') });
    });
    mp.get('/v1/payments/:id', (c) => {
      const p = pagosMP[c.req.param('id')];
      return p ? c.json(p) : c.json({ message: 'not found' }, 404);
    });
    await new Promise<void>(res => { fake = serve({ fetch: mp.fetch, port: 0, hostname: '127.0.0.1' }, () => res()) as unknown as Server; });
    process.env.MP_API_URL = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
    process.env.MP_ACCESS_TOKEN = 'TEST-x';
    process.env.MP_WEBHOOK_SECRET = SECRETO;
    process.env.APP_URL = 'https://app.test';

    ({ db } = await import('../db.js'));
    ({ calcularOpciones } = await import('../lib/mercadopago.js'));
    app = new Hono();
    app.use('*', async (c, next) => { c.set('user' as never, { id: null, rol: 'admin', nombre: 'Test' } as never); await next(); });
    app.route('/pub', (await import('../routes/pub.js')).default);
    app.route('/notificaciones', (await import('../routes/notificaciones.js')).default);
    app.route('/mercadopago', (await import('../routes/mercadopago.js')).default);

    ({ rows: [empresaPrevia] } = await db.query(
      `SELECT id, mp_habilitado, mp_sena_pct, mp_cuotas_max, mp_enviar_recibo FROM empresa ORDER BY updated_at DESC LIMIT 1`));
    await configurar(true);

    cli = (await db.query(`INSERT INTO clientes (tipo_persona, nombre, apellido) VALUES ('fisica','Test','ZzMercadoPago') RETURNING id`)).rows[0].id;
    prod = (await db.query(`INSERT INTO catalogo_productos (nombre, tipo, stock_inicial, precio_base, codigo)
      VALUES ('Ventana test MP','estandar',5,100000,'ZZ-MP-1') RETURNING id`)).rows[0].id;
    const op = async () => (await db.query(
      `INSERT INTO operaciones (tipo, cliente_id, estado, fecha_validez, precio_total) VALUES ('estandar',$1,'aprobado',CURRENT_DATE,100000) RETURNING id`, [cli])).rows[0].id as string;
    opA = await op(); opB = await op();
    await db.query(`INSERT INTO operacion_items (operacion_id, descripcion, cantidad, precio_unitario, tipo_item, producto_id)
      VALUES ($1,'Ventana',2,50000,'estandar',$2)`, [opA, prod]);
    tokA = (await db.query(
      `INSERT INTO operacion_revisiones (operacion_id, revision, snapshot, contenido_hash) VALUES ($1,1,'{}'::jsonb,'x') RETURNING token`, [opA])).rows[0].token;
  }, 30000);

  afterAll(async () => {
    await new Promise(r => setTimeout(r, 300)); // actividad_log se escribe sin esperar
    const ops = [opA, opB, ...extraOps];
    const { rows: recs } = await db.query(`SELECT id FROM recibos WHERE cliente_id = $1`, [cli]);
    await db.query(`DELETE FROM actividad_log WHERE entidad_id = ANY($1::uuid[])`, [recs.map(r => r.id)]);
    await db.query(`DELETE FROM pagos_online WHERE operacion_id = ANY($1::uuid[])`, [ops]);
    await db.query(`DELETE FROM tareas WHERE ambito = 'interna' AND descripcion LIKE 'MUY IMPORTANTE · Mercado Pago%' AND created_at > now() - interval '1 hour'
                      AND (descripcion LIKE '%' || (SELECT numero FROM operaciones WHERE id = $1) || '%')`, [opA]);
    await db.query(`DELETE FROM tareas WHERE ambito = 'interna' AND created_at > now() - interval '1 hour'
                      AND EXISTS (SELECT 1 FROM operaciones o WHERE o.id = ANY($1::uuid[]) AND tareas.descripcion LIKE '%' || o.numero || '%')`, [extraOps]);
    await db.query(`DELETE FROM tareas WHERE cliente_id = $1`, [cli]);
    await db.query(`DELETE FROM stock_movimientos WHERE producto_id = $1`, [prod]);
    await db.query(`DELETE FROM recibos WHERE cliente_id = $1`, [cli]);
    await db.query(`DELETE FROM operaciones WHERE cliente_id = $1`, [cli]);
    await db.query(`DELETE FROM catalogo_productos WHERE id = $1`, [prod]);
    await db.query(`DELETE FROM clientes WHERE id = $1`, [cli]);
    if (empresaPrevia) {
      await db.query(`UPDATE empresa SET mp_habilitado=$2, mp_sena_pct=$3, mp_cuotas_max=$4, mp_enviar_recibo=$5 WHERE id=$1`,
        [empresaPrevia.id, empresaPrevia.mp_habilitado, empresaPrevia.mp_sena_pct, empresaPrevia.mp_cuotas_max, empresaPrevia.mp_enviar_recibo]);
    }
    await new Promise(r => fake.close(() => r(null)));
    for (const k of ['MP_API_URL', 'MP_ACCESS_TOKEN', 'MP_WEBHOOK_SECRET', 'APP_URL']) {
      if (envPrevio[k] === undefined) delete process.env[k]; else process.env[k] = envPrevio[k];
    }
  });

  it('calcularOpciones: seña 50 % sin cobros, y baja o desaparece con cobros previos', async () => {
    let o = await calcularOpciones(opB);
    expect(o).toMatchObject({ saldo: 100000, cobrado: 0, sena_pct: 50, sena_monto: 50000, total_monto: 100000, cuotas_max: 3 });
    await reciboDirecto(opB, 30000, 1);
    o = await calcularOpciones(opB);
    expect(o).toMatchObject({ saldo: 70000, cobrado: 30000, sena_monto: 20000, total_monto: 70000 });
    await reciboDirecto(opB, 40000, 2);
    o = await calcularOpciones(opB);
    expect(o).toMatchObject({ saldo: 30000, cobrado: 70000, sena_monto: null, total_monto: 30000 });
  });

  it('GET público: pago_online con las opciones y sin pagos', async () => {
    const res = await app.request(`/pub/presupuesto/${tokA}`);
    expect(res.status).toBe(200);
    const b = await res.json() as { pago_online: Record<string, unknown> };
    expect(b.pago_online).toMatchObject({
      disponible: true, saldo: 100000, en_verificacion: 0, disponible_monto: 100000, cuotas_max: 3, pagos: [],
      medios: { mercadopago: { habilitado: true, sena: { monto: 50000 }, total: { monto: 100000 } }, transferencia: null },
    });
  });

  it('POST /pagar usa el monto del servidor (ignora el del cliente) y devuelve la URL de la preferencia', async () => {
    const res = await post(`/pub/presupuesto/${tokA}/pagar`, { tipo: 'sena', monto: 1, monto_total: 1 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: 'https://mp.test/sandbox' });
    const pago = await pagoDeTipo(opA, 'sena');
    expect(Number(pago.monto)).toBe(50000);
    expect(pago.estado).toBe('pendiente');
    expect(pago.mp_preference_id).toBe('pref-1');
    const pref = preferencias[0] as { items: { unit_price: number; currency_id: string }[]; external_reference: string; back_urls: { success: string }; payment_methods: { installments: number }; notification_url: string };
    expect(pref.items[0]).toMatchObject({ unit_price: 50000, currency_id: 'ARS' });
    expect(pref.external_reference).toBe(pago.id);
    expect(pref.back_urls.success).toBe(`https://app.test/p/${tokA}?pago=ok`);
    expect(pref.notification_url).toBe('https://app.test/api/pub/mp/webhook');
    expect(pref.payment_methods.installments).toBe(3);

    expect((await post(`/pub/presupuesto/${tokA}/pagar`, { tipo: 'otro' })).status).toBe(400);
    const tot = await post(`/pub/presupuesto/${tokA}/pagar`, { tipo: 'total' });
    expect(tot.status).toBe(200);
    expect(Number((await pagoDeTipo(opA, 'total')).monto)).toBe(100000);
  });

  it('webhook con firma inválida o ausente: 401 y no toca nada', async () => {
    const pago = await pagoDeTipo(opA, 'sena');
    pagosMP['9001'] = { id: 9001, status: 'approved', external_reference: pago.id, transaction_amount: 50000 };
    expect((await webhook('9001', { 'x-signature': 'ts=1,v1=deadbeef', 'x-request-id': 'req-1' })).status).toBe(401);
    expect((await webhook('9001', {})).status).toBe(401);
    expect((await recibosDe(opA)).length).toBe(0);
  });

  it('webhook válido + pago approved: crea el recibo, baja el saldo, reserva stock y avisa; reenviar no duplica', async () => {
    const pago = await pagoDeTipo(opA, 'sena');
    pagosMP['9001'] = {
      id: 9001, status: 'approved', status_detail: 'accredited', external_reference: pago.id,
      transaction_amount: 50000, installments: 3, payment_type_id: 'credit_card', payment_method_id: 'visa',
      transaction_details: { net_received_amount: 47000 },
      fee_details: [{ type: 'mercadopago_fee', amount: 2500, fee_payer: 'collector' }, { type: 'financing_fee', amount: 500, fee_payer: 'collector' }],
    };
    expect((await webhook('9001')).status).toBe(200);
    expect((await webhook('9001')).status).toBe(200);
    await Promise.all([webhook('9001'), webhook('9001')]);

    const recs = await recibosDe(opA);
    expect(recs.length).toBe(1);
    expect(recs[0]).toMatchObject({ forma_pago: 'Mercado Pago', referencia_pago: '9001' });
    expect(Number(recs[0].monto_total)).toBe(50000);
    expect(Number((await db.query(`SELECT saldo FROM operacion_cobranza WHERE operacion_id = $1`, [opA])).rows[0].saldo)).toBe(50000);
    expect(Number((await db.query(
      `SELECT COALESCE(-SUM(cantidad),0) r FROM stock_movimientos WHERE operacion_id=$1 AND tipo='reserva'`, [opA])).rows[0].r)).toBe(2);

    const p = await pagoRow(pago.id);
    expect(p).toMatchObject({ estado: 'aprobado', mp_payment_id: '9001', mp_status: 'approved', recibo_id: recs[0].id, notif_leida: false, cuotas: 3 });
    expect(Number(p.monto_neto)).toBe(47000);
    expect(Number(p.comision)).toBe(3000);
    expect(p.aprobado_at).not.toBeNull();

    const notis = await (await app.request('/notificaciones')).json() as { tipo: string; id: string; data: { estado: string; recibo_numero: string } }[];
    const n = notis.find(x => x.tipo === 'pago_online' && x.id === pago.id);
    expect(n?.data).toMatchObject({ estado: 'aprobado', recibo_numero: recs[0].numero });
    expect((await app.request('/notificaciones/vista', { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tipo: 'pago_online', id: pago.id }) })).status).toBe(200);
    expect((await pagoRow(pago.id)).notif_leida).toBe(true);
  });

  it('pago-confirmar: solo acepta pagos de esa operación', async () => {
    const otro = await pagoDeTipo(opA, 'total');
    pagosMP['9002'] = { id: 9002, status: 'approved', external_reference: otro.id, transaction_amount: 100000 };
    // El token de opA confirma un pago de opA: ok. Con el pago de otra operación: 404 y sin efecto.
    const { rows: [pB] } = await db.query(
      `INSERT INTO pagos_online (operacion_id, tipo, monto) VALUES ($1,'total',30000) RETURNING id`, [opB]);
    pagosMP['9003'] = { id: 9003, status: 'approved', external_reference: pB.id, transaction_amount: 30000 };
    expect((await post(`/pub/presupuesto/${tokA}/pago-confirmar`, { payment_id: '9003' })).status).toBe(404);
    expect((await pagoRow(pB.id)).estado).toBe('pendiente');
    expect((await post(`/pub/presupuesto/${tokA}/pago-confirmar`, { payment_id: 'abc' })).status).toBe(400);
  });

  it('pago rejected: queda rechazado y no genera recibo', async () => {
    const pago = await pagoDeTipo(opA, 'total');
    pagosMP['9004'] = { id: 9004, status: 'rejected', status_detail: 'cc_rejected_insufficient_amount', external_reference: pago.id, transaction_amount: 100000 };
    const res = await post(`/pub/presupuesto/${tokA}/pago-confirmar`, { payment_id: '9004' });
    expect(await res.json()).toEqual({ estado: 'rechazado' });
    const p = await pagoRow(pago.id);
    expect(p).toMatchObject({ estado: 'rechazado', recibo_id: null, mp_status_detail: 'cc_rejected_insufficient_amount' });
    expect((await recibosDe(opA)).length).toBe(1);
  });

  it('aprobado que pasa a refunded: reembolsado + tarea interna alta; el recibo queda intacto', async () => {
    const pago = await pagoDeTipo(opA, 'sena');
    pagosMP['9001'] = { ...pagosMP['9001'], status: 'refunded' };
    expect((await webhook('9001')).status).toBe(200);
    const p = await pagoRow(pago.id);
    expect(p).toMatchObject({ estado: 'reembolsado', notif_leida: false });
    const rec = (await recibosDe(opA));
    expect(rec.length).toBe(1);
    expect(rec[0].estado).toBe('emitido');
    const { rows: tareas } = await db.query(
      `SELECT prioridad, descripcion FROM tareas WHERE ambito='interna' AND descripcion LIKE 'MUY IMPORTANTE · Mercado Pago devolvió%' AND descripcion LIKE '%' || (SELECT numero FROM operaciones WHERE id=$1) || '%'`, [opA]);
    expect(tareas.length).toBe(1);
    expect(tareas[0].prioridad).toBe('alta');
    await webhook('9001'); // repetido: no duplica la tarea
    expect((await db.query(
      `SELECT count(*)::int c FROM tareas WHERE ambito='interna' AND descripcion LIKE 'MUY IMPORTANTE · Mercado Pago devolvió%' AND descripcion LIKE '%' || (SELECT numero FROM operaciones WHERE id=$1) || '%'`, [opA])).rows[0].c).toBe(1);
  });

  it('deshabilitado: GET devuelve pago_online null y POST /pagar responde 503', async () => {
    await configurar(false);
    const b = await (await app.request(`/pub/presupuesto/${tokA}`)).json() as { pago_online: unknown };
    expect(b.pago_online).toBeNull();
    const res = await post(`/pub/presupuesto/${tokA}/pagar`, { tipo: 'sena' });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'El pago online no está disponible' });
    await configurar(true);
  });

  it('sin credenciales: pago_online null y 503', async () => {
    const t = process.env.MP_ACCESS_TOKEN;
    delete process.env.MP_ACCESS_TOKEN;
    try {
      expect(((await (await app.request(`/pub/presupuesto/${tokA}`)).json()) as { pago_online: unknown }).pago_online).toBeNull();
      expect((await post(`/pub/presupuesto/${tokA}/pagar`, { tipo: 'sena' })).status).toBe(503);
    } finally { process.env.MP_ACCESS_TOKEN = t; }
  });

  it('config: GET informa credenciales sin exponer el token y PUT valida', async () => {
    const res = await app.request('/mercadopago/config');
    const b = await res.json() as Record<string, unknown>;
    expect(b.credenciales).toEqual({ configuradas: true, modo: 'prueba', webhook_secret: true });
    expect(JSON.stringify(b)).not.toContain('TEST-x');
    const mal = await app.request('/mercadopago/config', { method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ habilitado: true, sena_pct: 0, cuotas_max: 3, enviar_recibo_whatsapp: true }) });
    expect(mal.status).toBe(400);
  });

  const nuevaOp = async () => {
    const id = (await db.query(
      `INSERT INTO operaciones (tipo, cliente_id, estado, fecha_validez, precio_total) VALUES ('estandar',$1,'aprobado',CURRENT_DATE,100000) RETURNING id`, [cli])).rows[0].id as string;
    extraOps.push(id);
    const tok = (await db.query(
      `INSERT INTO operacion_revisiones (operacion_id, revision, snapshot, contenido_hash) VALUES ($1,1,'{}'::jsonb,'x') RETURNING token`, [id])).rows[0].token as string;
    return { id, tok };
  };
  const tareasDe = async (op: string, like: string) => (await db.query(
    `SELECT count(*)::int c FROM tareas WHERE ambito='interna' AND descripcion LIKE $2 AND descripcion LIKE '%' || (SELECT numero FROM operaciones WHERE id=$1) || '%'`, [op, like])).rows[0].c as number;

  it('sin MP_WEBHOOK_SECRET: pago_online null, POST /pagar 503 y PUT config habilitado 409', async () => {
    const sec = process.env.MP_WEBHOOK_SECRET;
    delete process.env.MP_WEBHOOK_SECRET;
    try {
      expect(((await (await app.request(`/pub/presupuesto/${tokA}`)).json()) as { pago_online: unknown }).pago_online).toBeNull();
      expect((await post(`/pub/presupuesto/${tokA}/pagar`, { tipo: 'sena' })).status).toBe(503);
      const put = await app.request('/mercadopago/config', { method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ habilitado: true, sena_pct: 50, cuotas_max: 3, enviar_recibo_whatsapp: false }) });
      expect(put.status).toBe(409);
    } finally { process.env.MP_WEBHOOK_SECRET = sec; }
  });

  it('dos POST /pagar total seguidos: misma URL y un solo pago pendiente', async () => {
    const { id, tok } = await nuevaOp();
    const r1 = await post(`/pub/presupuesto/${tok}/pagar`, { tipo: 'total' });
    const r2 = await post(`/pub/presupuesto/${tok}/pagar`, { tipo: 'total' });
    expect(r1.status).toBe(200); expect(r2.status).toBe(200);
    expect(await r2.json()).toEqual(await r1.json());
    const { rows } = await db.query(`SELECT estado, mp_url FROM pagos_online WHERE operacion_id = $1`, [id]);
    expect(rows.length).toBe(1);
    expect(rows[0].estado).toBe('pendiente');
    // Simultáneos: tampoco se duplica
    const n = await nuevaOp();
    await Promise.all([1, 2, 3].map(() => post(`/pub/presupuesto/${n.tok}/pagar`, { tipo: 'total' })));
    expect((await db.query(`SELECT count(*)::int c FROM pagos_online WHERE operacion_id = $1`, [n.id])).rows[0].c).toBe(1);
  });

  it('pago aprobado mayor al saldo: crea el recibo, marca el excedente y deja una sola tarea aunque se reenvíe', async () => {
    const { id, tok } = await nuevaOp();
    await post(`/pub/presupuesto/${tok}/pagar`, { tipo: 'total' });
    const pago = await pagoDeTipo(id, 'total');
    pagosMP['9101'] = { id: 9101, status: 'approved', external_reference: pago.id, transaction_amount: 120000 };
    expect((await webhook('9101')).status).toBe(200);
    expect((await webhook('9101')).status).toBe(200);
    const recs = await recibosDe(id);
    expect(recs.length).toBe(1);
    expect(Number(recs[0].monto_total)).toBe(120000);
    const pr = await pagoRow(pago.id);
    expect(Number(pr.datos.excedente)).toBe(20000);
    expect(await tareasDe(id, 'MUY IMPORTANTE · Pago online de%excede el saldo%')).toBe(1);
  });

  it('cobro doble reenviado dos veces: una sola tarea', async () => {
    const { id, tok } = await nuevaOp();
    await post(`/pub/presupuesto/${tok}/pagar`, { tipo: 'total' });
    const pago = await pagoDeTipo(id, 'total');
    pagosMP['9111'] = { id: 9111, status: 'approved', external_reference: pago.id, transaction_amount: 100000 };
    pagosMP['9112'] = { id: 9112, status: 'approved', external_reference: pago.id, transaction_amount: 100000 };
    await webhook('9111');
    await webhook('9112');
    await webhook('9112');
    expect((await recibosDe(id)).length).toBe(1);
    expect(await tareasDe(id, 'MUY IMPORTANTE · Mercado Pago cobró dos veces%')).toBe(1);
  });

  it('POST /pagar reutiliza un pendiente de hace 2 h con el mismo monto (la preferencia dura 48 h)', async () => {
    const { id, tok } = await nuevaOp();
    const r1 = await post(`/pub/presupuesto/${tok}/pagar`, { tipo: 'total' });
    await db.query(`UPDATE pagos_online SET created_at = now() - interval '2 hours' WHERE operacion_id = $1`, [id]);
    const r2 = await post(`/pub/presupuesto/${tok}/pagar`, { tipo: 'total' });
    expect(await r2.json()).toEqual(await r1.json());
    expect((await db.query(`SELECT count(*)::int c FROM pagos_online WHERE operacion_id = $1`, [id])).rows[0].c).toBe(1);
    // Pasadas las 48 h ya no se reutiliza
    await db.query(`UPDATE pagos_online SET created_at = now() - interval '49 hours' WHERE operacion_id = $1`, [id]);
    await post(`/pub/presupuesto/${tok}/pagar`, { tipo: 'total' });
    expect((await db.query(`SELECT count(*)::int c FROM pagos_online WHERE operacion_id = $1`, [id])).rows[0].c).toBe(2);
  });

  it('POST /pagar con monto distinto: vence la preferencia anterior en MP, la cancela y crea una nueva', async () => {
    const { id, tok } = await nuevaOp();
    expect((await post(`/pub/presupuesto/${tok}/pagar`, { tipo: 'total' })).status).toBe(200);
    const vieja = await pagoDeTipo(id, 'total');
    await reciboDirecto(id, 30000, 900 + extraOps.length); // el saldo baja a 70000
    putsPref.length = 0;
    const r = await post(`/pub/presupuesto/${tok}/pagar`, { tipo: 'total' });
    expect(r.status).toBe(200);
    expect(putsPref.map(p => p.id)).toEqual([vieja.mp_preference_id]);
    expect(putsPref[0].body).toMatchObject({ expires: true });
    expect(typeof putsPref[0].body.expiration_date_to).toBe('string');
    expect((await pagoRow(vieja.id)).estado).toBe('cancelado');
    const { rows } = await db.query(`SELECT monto, estado FROM pagos_online WHERE operacion_id = $1 AND estado = 'pendiente'`, [id]);
    expect(rows.length).toBe(1);
    expect(Number(rows[0].monto)).toBe(70000);
  });

  it('12 POST /pagar en paralelo sobre operaciones distintas terminan todos (sin agotar el pool)', async () => {
    const ops = [];
    for (let i = 0; i < 12; i++) ops.push(await nuevaOp());
    const res = await Promise.all(ops.map(o => post(`/pub/presupuesto/${o.tok}/pagar`, { tipo: 'sena' })));
    expect(res.map(r => r.status)).toEqual(Array(12).fill(200));
  }, 20000);
});
