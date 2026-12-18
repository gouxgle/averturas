import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Hono } from 'hono';
import sharp from 'sharp';
import { unlink } from 'node:fs/promises';

process.env.JWT_SECRET ||= 'test-secret-pagos-online';

// WhatsApp y PDF no salen a la red: se simulan (el recibo se crea de verdad, solo el envío es falso).
const enviosRecibo: { id: string; caption?: string }[] = [];
vi.mock('../lib/recibos.js', async (orig) => ({
  ...(await orig<typeof import('../lib/recibos.js')>()),
  generarYEnviarReciboWhatsapp: vi.fn(async (id: string, o?: { caption?: string }) => { enviosRecibo.push({ id, caption: o?.caption }); return { ok: true, numero: '549', recibo_numero: 'X', cliente_id: 'x' }; }),
}));
const textos: string[] = [];
vi.mock('../lib/whatsapp.js', async (orig) => ({
  ...(await orig<typeof import('../lib/whatsapp.js')>()),
  enviarWhatsapp: vi.fn(async (_tel: string, texto: string) => { textos.push(texto); return { ok: true, numero: '5493410000000' }; }),
}));

// Pagos por transferencia informados: verificación del admin (etapa 3). Base local; limpia todo lo que crea.
describe.skipIf(!process.env.DATABASE_URL)('pagos online: verificación de transferencias', () => {
  let db: typeof import('../db.js')['db'];
  let opcionesDePago: typeof import('../lib/portalPago.js')['opcionesDePago'];
  let admin: Hono, vendedor: Hono, sinSesion: Hono;
  let cli = '', cliSinTel = '', prod = '';
  const ops: string[] = [];
  const archivos: string[] = [];

  const montar = (rol: string | null) => {
    const a = new Hono();
    if (rol) a.use('*', async (c, next) => { c.set('user' as never, { id: null, rol, nombre: 'Test' } as never); await next(); });
    return a;
  };
  const json = (body: unknown) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  /** Operación aprobada de 120.000 (productos 100.000 + instalación 20.000). */
  async function nuevaOp(cliente = cli) {
    const { rows: [o] } = await db.query(
      `INSERT INTO operaciones (tipo, cliente_id, estado, fecha_validez, precio_total) VALUES ('estandar',$1,'aprobado',CURRENT_DATE,120000) RETURNING id, numero`, [cliente]);
    await db.query(`INSERT INTO operacion_items (operacion_id, descripcion, cantidad, precio_unitario, tipo_item, producto_id, incluye_instalacion, precio_instalacion)
      VALUES ($1,'Ventana',2,50000,'estandar',$2,true,10000)`, [o.id, prod]);
    ops.push(o.id);
    return o as { id: string; numero: string };
  }
  async function informado(op: string, extra: Record<string, unknown> = {}) {
    const p = { tipo: 'sena', monto: 60000, monto_lista: 60000, descuento_pct: 0, notif_leida: false, origen: 'portal', nro: null as string | null,
      comprobantes: ['privado/comprobantes/no-existe.webp'], hash: null as string | null, alt: null as string | null, ...extra };
    const { rows: [r] } = await db.query(`
      INSERT INTO pagos_online (operacion_id, tipo, monto, monto_lista, descuento_pct, estado, canal, informado_at, notif_leida, origen,
        nro_operacion, comprobantes, comprobante_hash, forma_pago_alternativa_id)
      VALUES ($1,$2,$3,$4,$5,'informado','transferencia',now(),$6,$7,$8,$9,$10,$11) RETURNING id`,
      [op, p.tipo, p.monto, p.monto_lista, p.descuento_pct, p.notif_leida, p.origen, p.nro, JSON.stringify(p.comprobantes), p.hash, p.alt]);
    return r.id as string;
  }
  const saldoDe = async (op: string) => Number((await db.query(`SELECT saldo FROM operacion_cobranza WHERE operacion_id = $1`, [op])).rows[0].saldo);
  const pagoDe = async (id: string) => (await db.query(`SELECT * FROM pagos_online WHERE id = $1`, [id])).rows[0];
  const png = async (color: string) => sharp({ create: { width: 40, height: 40, channels: 3, background: color } }).png().toBuffer();
  const formInformar = async (extra: Record<string, string>, color = '#ff0000') => {
    const fd = new FormData();
    fd.append('comprobante', new File([new Uint8Array(await png(color))], 'comp.png', { type: 'image/png' }));
    for (const [k, v] of Object.entries(extra)) fd.append(k, v);
    return { method: 'POST', body: fd };
  };

  beforeAll(async () => {
    ({ db } = await import('../db.js'));
    ({ opcionesDePago } = await import('../lib/portalPago.js'));
    const rutas = (await import('../routes/pagosOnline.js')).default;
    const notif = (await import('../routes/notificaciones.js')).default;
    const { rolesMiddleware } = await import('../middleware/roles.js');
    const { authMiddleware } = await import('../middleware/auth.js');
    admin = montar('admin'); admin.route('/pagos-online', rutas); admin.route('/notificaciones', notif);
    vendedor = montar('vendedor'); vendedor.use('/*', rolesMiddleware); vendedor.route('/pagos-online', rutas); vendedor.route('/notificaciones', notif);
    sinSesion = montar(null); sinSesion.use('/*', authMiddleware); sinSesion.route('/pagos-online', rutas);

    cli = (await db.query(`INSERT INTO clientes (tipo_persona, nombre, apellido, telefono) VALUES ('fisica','Test','ZzVerifPago','3410000000') RETURNING id`)).rows[0].id;
    cliSinTel = (await db.query(`INSERT INTO clientes (tipo_persona, nombre, apellido) VALUES ('fisica','Test','ZzVerifPagoSinTel') RETURNING id`)).rows[0].id;
    prod = (await db.query(`INSERT INTO catalogo_productos (nombre, tipo, stock_inicial, precio_base, codigo)
      VALUES ('Ventana test verif','estandar',50,50000,'ZZ-VP-1') RETURNING id`)).rows[0].id;
  }, 30000);

  afterAll(async () => {
    await new Promise(r => setTimeout(r, 300));
    const { rows: nums } = await db.query(`SELECT numero FROM operaciones WHERE id = ANY($1::uuid[])`, [ops]);
    const { rows: recs } = await db.query(`SELECT id FROM recibos WHERE cliente_id = ANY($1::uuid[])`, [[cli, cliSinTel]]);
    const ids = [...ops, ...recs.map(r => r.id)];
    await db.query(`DELETE FROM actividad_log WHERE entidad_id = ANY($1::uuid[])`, [ids]);
    for (const n of nums) await db.query(`DELETE FROM tareas WHERE descripcion LIKE '%' || $1 || '%'`, [n.numero]);
    await db.query(`DELETE FROM tareas WHERE operacion_id = ANY($1::uuid[]) OR cliente_id = ANY($2::uuid[])`, [ops, [cli, cliSinTel]]);
    await db.query(`DELETE FROM pagos_online WHERE operacion_id = ANY($1::uuid[])`, [ops]);
    await db.query(`DELETE FROM interacciones WHERE cliente_id = ANY($1::uuid[])`, [[cli, cliSinTel]]);
    await db.query(`DELETE FROM stock_movimientos WHERE producto_id = $1`, [prod]);
    await db.query(`DELETE FROM compromisos_pago WHERE cliente_id = ANY($1::uuid[])`, [[cli, cliSinTel]]);
    await db.query(`DELETE FROM recibos WHERE cliente_id = ANY($1::uuid[])`, [[cli, cliSinTel]]);
    await db.query(`DELETE FROM operacion_formas_pago WHERE operacion_id = ANY($1::uuid[])`, [ops]);
    await db.query(`DELETE FROM operaciones WHERE cliente_id = ANY($1::uuid[])`, [[cli, cliSinTel]]);
    await db.query(`DELETE FROM catalogo_productos WHERE id = $1`, [prod]);
    await db.query(`DELETE FROM clientes WHERE id = ANY($1::uuid[])`, [[cli, cliSinTel]]);
    const { rutaPrivadaAbsoluta } = await import('../lib/archivosPrivados.js');
    for (const r of archivos) { const a = rutaPrivadaAbsoluta(r); if (a) await unlink(a).catch(() => {}); }
    await db.end();
  });

  describe('confirmar', () => {
    it('crea el recibo de Transferencia por el monto y baja el saldo; el pago queda aprobado', async () => {
      const op = await nuevaOp();
      const id = await informado(op.id);
      const r = await admin.request(`/pagos-online/${id}/confirmar`, json({ nro_operacion: 'OP-998877', nota: 'ok' }));
      expect(r.status).toBe(200);
      const b = await r.json() as { recibo: { id: string; numero: string }; whatsapp: string };
      expect(b.whatsapp).toBe('enviado');
      expect(enviosRecibo.at(-1)?.id).toBe(b.recibo.id);
      expect(enviosRecibo.at(-1)?.caption).toContain('acreditamos'); // plantilla pago_confirmado (o su respaldo)
      const { rows: [rec] } = await db.query(`SELECT * FROM recibos WHERE id = $1`, [b.recibo.id]);
      expect(rec).toMatchObject({ forma_pago: 'Transferencia', referencia_pago: 'OP-998877', estado: 'emitido' });
      expect(Number(rec.monto_total)).toBe(60000);
      expect(rec.comprobantes).toEqual([]); // el comprobante privado no se copia a un campo que se sirve público
      expect(await saldoDe(op.id)).toBe(60000);
      const pago = await pagoDe(id);
      expect(pago).toMatchObject({ estado: 'aprobado', recibo_id: b.recibo.id, notif_leida: true, nro_operacion: 'OP-998877' });
      expect(pago.verificado_at).not.toBeNull();
    });

    it('confirmar dos veces el mismo pago → 409 y un solo recibo', async () => {
      const op = await nuevaOp();
      const id = await informado(op.id);
      const [a, b] = await Promise.all([admin.request(`/pagos-online/${id}/confirmar`, json({})), admin.request(`/pagos-online/${id}/confirmar`, json({}))]);
      expect([a.status, b.status].sort()).toEqual([200, 409]);
      expect((await admin.request(`/pagos-online/${id}/confirmar`, json({}))).status).toBe(409);
      const { rows } = await db.query(`SELECT 1 FROM recibos WHERE operacion_id = $1`, [op.id]);
      expect(rows).toHaveLength(1);
    });

    it('un vendedor no puede confirmar ni rechazar (403) y el pago no cambia', async () => {
      const op = await nuevaOp();
      const id = await informado(op.id);
      expect((await vendedor.request(`/pagos-online/${id}/confirmar`, json({}))).status).toBe(403);
      expect((await vendedor.request(`/pagos-online/${id}/rechazar`, json({ motivo: 'no_llego' }))).status).toBe(403);
      expect((await pagoDe(id)).estado).toBe('informado');
    });

    it('monto mayor al saldo → 409 excede_saldo; con aceptar_excedente crea el recibo y una tarea interna (sin duplicar)', async () => {
      const op = await nuevaOp();
      await db.query(`INSERT INTO recibos (numero, fecha, cliente_id, operacion_id, monto_total, forma_pago, estado)
        VALUES ('REC-ZZ-' || substr(gen_random_uuid()::text, 1, 6), CURRENT_DATE, $1, $2, 100000, 'Efectivo', 'emitido')`, [cli, op.id]);
      expect(await saldoDe(op.id)).toBe(20000);
      const id = await informado(op.id, { monto: 50000, monto_lista: 50000 });
      const r1 = await admin.request(`/pagos-online/${id}/confirmar`, json({}));
      expect(r1.status).toBe(409);
      expect(await r1.json()).toMatchObject({ codigo: 'excede_saldo', saldo: 20000 });
      expect((await pagoDe(id)).estado).toBe('informado');
      const r2 = await admin.request(`/pagos-online/${id}/confirmar`, json({ aceptar_excedente: true }));
      expect(r2.status).toBe(200);
      expect((await r2.json() as { excedente: number }).excedente).toBe(30000);
      const { rows: tareas } = await db.query(`SELECT prioridad FROM tareas WHERE ambito = 'interna' AND descripcion LIKE $1 AND completada = false`, [`%Pago por transferencia de ${op.numero} excede el saldo%`]);
      expect(tareas).toHaveLength(1);
      expect(tareas[0].prioridad).toBe('alta');
    });

    it('con descuento por transferencia el recibo pasa la validación (alternativa del presupuesto) y guarda lista/descuento', async () => {
      const op = await nuevaOp();
      const { rows: [alt] } = await db.query(
        `INSERT INTO operacion_formas_pago (operacion_id, nombre, descuento_pct, orden) VALUES ($1,'Transferencia',10,1) RETURNING id`, [op.id]);
      const o = await opcionesDePago(db, op.id);
      const t = o.transferencia.total!;
      expect(t).toEqual({ monto_lista: 120000, descuento_pct: 10, monto: 110000 });
      const id = await informado(op.id, { tipo: 'total', monto: t.monto, monto_lista: t.monto_lista, descuento_pct: t.descuento_pct, alt: alt.id });
      const r = await admin.request(`/pagos-online/${id}/confirmar`, json({}));
      expect(r.status).toBe(200);
      const { recibo } = await r.json() as { recibo: { id: string } };
      const { rows: [rec] } = await db.query(`SELECT * FROM recibos WHERE id = $1`, [recibo.id]);
      expect(Number(rec.monto_total)).toBe(110000);
      expect(Number(rec.monto_lista)).toBe(120000);
      expect(Number(rec.monto_descuento)).toBe(10000);
      expect(Number(rec.descuento_pct)).toBe(10);
      expect(rec.forma_pago_alternativa_id).toBe(alt.id);
      expect(await saldoDe(op.id)).toBe(0);
    });

    it('con descuento, el excedente se mide por el valor de lista que cancela el pago, no por lo transferido', async () => {
      const op = await nuevaOp();
      const { rows: [alt] } = await db.query(
        `INSERT INTO operacion_formas_pago (operacion_id, nombre, descuento_pct, orden) VALUES ($1,'Transferencia',10,1) RETURNING id`, [op.id]);
      // lista 240.000 (productos 200.000 + instalación 40.000), 10 % sobre productos: se transfieren 220.000
      await db.query(`UPDATE operaciones SET precio_total = 240000 WHERE id = $1`, [op.id]);
      await db.query(`UPDATE operacion_items SET precio_unitario = 100000, precio_instalacion = 20000 WHERE operacion_id = $1`, [op.id]);
      expect(await saldoDe(op.id)).toBe(240000);
      const id = await informado(op.id, { tipo: 'total', monto: 220000, monto_lista: 240000, descuento_pct: 10, alt: alt.id });
      // otro recibo de 10.000 antes de confirmar: el saldo queda en 230.000
      await db.query(`INSERT INTO recibos (numero, fecha, cliente_id, operacion_id, monto_total, forma_pago, estado)
        VALUES ('REC-ZZ-' || substr(gen_random_uuid()::text, 1, 6), CURRENT_DATE, $1, $2, 10000, 'Efectivo', 'emitido')`, [cli, op.id]);
      expect(await saldoDe(op.id)).toBe(230000);
      // 220.000 < 230.000, pero cancela 240.000 de lista: excede
      const r1 = await admin.request(`/pagos-online/${id}/confirmar`, json({}));
      expect(r1.status).toBe(409);
      expect(await r1.json()).toMatchObject({ codigo: 'excede_saldo', saldo: 230000 });
      expect((await pagoDe(id)).estado).toBe('informado');
      const r2 = await admin.request(`/pagos-online/${id}/confirmar`, json({ aceptar_excedente: true }));
      expect(r2.status).toBe(200);
      expect((await r2.json() as { excedente: number }).excedente).toBe(10000);
      const { rows: tareas } = await db.query(`SELECT 1 FROM tareas WHERE ambito = 'interna' AND descripcion LIKE $1 AND completada = false`, [`%Pago por transferencia de ${op.numero} excede el saldo%`]);
      expect(tareas).toHaveLength(1);
    });

    it('sin teléfono el pago se confirma igual y avisa sin_telefono', async () => {
      const op = await nuevaOp(cliSinTel);
      const id = await informado(op.id);
      const r = await admin.request(`/pagos-online/${id}/confirmar`, json({}));
      expect(r.status).toBe(200);
      expect((await r.json() as { whatsapp: string }).whatsapp).toBe('sin_telefono');
    });
  });

  describe('rechazar', () => {
    it('queda rechazado con el motivo, avisa al cliente con el link y no crea recibo', async () => {
      const op = await nuevaOp();
      const id = await informado(op.id);
      const antes = textos.length;
      const r = await admin.request(`/pagos-online/${id}/rechazar`, json({ motivo: 'monto_distinto' }));
      expect(r.status).toBe(200);
      expect((await r.json() as { whatsapp: string }).whatsapp).toBe('enviado');
      expect(textos.length).toBe(antes + 1);
      expect(textos.at(-1)).toContain('monto');
      const pago = await pagoDe(id);
      expect(pago).toMatchObject({ estado: 'rechazado', notif_leida: true });
      expect(pago.motivo_rechazo).toContain('monto');
      expect((await db.query(`SELECT 1 FROM recibos WHERE operacion_id = $1`, [op.id])).rows).toHaveLength(0);
      expect((await admin.request(`/pagos-online/${id}/rechazar`, json({ motivo: 'no_llego' }))).status).toBe(409);
    });

    it('"otro" exige detalle y un motivo fuera de la lista es 400', async () => {
      const op = await nuevaOp();
      const id = await informado(op.id);
      expect((await admin.request(`/pagos-online/${id}/rechazar`, json({ motivo: 'otro' }))).status).toBe(400);
      expect((await admin.request(`/pagos-online/${id}/rechazar`, json({ motivo: 'porque si' }))).status).toBe(400);
      expect((await admin.request(`/pagos-online/${id}/rechazar`, json({ motivo: 'otro', detalle: 'Era de otra cuenta' }))).status).toBe(200);
      expect((await pagoDe(id)).motivo_rechazo).toBe('Era de otra cuenta');
    });
  });

  describe('registrar un pago informado por WhatsApp (operador)', () => {
    it('un vendedor lo registra (origen whatsapp_operador, monto calculado por el servidor), uno solo por operación y el hash repetido es 409', async () => {
      const op = await nuevaOp();
      const r = await vendedor.request(`/pagos-online/operacion/${op.id}/informar`, await formInformar({ tipo: 'sena', nro_operacion: 'N-1' }, '#00ff00'));
      expect(r.status).toBe(201);
      const b = await r.json() as { id: string; monto: number };
      expect(b.monto).toBe(60000);
      const pago = await pagoDe(b.id);
      archivos.push(...pago.comprobantes);
      expect(pago).toMatchObject({ estado: 'informado', canal: 'transferencia', origen: 'whatsapp_operador', nro_operacion: 'N-1', notif_leida: false });
      expect(pago.comprobante_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(pago.comprobantes[0]).toMatch(/^privado\/comprobantes\/.+\.webp$/);

      // segundo informado en la misma operación
      const r2 = await vendedor.request(`/pagos-online/operacion/${op.id}/informar`, await formInformar({ tipo: 'sena' }, '#0000ff'));
      expect(r2.status).toBe(409);
      // el mismo archivo en otra operación: comprobante repetido
      const op2 = await nuevaOp();
      const r3 = await vendedor.request(`/pagos-online/operacion/${op2.id}/informar`, await formInformar({ tipo: 'sena' }, '#00ff00'));
      expect(r3.status).toBe(409);
      expect((await r3.json() as { error: string }).error).toContain('comprobante');
      // monto libre con 3 decimales y archivo inválido
      expect((await vendedor.request(`/pagos-online/operacion/${op2.id}/informar`, await formInformar({ monto: '100.123' }, '#123456'))).status).toBe(400);
      const fd = new FormData(); fd.append('comprobante', new File(['no soy una imagen'], 'x.txt')); fd.append('tipo', 'sena');
      expect((await vendedor.request(`/pagos-online/operacion/${op2.id}/informar`, { method: 'POST', body: fd })).status).toBe(422);

      // y aparece en la cola con la alerta del hash
      const lista = await (await admin.request('/pagos-online/a-verificar')).json() as { id: string; comprobantes: number; origen: string }[];
      expect(lista.find(p => p.id === b.id)).toMatchObject({ comprobantes: 1, origen: 'whatsapp_operador' });
    });

    it('monto libre: seña si es menor al saldo, total si lo cubre; un usuario de consulta no puede (403)', async () => {
      const op = await nuevaOp();
      const r = await vendedor.request(`/pagos-online/operacion/${op.id}/informar`, await formInformar({ monto: '120000' }, '#abcdef'));
      expect(r.status).toBe(201);
      const b = await r.json() as { id: string; tipo: string };
      archivos.push(...(await pagoDe(b.id)).comprobantes);
      expect(b.tipo).toBe('total');
      const consulta = montar('consulta'); const { rolesMiddleware } = await import('../middleware/roles.js');
      consulta.use('/*', rolesMiddleware); consulta.route('/pagos-online', (await import('../routes/pagosOnline.js')).default);
      expect((await consulta.request(`/pagos-online/operacion/${op.id}/informar`, await formInformar({ tipo: 'sena' }))).status).toBe(403);
    });
  });

  describe('link de pago', () => {
    it('sin revisión vigente → 409; con la revisión al día manda la plantilla con ?pagar=1', async () => {
      const op = await nuevaOp();
      const sin = await vendedor.request(`/pagos-online/operacion/${op.id}/link-de-pago`, json({}));
      expect(sin.status).toBe(409);
      expect((await sin.json() as { error: string }).error).toContain('Reenviá la proforma');
      await db.query(`INSERT INTO operacion_revisiones (operacion_id, revision, snapshot, contenido_hash)
        VALUES ($1, 1, proforma_snapshot($1), proforma_hash(proforma_snapshot($1)))`, [op.id]);
      const { rows: [rev] } = await db.query(`SELECT token FROM operacion_revisiones WHERE operacion_id = $1`, [op.id]);
      const ok = await vendedor.request(`/pagos-online/operacion/${op.id}/link-de-pago`, json({}));
      expect(ok.status).toBe(200);
      expect(textos.at(-1)).toContain(`/p/${rev.token}?pagar=1`);
      await new Promise(r => setTimeout(r, 200)); // la interacción se registra sin esperar
      expect((await db.query(`SELECT 1 FROM interacciones WHERE operacion_id = $1`, [op.id])).rows).toHaveLength(1);
      // si se edita el presupuesto sin reenviar, la revisión deja de ser vigente
      await db.query(`UPDATE operacion_items SET precio_unitario = 51000 WHERE operacion_id = $1`, [op.id]);
      expect((await vendedor.request(`/pagos-online/operacion/${op.id}/link-de-pago`, json({}))).status).toBe(409);
    });
  });

  describe('comprobante privado', () => {
    it('se sirve con sesión (Cache-Control private) y sin sesión es 401', async () => {
      const op = await nuevaOp();
      const r = await vendedor.request(`/pagos-online/operacion/${op.id}/informar`, await formInformar({ tipo: 'sena' }, '#778899'));
      const { id } = await r.json() as { id: string };
      archivos.push(...(await pagoDe(id)).comprobantes);
      const ok = await admin.request(`/pagos-online/${id}/comprobante/0`);
      expect(ok.status).toBe(200);
      expect(ok.headers.get('content-type')).toBe('image/webp');
      expect(ok.headers.get('cache-control')).toContain('private');
      expect(ok.headers.get('cache-control')).toContain('no-store');
      expect(ok.headers.get('content-disposition')).toBe('inline');
      expect((await ok.arrayBuffer()).byteLength).toBeGreaterThan(50);
      expect((await sinSesion.request(`/pagos-online/${id}/comprobante/0`)).status).toBe(401);
      expect((await admin.request(`/pagos-online/${id}/comprobante/5`)).status).toBe(404);
    });

    it('una ruta con path traversal o fuera de uploads/privado es 404', async () => {
      const op = await nuevaOp();
      for (const ruta of ['privado/../../package.json', 'privado/comprobantes/../../../.env', '../.env', 'productos/x.webp', '/etc/passwd']) {
        const id = await informado(op.id, { comprobantes: [ruta] });
        expect((await admin.request(`/pagos-online/${id}/comprobante/0`)).status).toBe(404);
        await db.query(`DELETE FROM pagos_online WHERE id = $1`, [id]);
      }
      expect((await admin.request(`/pagos-online/no-es-uuid/comprobante/0`)).status).toBe(404);
    });
  });

  describe('notificaciones', () => {
    it('transferencia_informada solo la ve un admin; un vendedor no la lee ni la marca', async () => {
      const op = await nuevaOp();
      const id = await informado(op.id, { monto: 12345, monto_lista: 12345 });
      const deAdmin = await (await admin.request('/notificaciones')).json() as { tipo: string; id: string; data: { monto: number; pago_id: string; operacion_id: string } }[];
      const n = deAdmin.find(x => x.tipo === 'transferencia_informada' && x.id === id);
      expect(n).toBeTruthy();
      expect(n!.data).toMatchObject({ pago_id: id, operacion_id: op.id });
      expect(Number(n!.data.monto)).toBe(12345);
      const deVendedor = await (await vendedor.request('/notificaciones')).json() as { tipo: string }[];
      expect(deVendedor.some(x => x.tipo === 'transferencia_informada')).toBe(false);

      await vendedor.request('/notificaciones/vista', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tipo: 'transferencia_informada', id }) });
      expect((await pagoDe(id)).notif_leida).toBe(false);

      const m = await admin.request('/notificaciones/vista', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tipo: 'transferencia_informada', id }) });
      expect(m.status).toBe(200);
      expect((await pagoDe(id)).notif_leida).toBe(true);
    });
  });
});
