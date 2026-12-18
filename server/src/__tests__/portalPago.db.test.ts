import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Hono } from 'hono';

// Portal de pago, etapa 1: opciones por medio (montos del servidor), config de cobros online (solo admin),
// descuento de recibos validado y huérfanos de Mercado Pago. Todo contra la base local; limpia lo que crea.
describe.skipIf(!process.env.DATABASE_URL)('portal de pago: base', () => {
  let db: typeof import('../db.js')['db'];
  let lib: typeof import('../lib/portalPago.js');
  let recibosLib: typeof import('../lib/recibos.js');
  let mp: typeof import('../lib/mercadopago.js');
  let appAdmin: Hono, appVendedor: Hono;
  let cli = '', prod = '', op = '', opOtra = '';
  let empresaPrevia: Record<string, unknown> | null = null;

  const montar = (rol: string) => {
    const a = new Hono();
    a.use('*', async (c, next) => { c.set('user' as never, { id: null, rol, nombre: 'Test' } as never); await next(); });
    return a;
  };
  const putConfig = (app: Hono, body: unknown) => app.request('/cobros-online/config', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const transf = (extra: Record<string, unknown> = {}) => ({
    habilitado: false, descuento_pct: 0, banco: null, titular: null, cuit: null, cbu: null, alias: null, ...extra });
  const setPct = (pct: number) => db.query(
    `UPDATE empresa SET transf_descuento_pct = $1 WHERE id = (SELECT id FROM empresa ORDER BY updated_at DESC LIMIT 1)`, [pct]);
  const opciones = () => lib.opcionesDePago(db, op);
  const limpiarPagos = () => db.query(`DELETE FROM pagos_online WHERE operacion_id = ANY($1::uuid[])`, [[op, opOtra]]);
  const limpiarAlts = () => db.query(`DELETE FROM operacion_formas_pago WHERE operacion_id = ANY($1::uuid[])`, [[op, opOtra]]);

  const crear = async (body: Record<string, unknown>, userRol: string | null) => {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const r = await recibosLib.crearRecibo(client, {
        cliente_id: cli, operacion_id: op, items: [], descuento_pct: 0, monto_lista: 0, monto_descuento: 0,
        bonificacion_presupuesto_monto: 0, forma_pago: 'Transferencia', ...body } as never, { userId: null, userRol });
      await client.query('COMMIT');
      return r;
    } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  };

  beforeAll(async () => {
    ({ db } = await import('../db.js'));
    lib = await import('../lib/portalPago.js');
    recibosLib = await import('../lib/recibos.js');
    mp = await import('../lib/mercadopago.js');
    const rutas = (await import('../routes/cobrosOnline.js')).default;
    const { rolesMiddleware } = await import('../middleware/roles.js');
    appAdmin = montar('admin'); appAdmin.route('/cobros-online', rutas);
    appVendedor = montar('vendedor'); appVendedor.use('/*', rolesMiddleware); appVendedor.route('/cobros-online', rutas);
    ({ rows: [empresaPrevia] } = await db.query(`SELECT id, pago_transf_habilitado, transf_descuento_pct, banco, titular_cuenta, cuit_cuenta, cbu, alias_cbu
      FROM empresa ORDER BY updated_at DESC LIMIT 1`));

    cli = (await db.query(`INSERT INTO clientes (tipo_persona, nombre, apellido) VALUES ('fisica','Test','ZzPortalPago') RETURNING id`)).rows[0].id;
    prod = (await db.query(`INSERT INTO catalogo_productos (nombre, tipo, stock_inicial, precio_base, codigo)
      VALUES ('Ventana test portal','estandar',5,50000,'ZZ-PP-1') RETURNING id`)).rows[0].id;
    // 2 ventanas de 50.000 con instalación de 10.000 c/u = 120.000 (productos 100.000 + instalación 20.000)
    const nueva = async () => (await db.query(
      `INSERT INTO operaciones (tipo, cliente_id, estado, fecha_validez, precio_total) VALUES ('estandar',$1,'aprobado',CURRENT_DATE,120000) RETURNING id`, [cli])).rows[0].id as string;
    op = await nueva(); opOtra = await nueva();
    for (const o of [op, opOtra]) {
      await db.query(`INSERT INTO operacion_items (operacion_id, descripcion, cantidad, precio_unitario, tipo_item, producto_id, incluye_instalacion, precio_instalacion)
        VALUES ($1,'Ventana',2,50000,'estandar',$2,true,10000)`, [o, prod]);
    }
  }, 30000);

  afterAll(async () => {
    await new Promise(r => setTimeout(r, 300));
    await limpiarPagos();
    const { rows: recs } = await db.query(`SELECT id FROM recibos WHERE cliente_id = $1`, [cli]);
    await db.query(`DELETE FROM actividad_log WHERE entidad_id = ANY($1::uuid[])`, [recs.map(r => r.id)]);
    await db.query(`DELETE FROM tareas WHERE cliente_id = $1`, [cli]);
    await db.query(`DELETE FROM stock_movimientos WHERE producto_id = $1`, [prod]);
    await db.query(`DELETE FROM recibos WHERE cliente_id = $1`, [cli]);
    await db.query(`DELETE FROM operaciones WHERE cliente_id = $1`, [cli]);
    await db.query(`DELETE FROM catalogo_productos WHERE id = $1`, [prod]);
    await db.query(`DELETE FROM clientes WHERE id = $1`, [cli]);
    if (empresaPrevia) {
      await db.query(`UPDATE empresa SET pago_transf_habilitado=$2, transf_descuento_pct=$3, banco=$4, titular_cuenta=$5, cuit_cuenta=$6, cbu=$7, alias_cbu=$8 WHERE id=$1`,
        [empresaPrevia.id, empresaPrevia.pago_transf_habilitado, empresaPrevia.transf_descuento_pct, empresaPrevia.banco,
          empresaPrevia.titular_cuenta, empresaPrevia.cuit_cuenta, empresaPrevia.cbu, empresaPrevia.alias_cbu]);
    }
    await db.end();
  });

  describe('opcionesDePago', () => {
    it('sin descuento: la seña es igual en ambos medios y el total de transferencia es el de lista', async () => {
      await setPct(0);
      const o = await opciones();
      expect(o).toMatchObject({ saldo: 120000, en_verificacion: 0, en_proceso: 0, disponible: 120000, sena_pct: 50 });
      expect(o.mercadopago.sena).toEqual({ monto: 60000 });
      expect(o.transferencia.sena).toEqual({ monto: 60000 });
      expect(o.mercadopago.total).toEqual({ monto_lista: 120000, descuento_pct: 0, monto: 120000 });
      expect(o.transferencia.total).toEqual({ monto_lista: 120000, descuento_pct: 0, monto: 120000 });
      expect(o.transferencia.descuento_origen).toBeNull();
    });

    it('descuento de la configuración: solo sobre la parte de productos (no la instalación), y MP no lo tiene', async () => {
      await setPct(10);
      const o = await opciones();
      // base = 120000 × (100000 / 120000) = 100000 → 10 % = 10000
      expect(o.transferencia.total).toEqual({ monto_lista: 120000, descuento_pct: 10, monto: 110000 });
      expect(o.transferencia.descuento_origen).toBe('config');
      expect(o.transferencia.sena).toEqual({ monto: 60000 }); // la seña va a precio de lista
      expect(o.mercadopago.total?.monto).toBe(120000);
    });

    it('la alternativa "Transferencia" del presupuesto manda sobre la configuración (aunque sea 0 %)', async () => {
      await setPct(10);
      const { rows: [alt] } = await db.query(
        `INSERT INTO operacion_formas_pago (operacion_id, nombre, descuento_pct, orden) VALUES ($1,'Transferencia bancaria',5,1) RETURNING id`, [op]);
      await db.query(`INSERT INTO operacion_formas_pago (operacion_id, nombre, descuento_pct, orden) VALUES ($1,'Efectivo',20,0)`, [op]);
      let o = await opciones();
      expect(o.transferencia.total).toEqual({ monto_lista: 120000, descuento_pct: 5, monto: 115000 });
      expect(o.transferencia.descuento_origen).toBe('alternativa');
      expect(o.transferencia.forma_pago_alternativa_id).toBe(alt.id);
      await db.query(`UPDATE operacion_formas_pago SET descuento_pct = 0 WHERE id = $1`, [alt.id]);
      o = await opciones();
      expect(o.transferencia.total).toEqual({ monto_lista: 120000, descuento_pct: 0, monto: 120000 });
      await limpiarAlts();
    });

    it('con bonificación del presupuesto el descuento se calcula sobre los productos ya bonificados', async () => {
      await setPct(10);
      await db.query(`UPDATE operaciones SET bonificacion_tipo='monto', bonificacion_valor=10000, bonificacion_monto=10000 WHERE id = $1`, [op]);
      const o = await opciones();
      // saldo = 110000; productos netos 90000, total neto 110000 → base 90000 → 10 % = 9000
      expect(o.saldo).toBe(110000);
      expect(o.transferencia.total).toEqual({ monto_lista: 110000, descuento_pct: 10, monto: 101000 });
      await db.query(`UPDATE operaciones SET bonificacion_tipo=NULL, bonificacion_valor=NULL, bonificacion_monto=0 WHERE id = $1`, [op]);
    });

    it('descuenta de lo disponible lo informado (a precio de lista) y lo en_proceso de MP', async () => {
      await setPct(10);
      await db.query(`INSERT INTO pagos_online (operacion_id, tipo, monto, monto_lista, estado, canal, informado_at)
        VALUES ($1,'sena',60000,60000,'informado','transferencia',now())`, [op]);
      await db.query(`INSERT INTO pagos_online (operacion_id, tipo, monto, estado, canal, mp_payment_id)
        VALUES ($1,'sena',20000,'en_proceso','mercadopago','zz-portal-1')`, [op]);
      const o = await opciones();
      expect(o).toMatchObject({ saldo: 120000, en_verificacion: 60000, en_proceso: 20000, disponible: 40000 });
      expect(o.mercadopago.sena).toEqual({ monto: 40000 }); // la seña (60000) se acota a lo disponible
      expect(o.mercadopago.total?.monto).toBe(40000);
      // 40000 × (100000/120000) × 10 % = 3333,33
      expect(o.transferencia.total).toEqual({ monto_lista: 40000, descuento_pct: 10, monto: 36666.67 });
      await limpiarPagos();
    });

    it('sin nada disponible no hay opciones; y un solo pago informado por operación', async () => {
      await db.query(`INSERT INTO pagos_online (operacion_id, tipo, monto, monto_lista, estado, canal) VALUES ($1,'total',108000,120000,'informado','transferencia')`, [op]);
      const o = await opciones();
      expect(o.disponible).toBe(0);
      expect(o.mercadopago).toEqual({ sena: null, total: null });
      expect(o.transferencia.total).toBeNull();
      await expect(db.query(`INSERT INTO pagos_online (operacion_id, tipo, monto, estado, canal) VALUES ($1,'total',1,'informado','transferencia')`, [op]))
        .rejects.toThrow(/uq_pagos_online_informado/);
      await limpiarPagos();
    });
  });

  describe('config de cobros online', () => {
    const CBU = '0110012930001234567892';
    it('GET devuelve ambas secciones', async () => {
      const r = await appAdmin.request('/cobros-online/config');
      expect(r.status).toBe(200);
      const b = await r.json() as Record<string, Record<string, unknown>>;
      expect(b.mercadopago).toHaveProperty('credenciales');
      expect(b.transferencia).toHaveProperty('cbu');
    });
    it('no se puede habilitar la transferencia sin CBU/alias o sin titular (409)', async () => {
      expect((await putConfig(appAdmin, { transferencia: transf({ habilitado: true, titular: 'Titular SA' }) })).status).toBe(409);
      expect((await putConfig(appAdmin, { transferencia: transf({ habilitado: true, cbu: CBU }) })).status).toBe(409);
    });
    it('CBU, alias y CUIT inválidos dan 400', async () => {
      expect((await putConfig(appAdmin, { transferencia: transf({ cbu: '0110012930001234567893' }) })).status).toBe(400);
      expect((await putConfig(appAdmin, { transferencia: transf({ alias: 'a b' }) })).status).toBe(400);
      expect((await putConfig(appAdmin, { transferencia: transf({ cuit: '20-12345678-0' }) })).status).toBe(400);
    });
    it('guarda y devuelve los datos válidos (CBU solo dígitos, CUIT con guiones)', async () => {
      const r = await putConfig(appAdmin, { transferencia: transf({
        habilitado: true, descuento_pct: 8, banco: 'Banco Test', titular: 'Titular SA', cuit: '30500010912', cbu: `${CBU.slice(0, 8)} ${CBU.slice(8)}`, alias: 'mi.alias.test' }) });
      expect(r.status).toBe(200);
      const b = await r.json() as { transferencia: Record<string, unknown> };
      expect(b.transferencia).toMatchObject({ habilitado: true, descuento_pct: 8, cbu: CBU, alias: 'mi.alias.test', cuit: '30-50001091-2' });
    });
    it('solo admin: el vendedor no escribe (403) ni lee (403)', async () => {
      expect((await putConfig(appVendedor, { transferencia: transf() })).status).toBe(403);
      expect((await appVendedor.request('/cobros-online/config')).status).toBe(403);
    });
    it('descuento fuera de 0-50 da 400', async () => {
      expect((await putConfig(appAdmin, { transferencia: transf({ descuento_pct: 60 }) })).status).toBe(400);
    });
  });

  describe('descuento de recibos validado en el servidor', () => {
    const conAlt = async (o: string, pct: number) => (await db.query(
      `INSERT INTO operacion_formas_pago (operacion_id, nombre, descuento_pct) VALUES ($1,'Transferencia',$2) RETURNING id`, [o, pct])).rows[0].id as string;

    it('una alternativa de OTRA operación da 409', async () => {
      const ajena = await conAlt(opOtra, 10);
      const e = await crear({ monto_total: 90000, monto_lista: 100000, monto_descuento: 10000, descuento_pct: 10, forma_pago_alternativa_id: ajena }, 'vendedor').catch(x => x);
      expect(e).toBeInstanceOf(recibosLib.ReciboError);
      expect(e.status).toBe(409);
    });
    it('descuento_pct por encima del % de la alternativa da 409; el exacto pasa (también para un vendedor)', async () => {
      await limpiarAlts();
      const alt = await conAlt(op, 5);
      const e = await crear({ monto_total: 90000, monto_lista: 100000, monto_descuento: 10000, descuento_pct: 10, forma_pago_alternativa_id: alt }, 'vendedor').catch(x => x);
      expect(e.status).toBe(409);
      expect(e.message).toBe('El descuento no coincide con la forma de pago elegida');
      const ok = await crear({ monto_total: 95000, monto_lista: 100000, monto_descuento: 5000, descuento_pct: 5, forma_pago_alternativa_id: alt }, 'vendedor');
      expect(Number(ok.recibo.monto_descuento)).toBe(5000);
    });
    it('sin alternativa: descuento manual solo para admin (vendedor 403)', async () => {
      const e = await crear({ monto_total: 900, monto_lista: 1000, monto_descuento: 100, descuento_pct: 10 }, 'vendedor').catch(x => x);
      expect(e.status).toBe(403);
      expect(e.message).toBe('Solo un administrador puede aplicar un descuento manual');
      const sistema = await crear({ monto_total: 900, monto_lista: 1000, monto_descuento: 100, descuento_pct: 10 }, null).catch(x => x);
      expect(sistema.status).toBe(403);
      const admin = await crear({ monto_total: 900, monto_lista: 1000, monto_descuento: 100, descuento_pct: 10 }, 'admin');
      expect(Number(admin.recibo.monto_descuento)).toBe(100);
    });
    it('sin descuento no se exige nada (vendedor y sistema)', async () => {
      await crear({ monto_total: 500, monto_lista: 500 }, 'vendedor');
      await crear({ monto_total: 500, monto_lista: 500 }, null);
    });
  });

  describe('Mercado Pago en_proceso huérfano', () => {
    it('cancela los de más de 7 días sin aviso de MP y deja en paz los recientes', async () => {
      const ins = (dias: number) => db.query(`INSERT INTO pagos_online (operacion_id, tipo, monto, estado, canal, updated_at)
        VALUES ($1,'sena',1000,'en_proceso','mercadopago', now() - make_interval(days => $2::int)) RETURNING id`, [opOtra, dias]);
      const viejo = (await ins(8)).rows[0].id, nuevo = (await ins(2)).rows[0].id;
      expect(await mp.vencerEnProcesoHuerfanos(opOtra)).toBe(1);
      const est = async (id: string) => (await db.query(`SELECT estado FROM pagos_online WHERE id = $1`, [id])).rows[0].estado;
      expect(await est(viejo)).toBe('cancelado');
      expect(await est(nuevo)).toBe('en_proceso');
      await limpiarPagos();
    });
  });
});
