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
});
