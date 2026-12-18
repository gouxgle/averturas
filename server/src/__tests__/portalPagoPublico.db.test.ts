/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { existsSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import sharp from 'sharp';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

// Portal de pago, etapa 2: endpoints públicos (GET con datos bancarios, informar transferencia con comprobante).
// MP contra un servidor falso; WhatsApp sin configurar (falla controlado). Limpia filas y archivos que crea.
describe.skipIf(!process.env.DATABASE_URL)('portal de pago: público', () => {
  let db: typeof import('../db.js')['db'];
  let app: Hono;
  let fake: Server;
  const putsPref: string[] = [];
  const envPrevio = { ...process.env };
  const archivos: string[] = [];
  let cli = '', prod = '', opA = '', opB = '', opC = '', tokA = '', tokB = '', tokC = '';
  let empresaPrevia: Record<string, unknown> | null = null;
  let idEmpresa = '';

  const configTransf = (habilitado: boolean) => db.query(
    `UPDATE empresa SET pago_transf_habilitado = $2, transf_descuento_pct = 10, banco = 'Banco Test', titular_cuenta = 'Titular Test SA',
       cuit_cuenta = '30-71234567-8', cbu = '0170099220000067797370', alias_cbu = 'aberturas.test', mp_habilitado = true, mp_sena_pct = 50, mp_cuotas_max = 3
     WHERE id = $1`, [idEmpresa, habilitado]);
  const imagen = (color: string) => sharp({ create: { width: 40, height: 40, channels: 3, background: color } }).jpeg().toBuffer();
  let ipN = 0; // IP distinta por llamada: el límite de 10/hora por IP no es lo que se prueba acá
  const informar = (tok: string, campos: Record<string, string>, archivo?: { data: Buffer; name: string; type: string }) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(campos)) fd.append(k, v);
    if (archivo) fd.append('comprobante', new File([new Uint8Array(archivo.data)], archivo.name, { type: archivo.type }));
    return app.request(`/pub/presupuesto/${tok}/transferencia`, { method: 'POST', body: fd, headers: { 'x-real-ip': `10.9.${Math.floor(++ipN / 250)}.${ipN % 250}` } });
  };
  const pagos = async (op: string) => (await db.query(`SELECT * FROM pagos_online WHERE operacion_id = $1 ORDER BY created_at`, [op])).rows;

  beforeAll(async () => {
    const mp = new Hono();
    mp.post('/checkout/preferences', async (c) => c.json({ id: 'pref-zz', init_point: 'https://mp.test/prod', sandbox_init_point: 'https://mp.test/sandbox' }));
    mp.put('/checkout/preferences/:id', (c) => { putsPref.push(c.req.param('id')); return c.json({ id: c.req.param('id') }); });
    await new Promise<void>(res => { fake = serve({ fetch: mp.fetch, port: 0, hostname: '127.0.0.1' }, () => res()) as unknown as Server; });
    process.env.MP_API_URL = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
    process.env.MP_ACCESS_TOKEN = 'TEST-x';
    process.env.MP_WEBHOOK_SECRET = 'secreto-test';
    process.env.APP_URL = 'https://app.test';
    process.env.EVOLUTION_API_URL = ''; process.env.EVOLUTION_API_KEY = ''; process.env.EVOLUTION_INSTANCE = '';

    ({ db } = await import('../db.js'));
    app = new Hono();
    app.route('/pub', (await import('../routes/pub.js')).default);

    ({ rows: [empresaPrevia] } = await db.query(`SELECT id, pago_transf_habilitado, transf_descuento_pct, banco, titular_cuenta, cuit_cuenta, cbu, alias_cbu,
      mp_habilitado, mp_sena_pct, mp_cuotas_max FROM empresa ORDER BY updated_at DESC LIMIT 1`));
    idEmpresa = empresaPrevia!.id as string;
    await configTransf(true);

    cli = (await db.query(`INSERT INTO clientes (tipo_persona, nombre, apellido) VALUES ('fisica','Test','ZzPortalPublico') RETURNING id`)).rows[0].id;
    prod = (await db.query(`INSERT INTO catalogo_productos (nombre, tipo, stock_inicial, precio_base, codigo)
      VALUES ('Ventana test portal pub','estandar',5,100000,'ZZ-PPU-1') RETURNING id`)).rows[0].id;
    const nueva = async () => {
      const id = (await db.query(
        `INSERT INTO operaciones (tipo, cliente_id, estado, fecha_validez, precio_total) VALUES ('estandar',$1,'aprobado',CURRENT_DATE,100000) RETURNING id`, [cli])).rows[0].id as string;
      await db.query(`INSERT INTO operacion_items (operacion_id, descripcion, cantidad, precio_unitario, tipo_item, producto_id)
        VALUES ($1,'Ventana',1,100000,'estandar',$2)`, [id, prod]);
      const tok = (await db.query(
        `INSERT INTO operacion_revisiones (operacion_id, revision, snapshot, contenido_hash) VALUES ($1,1,'{}'::jsonb,'x') RETURNING token`, [id])).rows[0].token as string;
      return [id, tok] as const;
    };
    [opA, tokA] = await nueva(); [opB, tokB] = await nueva(); [opC, tokC] = await nueva();
  }, 30000);

  afterAll(async () => {
    await new Promise(r => setTimeout(r, 300));
    const { rows } = await db.query(`SELECT comprobantes FROM pagos_online WHERE operacion_id = ANY($1::uuid[])`, [[opA, opB, opC]]);
    for (const r of rows) for (const ruta of r.comprobantes as string[]) archivos.push(ruta);
    for (const ruta of archivos) { const abs = path.resolve('./uploads', ruta); if (existsSync(abs)) unlinkSync(abs); }
    await db.query(`DELETE FROM actividad_log WHERE entidad_id = ANY($1::uuid[])`, [[opA, opB, opC]]);
    await db.query(`DELETE FROM pagos_online WHERE operacion_id = ANY($1::uuid[])`, [[opA, opB, opC]]);
    await db.query(`DELETE FROM tareas WHERE cliente_id = $1`, [cli]);
    await db.query(`DELETE FROM operaciones WHERE cliente_id = $1`, [cli]);
    await db.query(`DELETE FROM catalogo_productos WHERE id = $1`, [prod]);
    await db.query(`DELETE FROM clientes WHERE id = $1`, [cli]);
    if (empresaPrevia) {
      await db.query(`UPDATE empresa SET pago_transf_habilitado=$2, transf_descuento_pct=$3, banco=$4, titular_cuenta=$5, cuit_cuenta=$6, cbu=$7, alias_cbu=$8,
        mp_habilitado=$9, mp_sena_pct=$10, mp_cuotas_max=$11 WHERE id=$1`,
        [empresaPrevia.id, empresaPrevia.pago_transf_habilitado, empresaPrevia.transf_descuento_pct, empresaPrevia.banco, empresaPrevia.titular_cuenta,
          empresaPrevia.cuit_cuenta, empresaPrevia.cbu, empresaPrevia.alias_cbu, empresaPrevia.mp_habilitado, empresaPrevia.mp_sena_pct, empresaPrevia.mp_cuotas_max]);
    }
    await new Promise(r => fake.close(() => r(null)));
    for (const k of ['MP_API_URL', 'MP_ACCESS_TOKEN', 'MP_WEBHOOK_SECRET', 'APP_URL', 'EVOLUTION_API_URL', 'EVOLUTION_API_KEY', 'EVOLUTION_INSTANCE']) {
      if (envPrevio[k] === undefined) delete process.env[k]; else process.env[k] = envPrevio[k];
    }
    await db.end();
  });

  it('GET público: datos bancarios y montos por medio, sin datos personales', async () => {
    const res = await app.request(`/pub/presupuesto/${tokA}`);
    const b = await res.json() as { pago_online: Record<string, any> };
    const po = b.pago_online;
    expect(po).toMatchObject({ disponible: true, saldo: 100000, en_verificacion: 0, disponible_monto: 100000, sena_pct: 50, cuotas_max: 3, pagos: [] });
    expect(po.medios.mercadopago).toMatchObject({ habilitado: true, sena: { monto: 50000 }, total: { monto: 100000 } });
    expect(po.medios.transferencia).toMatchObject({
      habilitado: true, sena: { monto: 50000 }, total: { monto_lista: 100000, descuento_pct: 10, monto: 90000 },
      banco: 'Banco Test', titular: 'Titular Test SA', cuit: '30-71234567-8', cbu: '0170099220000067797370', alias: 'aberturas.test',
    });
    const texto = JSON.stringify(po);
    expect(texto).not.toMatch(/ZzPortalPublico|email|documento_nro|telefono/);
  });

  it('informar transferencia: monto del servidor, archivo privado guardado, hash y MP pendiente cancelada', async () => {
    // Preferencia de MP pendiente de esta operación
    await db.query(`INSERT INTO pagos_online (operacion_id, tipo, monto, estado, mp_preference_id, mp_url) VALUES ($1,'sena',50000,'pendiente','pref-zz-1','https://mp.test/x')`, [opA]);
    const img = await imagen('#ff0000');
    const res = await informar(tokA, { tipo: 'total', monto: '1', nro_operacion: 'OP-12345' }, { data: img, name: 'comp.jpg', type: 'image/jpeg' });
    expect(res.status).toBe(200);
    const b = await res.json() as { id: string; estado: string; monto: number };
    expect(b).toMatchObject({ estado: 'informado', monto: 90000 }); // total con 10 % de descuento; ignora el monto del cliente
    const [pago] = (await pagos(opA)).filter(p => p.canal === 'transferencia');
    expect(pago).toMatchObject({ estado: 'informado', tipo: 'total', origen: 'portal', nro_operacion: 'OP-12345', notif_leida: false });
    expect(Number(pago.monto)).toBe(90000);
    expect(Number(pago.monto_lista)).toBe(100000);
    expect(Number(pago.descuento_pct)).toBe(10);
    expect(pago.comprobante_hash).toMatch(/^[0-9a-f]{64}$/);
    const ruta = (pago.comprobantes as string[])[0];
    expect(ruta).toMatch(/^privado\/comprobantes\/[0-9a-f-]{36}\.webp$/);
    expect(existsSync(path.resolve('./uploads', ruta))).toBe(true);
    // la preferencia pendiente quedó cancelada
    const [pref] = (await pagos(opA)).filter(p => p.canal === 'mercadopago');
    expect(pref.estado).toBe('cancelado');
    await new Promise(r => setTimeout(r, 200));
    expect(putsPref).toContain('pref-zz-1');
    // el GET refleja lo informado y descuenta lo disponible
    const g = await (await app.request(`/pub/presupuesto/${tokA}`)).json() as { pago_online: Record<string, any> };
    expect(g.pago_online).toMatchObject({ en_verificacion: 100000, disponible: false });
    expect(g.pago_online.pagos).toEqual([expect.objectContaining({ canal: 'transferencia', estado: 'informado' })]);
  });

  it('un segundo informe con uno vigente → 409', async () => {
    const res = await informar(tokA, { tipo: 'sena' }, { data: await imagen('#00ff00'), name: 'otra.jpg', type: 'image/jpeg' });
    expect(res.status).toBe(409);
    expect((await res.json() as { error: string }).error).toBe('Ya hay un comprobante en verificación');
  });

  it('el mismo comprobante en otra operación → 409', async () => {
    const res = await informar(tokB, { tipo: 'sena' }, { data: await imagen('#ff0000'), name: 'comp.jpg', type: 'image/jpeg' });
    expect(res.status).toBe(409);
    expect((await res.json() as { error: string }).error).toBe('Este comprobante ya fue enviado antes');
    expect((await pagos(opB)).length).toBe(0);
  });

  it('un archivo que no es imagen ni PDF (aunque diga ser jpg) → 422', async () => {
    const res = await informar(tokB, { tipo: 'sena' }, { data: Buffer.from('MZ esto es un ejecutable disfrazado de foto, no una imagen real'), name: 'foto.jpg', type: 'image/jpeg' });
    expect(res.status).toBe(422);
    expect((await pagos(opB)).length).toBe(0);
  });

  it('sin comprobante → 400; tipo inválido → 400', async () => {
    expect((await informar(tokB, { tipo: 'sena' })).status).toBe(400);
    expect((await informar(tokB, { tipo: 'mitad' }, { data: await imagen('#0000ff'), name: 'a.jpg', type: 'image/jpeg' })).status).toBe(400);
  });

  it('PDF se guarda tal cual; la seña va a precio de lista', async () => {
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n zz-portal-pdf');
    const res = await informar(tokB, { tipo: 'sena' }, { data: pdf, name: 'c.pdf', type: 'application/pdf' });
    expect(res.status).toBe(200);
    expect((await res.json() as { monto: number }).monto).toBe(50000);
    const [pago] = await pagos(opB);
    expect((pago.comprobantes as string[])[0]).toMatch(/\.pdf$/);
    expect(Number(pago.descuento_pct)).toBe(0);
  });

  it('transferencia deshabilitada → 503 y el GET no trae datos bancarios', async () => {
    await configTransf(false);
    try {
      const res = await informar(tokC, { tipo: 'sena' }, { data: await imagen('#123456'), name: 'a.jpg', type: 'image/jpeg' });
      expect([409, 503]).toContain(res.status);
      expect((await pagos(opC)).length).toBe(0);
      const g = await (await app.request(`/pub/presupuesto/${tokC}`)).json() as { pago_online: Record<string, any> };
      expect(g.pago_online.medios.transferencia).toBeNull();
      expect(JSON.stringify(g.pago_online)).not.toMatch(/0170099220000067797370|aberturas\.test|Titular Test/);
    } finally { await configTransf(true); }
  });

  it('POST /pagar (MP) toma el monto de lo disponible (descuenta lo en verificación)', async () => {
    // opB tiene 50000 de seña informada: lo disponible es 50000
    const res = await app.request(`/pub/presupuesto/${tokB}/pagar`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tipo: 'total' }) });
    expect(res.status).toBe(200);
    const [mpPago] = (await pagos(opB)).filter(p => p.canal === 'mercadopago');
    expect(Number(mpPago.monto)).toBe(50000);
  });

  it('/uploads/privado/* nunca se sirve (404), tampoco con la ruta codificada', async () => {
    const { bloquearUploadsPrivados } = await import('../lib/archivosPrivados.js');
    const a = new Hono();
    a.use('/uploads/*', bloquearUploadsPrivados);
    a.get('/uploads/*', (c) => c.text('sirve'));
    expect((await a.request('/uploads/productos/x.webp')).status).toBe(200);
    for (const ruta of ['/uploads/privado/comprobantes/x.webp', '/uploads/%70rivado/comprobantes/x.webp', '/uploads/PRIVADO/x', '/uploads//privado/x'])
      expect((await a.request(ruta)).status).toBe(404);
  });

  it('leerComprobante: lee el guardado y rechaza path traversal', async () => {
    const { leerComprobante } = await import('../lib/archivosPrivados.js');
    const [pago] = (await pagos(opA)).filter(p => p.canal === 'transferencia');
    const r = await leerComprobante((pago.comprobantes as string[])[0]);
    expect(r.mime).toBe('image/webp');
    expect(r.buffer.length).toBeGreaterThan(10);
    await expect(leerComprobante('privado/../../.env')).rejects.toThrow();
    await expect(leerComprobante('productos/x.webp')).rejects.toThrow();
  });

  it('comprobante repetido: uno rechazado se puede volver a informar; informado o aprobado sigue siendo 409', async () => {
    const mismo = () => ({ data: undefined as unknown as Buffer, name: 'r.jpg', type: 'image/jpeg' });
    const img = await imagen('#336699');
    const arch = { ...mismo(), data: img };
    expect((await informar(tokC, { tipo: 'sena' }, arch)).status).toBe(200);
    await db.query(`UPDATE pagos_online SET estado = 'rechazado' WHERE operacion_id = $1 AND canal = 'transferencia'`, [opC]);
    // el mismo archivo tras el rechazo: vale
    expect((await informar(tokC, { tipo: 'sena' }, arch)).status).toBe(200);
    // con el nuevo informado, el mismo archivo otra vez → 409
    expect((await informar(tokC, { tipo: 'sena' }, arch)).status).toBe(409);
    // aprobado: el mismo archivo sigue bloqueado por comprobante repetido
    await db.query(`UPDATE pagos_online SET estado = 'aprobado' WHERE operacion_id = $1 AND estado = 'informado'`, [opC]);
    const r = await informar(tokC, { tipo: 'sena' }, arch);
    expect(r.status).toBe(409);
    expect((await r.json() as { error: string }).error).toBe('Este comprobante ya fue enviado antes');
  });

  it('un envío de ~11 MB se corta con 413 y no crea pago', async () => {
    const antes = (await pagos(opB)).length;
    const grande = Buffer.alloc(11 * 1024 * 1024, 1);
    const res = await informar(tokB, { tipo: 'sena' }, { data: grande, name: 'grande.pdf', type: 'application/pdf' });
    expect(res.status).toBe(413);
    expect((await pagos(opB)).length).toBe(antes);
  });
});
