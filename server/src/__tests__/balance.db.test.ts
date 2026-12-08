import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Hono } from 'hono';

// Balance anual (2026-12): datos propios en 2099 (y 2098 para comparar) para no chocar con la base local.
// También cubre el bug "rechazado cuenta como vendido" en /informes/resumen y /dashboard/resumen.
describe.skipIf(!process.env.DATABASE_URL)('balance anual', () => {
  let db: typeof import('../db.js')['db'];
  let lib: typeof import('../lib/informes.js');
  let app: Hono;
  let cliA = '', cliB = '';
  let opAprob = '', opEntregado = '';
  let n = 0;
  const ids: string[] = [];   // clientes a borrar
  const MARCA = 'ZzBalanceTest';

  const op = async (cli: string, estado: string, total: number, creada: string, extra: { vr?: boolean; validez?: string } = {}) =>
    (await db.query(
      `INSERT INTO operaciones (tipo, cliente_id, estado, precio_total, created_at, es_venta_rapida, fecha_validez)
       VALUES ('estandar',$1,$2,$3,$4,$5,$6) RETURNING id`,
      [cli, estado, total, creada, extra.vr ?? false, extra.validez ?? null])).rows[0].id as string;
  const recibo = async (opId: string, monto: number, forma: string, fecha: string, estado = 'emitido') =>
    db.query(`INSERT INTO recibos (numero, cliente_id, operacion_id, monto_total, monto_lista, forma_pago, fecha, estado)
              VALUES ($1,$2,$3,$4,$4,$5,$6,$7)`,
      [`REC-TEST-BAL-${++n}`, cliA, opId, monto, forma, fecha, estado]);

  beforeAll(async () => {
    ({ db } = await import('../db.js'));
    lib = await import('../lib/informes.js');
    app = new Hono();
    app.use('*', async (c, next) => { c.set('user' as never, { id: null, rol: 'admin', nombre: 'Test' } as never); await next(); });
    app.route('/informes', (await import('../routes/informes.js')).default);
    app.route('/dashboard', (await import('../routes/dashboard.js')).default);
    app.route('/clientes', (await import('../routes/clientes.js')).default);

    const cli = async (nombre: string, creado: string) => (await db.query(
      `INSERT INTO clientes (tipo_persona, nombre, apellido, created_at) VALUES ('fisica',$1,$2,$3) RETURNING id`,
      [nombre, MARCA, creado])).rows[0].id as string;
    cliA = await cli('A', '2099-03-10 12:00-03');
    cliB = await cli('B', '2099-03-11 12:00-03');
    ids.push(cliA, cliB);
    // Importación masiva: 501 altas el mismo día de mayo
    await db.query(
      `INSERT INTO clientes (tipo_persona, nombre, apellido, created_at)
       SELECT 'fisica', 'imp'||g, $1, '2099-05-10 12:00-03' FROM generate_series(1,501) g`, [MARCA]);

    opAprob = await op(cliA, 'aprobado', 1000, '2099-03-15 12:00-03');
    await op(cliA, 'rechazado', 500, '2099-03-15 12:00-03');
    await op(cliA, 'presupuesto', 200, '2099-03-16 12:00-03', { validez: '2000-01-01' });
    opEntregado = await op(cliB, 'entregado', 3000, '2099-04-01 12:00-03');
    await op(cliB, 'cancelado', 800, '2099-04-02 12:00-03');
    await op(cliB, 'entregado', 400, '2099-04-03 12:00-03', { vr: true });
    await op(cliA, 'aprobado', 700, '2098-06-15 12:00-03');

    await recibo(opAprob, 400, 'Efectivo', '2099-03-20');
    await recibo(opAprob, 100, 'Saldo a favor', '2099-03-21');
    await recibo(opAprob, 999, 'Efectivo', '2099-03-22', 'anulado');
  }, 60000);

  afterAll(async () => {
    const cl = `(SELECT id FROM clientes WHERE apellido = '${MARCA}')`;
    await db.query(`DELETE FROM recibos WHERE cliente_id IN ${cl}`);
    await db.query(`DELETE FROM tareas WHERE cliente_id IN ${cl} OR operacion_id IN (SELECT id FROM operaciones WHERE cliente_id IN ${cl})`);
    await db.query(`DELETE FROM operaciones WHERE cliente_id IN ${cl}`);
    await db.query(`DELETE FROM clientes WHERE apellido = '${MARCA}'`);
  });

  it('ESTADOS_VENDIDOS no incluye rechazado, cancelado ni pendientes', () => {
    expect([...lib.ESTADOS_VENDIDOS]).toEqual(['aprobado', 'en_produccion', 'listo', 'instalado', 'entregado']);
    expect(lib.SQL_ESTADOS_VENDIDOS).not.toContain('rechazado');
  });

  it('rechazado NO cuenta como vendido; conversión y funnel', async () => {
    const b = await lib.obtenerBalance(2099, '2026-12-07');
    const p = b.actual.presupuestos;
    expect(p.emitidos).toBe(5);              // aprobado, rechazado, presupuesto, entregado, cancelado (la VR va aparte)
    expect(p.vendidos).toBe(2);
    expect(p.vendidos_monto).toBe(4000);
    expect(p.rechazados).toBe(1);
    expect(p.anulados).toBe(1);
    expect(p.pendientes).toBe(1);
    expect(p.pendientes_vencidos).toBe(1);
    expect(p.en_curso).toBe(1);
    expect(p.entregados).toBe(1);
    expect(p.conversion_cant_pct).toBe(40);
    expect(p.ticket_promedio).toBe(2000);
    expect(b.actual.venta_rapida).toEqual({ cant: 1, monto: 400 });
    expect(b.actual.ventas_total).toBe(4400);
  });

  it('siempre 12 meses, también en un año sin datos; año anterior comparable', async () => {
    const b = await lib.obtenerBalance(2099, '2026-12-07');
    expect(b.actual.meses.map(m => m.mes)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(b.anterior.anio).toBe(2098);
    expect(b.anterior.tiene_datos).toBe(true);
    expect(b.anterior.presupuestos.vendidos_monto).toBe(700);
    const vacio = await lib.balanceDeAnio(2097, '2026-12-07');
    expect(vacio.meses).toHaveLength(12);
    expect(vacio.tiene_datos).toBe(false);
    expect(vacio.presupuestos.conversion_cant_pct).toBe(0);
  });

  it('cobrado por mes y por medio excluye saldo a favor y recibos anulados', async () => {
    const { actual } = await lib.obtenerBalance(2099, '2026-12-07');
    expect(actual.cobrado.total).toBe(400);
    expect(actual.meses[2].cobrado).toBe(400);
    expect(actual.cobrado.por_medio).toEqual([{ forma_pago: 'Efectivo', monto: 400 }]);
  });

  it('saldo pendiente de cobro hoy (cobranza incluye el saldo a favor como pagado)', async () => {
    const { actual } = await lib.obtenerBalance(2099, '2026-12-07');
    // aprobado 1000 − 500 recibos emitidos = 500; entregado 3000; venta rápida 400
    expect(actual.pendiente_cobro).toEqual({ cant: 3, monto: 3900 });
  });

  it('entregas: monto por operación, una sola vez aunque tenga dos remitos', async () => {
    for (const f of ['2099-04-10', '2099-04-12']) {
      await db.query(`INSERT INTO remitos (numero, cliente_id, operacion_id, estado, fecha_entrega_real) VALUES ($1,$2,$3,'entregado',$4)`,
        [`R-TEST-BAL-${++n}`, cliB, opEntregado, f]);
    }
    try {
      const { actual } = await lib.obtenerBalance(2099, '2026-12-07');
      expect(actual.entregas.remitos).toBe(2);
      expect(actual.entregas.operaciones_monto).toBe(3000);
    } finally {
      await db.query(`DELETE FROM remitos WHERE operacion_id = $1`, [opEntregado]);
    }
  });

  it('clientes nuevos vs importados; compraron', async () => {
    const { actual } = await lib.obtenerBalance(2099, '2026-12-07');
    expect(actual.clientes.nuevos).toBe(2);
    expect(actual.clientes.importados).toBe(501);
    expect(actual.clientes.dias_importacion).toEqual([{ fecha: '2099-05-10', cant: 501 }]);
    expect(actual.meses[4].nuevos).toBe(0);
    expect(actual.meses[4].importados).toBe(501);
    expect(actual.clientes.compraron).toBe(2);
    expect(actual.clientes.nuevos_que_compraron).toBe(2);
    expect(actual.top_clientes[0].monto).toBe(3400); // B: 3000 + VR 400
  });

  it('GET /informes/balance valida el año', async () => {
    expect((await app.request('/informes/balance?anio=1999')).status).toBe(422);
    expect((await app.request('/informes/balance?anio=abc')).status).toBe(422);
    const r = await app.request('/informes/balance?anio=2099');
    expect(r.status).toBe(200);
    expect((await r.json()).actual.meses).toHaveLength(12);
    expect((await app.request('/informes/balance')).status).toBe(200);
  });

  it('bug: /informes/resumen no cuenta rechazado como aprobado', async () => {
    const r = await app.request('/informes/resumen?desde=2099-01-01&hasta=2099-12-31');
    expect(r.status).toBe(200);
    const c = (await r.json()).comercial;
    expect(c.total_generados).toBe(6);   // incluye la venta rápida
    expect(c.aprobados).toBe(3);          // aprobado + entregado + VR entregada
    expect(c.rechazados).toBe(1);
    expect(c.cancelados).toBe(1);
  });

  it('bug: /dashboard/resumen ventas_mes no suma rechazados', async () => {
    const leer = async () => (await (await app.request('/dashboard/resumen')).json()).stats.ventas_mes as number;
    const antes = await leer();
    await op(cliA, 'rechazado', 123, new Date().toISOString());
    expect(await leer()).toBe(antes);
    await op(cliA, 'aprobado', 123, new Date().toISOString());
    expect(await leer()).toBe(antes + 1);
  });

  it('bug: la ficha del cliente (panel) no suma operaciones rechazadas', async () => {
    const nuevo = (await db.query(
      `INSERT INTO clientes (tipo_persona, nombre, apellido) VALUES ('fisica','Rech',$1) RETURNING id`, [MARCA])).rows[0].id as string;
    ids.push(nuevo);
    await op(nuevo, 'rechazado', 900, '2099-06-01 12:00-03');
    const leer = async () => {
      const r = await app.request(`/clientes/panel?search=${MARCA}`);
      expect(r.status).toBe(200);
      const f = ((await r.json()).clientes as Record<string, unknown>[]).find(x => x.id === nuevo)!;
      return { n: Number(f.operaciones_count), v: Number(f.valor_total_historico) };
    };
    expect(await leer()).toEqual({ n: 0, v: 0 });
    await op(nuevo, 'aprobado', 100, '2099-06-02 12:00-03');
    expect(await leer()).toEqual({ n: 1, v: 100 });
  });
});
