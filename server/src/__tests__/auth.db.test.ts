import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Hono } from 'hono';
import bcrypt from 'bcryptjs';
import { generateSync } from 'otplib';

process.env.JWT_SECRET ||= 'test-secret-auth-db';

// Login endurecido: rate limit por email, revocación, rehash a costo 12 y 2FA opcional.
describe.skipIf(!process.env.DATABASE_URL)('auth: login, revocación y 2FA', { timeout: 120_000 }, () => {
  let db: typeof import('../db.js')['db'];
  let app: Hono;
  let invalidar: (id?: string) => void;
  const SUF = `${Date.now()}`;
  const mk = (n: string) => `zz-auth-${n}-${SUF}@test.local`;
  const PASS = 'clave-de-prueba-123';
  const ids: Record<string, string> = {};
  let ipN = 0;
  const nuevaIp = () => `10.99.${Math.floor(++ipN / 250)}.${ipN % 250}`;

  const post = (path: string, body: unknown, ip = nuevaIp(), token?: string) =>
    app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-real-ip': ip, ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
  const login = (email: string, password = PASS, ip?: string) => post('/auth/login', { email, password }, ip);

  async function crear(n: string, cost = 10) {
    const hash = bcrypt.hashSync(PASS, cost);
    const r = await db.query(
      `INSERT INTO usuarios (nombre, email, password_hash, rol) VALUES ($1, $2, $3, 'admin') RETURNING id`,
      [`ZzAuth ${n}`, mk(n), hash]);
    ids[n] = r.rows[0].id;
  }

  beforeAll(async () => {
    ({ db } = await import('../db.js'));
    const mw = await import('../middleware/auth.js');
    invalidar = mw.invalidarCacheUsuario;
    app = new Hono();
    app.route('/auth', (await import('../routes/auth.js')).default);
    app.get('/protegida', mw.authMiddleware, c => c.json({ user: c.get('user') }));
    for (const n of ['ok', 'rate', 'baja', 'rehash', 'dfa']) await crear(n, n === 'rehash' ? 10 : 12);
  });

  afterAll(async () => {
    await db.query(`DELETE FROM usuarios WHERE email LIKE $1`, [`zz-auth-%-${SUF}@test.local`]);
    await db.end();
  });

  it('login ok sin 2FA devuelve token + user (shape de siempre)', async () => {
    const r = await login(mk('ok'));
    expect(r.status).toBe(200);
    const j = await r.json() as any;
    expect(Object.keys(j).sort()).toEqual(['token', 'user']);
    expect(j.user).toEqual({ id: ids.ok, nombre: 'ZzAuth ok', email: mk('ok'), rol: 'admin' });
    const p = await app.request('/protegida', { headers: { authorization: `Bearer ${j.token}` } });
    expect(p.status).toBe(200);
    const me = await app.request('/auth/me', { headers: { authorization: `Bearer ${j.token}` } });
    expect((await me.json() as any).user.id).toBe(ids.ok);
  });

  it('clave mala o email inexistente: 401 con el mismo mensaje', async () => {
    const a = await login(mk('ok'), 'mala');
    const b = await login(mk('no-existe'));
    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    expect((await a.json() as any).error).toBe((await b.json() as any).error);
  });

  it('rate limit por email: el 11º intento da 429 aunque cambie la IP', async () => {
    for (let i = 0; i < 10; i++) expect((await login(mk('rate'), 'mala')).status).toBe(401);
    const r = await login(mk('rate'), PASS);
    expect(r.status).toBe(429);
    expect((await r.json() as any).error).toMatch(/esta cuenta/);
  });

  it('usuario desactivado: 401 en ruta protegida aunque el token sea válido', async () => {
    const j = await (await login(mk('baja'))).json() as any;
    const h = { authorization: `Bearer ${j.token}` };
    expect((await app.request('/protegida', { headers: h })).status).toBe(200);
    await db.query(`UPDATE usuarios SET activo = false WHERE id = $1`, [ids.baja]);
    invalidar(ids.baja);
    const r = await app.request('/protegida', { headers: h });
    expect(r.status).toBe(401);
    expect((await r.json() as any).error).toMatch(/desactivado/);
  });

  it('rehash a costo 12 tras un login exitoso', async () => {
    const antes = await db.query(`SELECT password_hash FROM usuarios WHERE id = $1`, [ids.rehash]);
    expect(bcrypt.getRounds(antes.rows[0].password_hash)).toBe(10);
    expect((await login(mk('rehash'))).status).toBe(200);
    const despues = await db.query(`SELECT password_hash FROM usuarios WHERE id = $1`, [ids.rehash]);
    expect(bcrypt.getRounds(despues.rows[0].password_hash)).toBe(12);
    expect((await login(mk('rehash'))).status).toBe(200); // la clave sigue andando
  });

  it('flujo 2FA completo: iniciar, activar, login en dos pasos, código de recuperación de un solo uso', async () => {
    const tok = ((await (await login(mk('dfa'))).json()) as any).token as string;

    const ini = await (await post('/auth/2fa/iniciar', {}, undefined, tok)).json() as any;
    expect(ini.secret).toBeTruthy();
    expect(ini.qr).toMatch(/^data:image\/png/);
    expect(ini.otpauth).toMatch(/^otpauth:\/\/totp\//);

    // Antes de activar, el login sigue siendo normal
    expect(((await (await login(mk('dfa'))).json()) as any).token).toBeTruthy();

    expect((await post('/auth/2fa/activar', { codigo: '000000' }, undefined, tok)).status).toBe(400);
    const act = await (await post('/auth/2fa/activar', { codigo: generateSync({ secret: ini.secret }) }, undefined, tok)).json() as any;
    expect(act.activo).toBe(true);
    expect(act.codigos_recuperacion).toHaveLength(8);

    // Login: ahora pide el segundo factor y NO da token
    const l1 = await (await login(mk('dfa'))).json() as any;
    expect(l1.requiere_2fa).toBe(true);
    expect(l1.token).toBeUndefined();
    expect(l1.desafio).toBeTruthy();
    // El desafío no sirve como sesión
    expect((await app.request('/protegida', { headers: { authorization: `Bearer ${l1.desafio}` } })).status).toBe(401);

    // Código malo
    expect((await post('/auth/login/2fa', { desafio: l1.desafio, codigo: '123456' === generateSync({ secret: ini.secret }) ? '654321' : '123456' })).status).toBe(401);
    // Código TOTP correcto
    const ok = await post('/auth/login/2fa', { desafio: l1.desafio, codigo: generateSync({ secret: ini.secret }) });
    expect(ok.status).toBe(200);
    const okj = await ok.json() as any;
    expect(okj.token).toBeTruthy();
    expect(okj.user.id).toBe(ids.dfa);

    // Código de recuperación: sirve una vez
    const rec = act.codigos_recuperacion[0] as string;
    const l2 = await (await login(mk('dfa'))).json() as any;
    expect((await post('/auth/login/2fa', { desafio: l2.desafio, codigo: rec })).status).toBe(200);
    const l3 = await (await login(mk('dfa'))).json() as any;
    expect((await post('/auth/login/2fa', { desafio: l3.desafio, codigo: rec })).status).toBe(401);
    // Otro código de recuperación distinto sigue sirviendo
    expect((await post('/auth/login/2fa', { desafio: l3.desafio, codigo: act.codigos_recuperacion[1] })).status).toBe(200);

    // Desactivar pide la clave actual
    expect((await post('/auth/2fa/desactivar', { clave: 'mala' }, undefined, okj.token)).status).toBe(400);
    expect((await post('/auth/2fa/desactivar', { clave: PASS }, undefined, okj.token)).status).toBe(200);
    expect((await (await login(mk('dfa'))).json() as any).token).toBeTruthy();
  });
});
