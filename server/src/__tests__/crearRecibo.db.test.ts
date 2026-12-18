import { describe, it, expect, beforeAll, afterAll } from 'vitest';

// crearRecibo() corre sin Context ni usuario (webhook de pagos): userId null, dentro de la transacción del llamador.
describe.skipIf(!process.env.DATABASE_URL)('crearRecibo (lib, sin request)', () => {
  let db: typeof import('../db.js')['db'];
  let lib: typeof import('../lib/recibos.js');
  let cli = '', prod = '', op = '';

  const crear = async (body: Record<string, unknown>) => {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const r = await lib.crearRecibo(client, { cliente_id: cli, operacion_id: op, items: [], descuento_pct: 0, monto_lista: 0, monto_descuento: 0, bonificacion_presupuesto_monto: 0, ...body } as never, { userId: null });
      await client.query('COMMIT');
      return r;
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally { client.release(); }
  };

  beforeAll(async () => {
    ({ db } = await import('../db.js'));
    lib = await import('../lib/recibos.js');
    cli = (await db.query(`INSERT INTO clientes (tipo_persona, nombre, apellido) VALUES ('fisica','Test','ZzCrearRecibo') RETURNING id`)).rows[0].id;
    prod = (await db.query(`INSERT INTO catalogo_productos (nombre, tipo, stock_inicial, precio_base, codigo)
      VALUES ('Ventana test crearRecibo','estandar',3,1000,'ZZ-CR-1') RETURNING id`)).rows[0].id;
    op = (await db.query(`INSERT INTO operaciones (tipo, cliente_id, estado, precio_total, fecha_validez)
      VALUES ('estandar',$1,'aprobado',2000,CURRENT_DATE) RETURNING id`, [cli])).rows[0].id;
    await db.query(`INSERT INTO operacion_items (operacion_id, descripcion, cantidad, precio_unitario, tipo_item, producto_id)
      VALUES ($1,'Ventana',2,1000,'estandar',$2)`, [op, prod]);
  }, 30000);

  afterAll(async () => {
    await db.query(`DELETE FROM tareas WHERE cliente_id = $1`, [cli]);
    await db.query(`DELETE FROM stock_movimientos WHERE producto_id = $1`, [prod]);
    await db.query(`DELETE FROM recibos WHERE cliente_id = $1`, [cli]);
    await db.query(`DELETE FROM operaciones WHERE cliente_id = $1`, [cli]);
    await db.query(`DELETE FROM catalogo_productos WHERE id = $1`, [prod]);
    await db.query(`DELETE FROM clientes WHERE id = $1`, [cli]);
    await db.end();
  });

  it('crea el recibo numerado, baja el saldo y reserva el stock', async () => {
    const { recibo, reserva } = await crear({ monto_total: 500, monto_lista: 500, forma_pago: 'Mercado Pago' });
    expect(recibo.numero).toMatch(/^REC-\d{6}-\d{4}$/);
    expect(recibo.estado).toBe('emitido');
    expect(recibo.created_by).toBeNull();
    const { rows: [oc] } = await db.query(`SELECT saldo FROM operacion_cobranza WHERE operacion_id = $1`, [op]);
    expect(Number(oc.saldo)).toBe(1500);
    expect(reserva?.reservado).toBe(2);
    const { rows: [s] } = await db.query(`SELECT stock_reservado($1) r`, [prod]);
    expect(Number(s.r)).toBe(2);
  });

  it('saldo a favor insuficiente lanza ReciboError 409 y no crea el recibo', async () => {
    const antes = Number((await db.query(`SELECT count(*) n FROM recibos WHERE cliente_id = $1`, [cli])).rows[0].n);
    const err = await crear({ monto_total: 300, monto_lista: 300, forma_pago: 'Saldo a favor' }).catch(e => e);
    expect(err).toBeInstanceOf(lib.ReciboError);
    expect(err.status).toBe(409);
    expect(Number((await db.query(`SELECT count(*) n FROM recibos WHERE cliente_id = $1`, [cli])).rows[0].n)).toBe(antes);
  });

  describe('descuento por forma de pago acumulado por operación', () => {
    let op2 = '', alt = '';
    const rol = (client: import('pg').PoolClient, extra: Record<string, unknown>) =>
      lib.crearRecibo(client, { cliente_id: cli, operacion_id: op2, items: [], descuento_pct: 0, monto_lista: 0, monto_descuento: 0, bonificacion_presupuesto_monto: 0, forma_pago: 'Transferencia', forma_pago_alternativa_id: alt, ...extra } as never, { userId: null, userRol: 'vendedor' });
    const una = async (extra: Record<string, unknown>) => {
      const c = await db.connect();
      try { await c.query('BEGIN'); const r = await rol(c, extra); await c.query('COMMIT'); return r; }
      catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
    };
    // productos 100000, alternativa 10% => cupo 10000
    const parcial = (desc: number) => ({ monto_total: 20000 - desc, monto_lista: 20000, monto_descuento: desc, descuento_pct: desc / 1000 });

    beforeAll(async () => {
      op2 = (await db.query(`INSERT INTO operaciones (tipo, cliente_id, estado, precio_total, fecha_validez)
        VALUES ('estandar',$1,'aprobado',100000,CURRENT_DATE) RETURNING id`, [cli])).rows[0].id;
      await db.query(`INSERT INTO operacion_items (operacion_id, descripcion, cantidad, precio_unitario, tipo_item)
        VALUES ($1,'Servicio test',1,100000,'servicio')`, [op2]);
      alt = (await db.query(`INSERT INTO operacion_formas_pago (operacion_id, nombre, descuento_pct, orden)
        VALUES ($1,'Transferencia',10,0) RETURNING id`, [op2])).rows[0].id;
    });
    afterAll(async () => {
      await db.query(`DELETE FROM recibos WHERE operacion_id = $1`, [op2]);
      await db.query(`DELETE FROM operaciones WHERE id = $1`, [op2]);
    });
    const limpiar = () => db.query(`DELETE FROM recibos WHERE operacion_id = $1`, [op2]);

    it('dos parciales con el 10% cada uno: el segundo es 409', async () => {
      await limpiar();
      await una(parcial(10000));
      const err = await una(parcial(10000)).catch(e => e);
      expect(err).toBeInstanceOf(lib.ReciboError);
      expect(err.status).toBe(409);
      expect(err.message).toMatch(/ya se aplicó en otro recibo/);
    });

    it('un parcial con 6% y otro que llega justo al cupo pasan; uno más no', async () => {
      await limpiar();
      await una(parcial(6000));
      await una(parcial(4000));
      const err = await una(parcial(100)).catch(e => e);
      expect(err.status).toBe(409);
    });

    it('anular un recibo libera el cupo', async () => {
      await limpiar();
      const { recibo } = await una(parcial(10000));
      await db.query(`UPDATE recibos SET estado = 'anulado' WHERE id = $1`, [recibo.id]);
      await una(parcial(10000));
    });

    it('concurrencia: dos recibos simultáneos con el mismo cupo, solo uno pasa', async () => {
      await limpiar();
      const [c1, c2] = [await db.connect(), await db.connect()];
      try {
        await c1.query('BEGIN'); await c2.query('BEGIN');
        const p1 = rol(c1, parcial(10000)).then(async r => { await c1.query('COMMIT'); return r; });
        const p2 = rol(c2, parcial(10000)).then(async r => { await c2.query('COMMIT'); return r; });
        const res = await Promise.allSettled([
          p1.catch(async e => { await c1.query('ROLLBACK'); throw e; }),
          p2.catch(async e => { await c2.query('ROLLBACK'); throw e; }),
        ]);
        expect(res.filter(r => r.status === 'fulfilled')).toHaveLength(1);
        const rej = res.find(r => r.status === 'rejected') as PromiseRejectedResult;
        expect(rej.reason.status).toBe(409);
      } finally { c1.release(); c2.release(); }
    });
  });
});
