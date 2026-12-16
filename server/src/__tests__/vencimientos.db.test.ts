import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Hono } from 'hono';
import { estadoPorDias, sumarMeses } from '../lib/vencimientos.js';
import { hoyAR } from '../lib/fechas.js';

function enDias(n: number): string {
  const d = new Date(hoyAR() + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

describe('vencimientos: estado por días y suma de meses', () => {
  it('estados', () => {
    expect(estadoPorDias(30)).toBe('ok');
    expect(estadoPorDias(11)).toBe('ok');
    expect(estadoPorDias(10)).toBe('alerta');
    expect(estadoPorDias(4)).toBe('alerta');
    expect(estadoPorDias(3)).toBe('urgente');
    expect(estadoPorDias(0)).toBe('urgente');
    expect(estadoPorDias(-1)).toBe('vencido');
  });
  it('sumarMeses respeta fin de mes y cambio de año', () => {
    expect(sumarMeses('2026-01-31', 1)).toBe('2026-02-28');
    expect(sumarMeses('2026-12-15', 1)).toBe('2027-01-15');
    expect(sumarMeses('2026-03-10', 12)).toBe('2027-03-10');
  });
});

describe.skipIf(!process.env.DATABASE_URL)('vencimientos contra la base', () => {
  let db: typeof import('../db.js')['db'];
  let sync: typeof import('../lib/vencimientos.js')['sincronizarAvisosVencimientos'];
  let app: Hono;
  const creados: string[] = [];
  let rol = 'admin';

  const llamar = (metodo: string, ruta: string, body?: unknown) =>
    app.request(ruta, { method: metodo, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });

  async function crear(dias: number, extra: Record<string, unknown> = {}) {
    const { rows: [v] } = await db.query(
      `INSERT INTO vencimientos_plataforma (nombre, vence_el, periodo_meses, monto_ref) VALUES ($1, $2, $3, $4) RETURNING id`,
      ['ZZ test venc', enDias(dias), extra.periodo ?? 1, extra.monto ?? null]);
    creados.push(v.id);
    return v.id as string;
  }
  const version = async (id: string) =>
    (await (await llamar('GET', '/vencimientos')).json() as Array<{ id: string; updated_at: string }>).find(x => x.id === id)!.updated_at;
  const niveles = async (id: string) =>
    (await db.query(`SELECT nivel, notif_leida FROM vencimiento_avisos WHERE vencimiento_id = $1 ORDER BY nivel`, [id])).rows;

  beforeAll(async () => {
    ({ db } = await import('../db.js'));
    ({ sincronizarAvisosVencimientos: sync } = await import('../lib/vencimientos.js'));
    const { default: vencRoutes } = await import('../routes/vencimientos.js');
    const { default: notifRoutes } = await import('../routes/notificaciones.js');
    const { rolesMiddleware } = await import('../middleware/roles.js');
    const { rows: [u] } = await db.query(`SELECT id FROM usuarios WHERE rol = 'admin' LIMIT 1`);
    app = new Hono();
    app.use('*', async (c, next) => { c.set('user' as never, { id: u?.id ?? null, nombre: 'Test', rol } as never); await next(); });
    app.use('*', rolesMiddleware);
    app.route('/vencimientos', vencRoutes);
    app.route('/notificaciones', notifRoutes);
  });

  afterAll(async () => {
    if (creados.length) await db.query(`DELETE FROM vencimientos_plataforma WHERE id = ANY($1::uuid[])`, [creados]);
    await db.query(`DELETE FROM actividad_log WHERE entidad = 'vencimiento' AND entidad_id = ANY($1::uuid[])`, [creados]);
    await db.end();
  });

  it('un vencimiento a 2 días genera 10_dias y 3_dias una sola vez', async () => {
    const id = await crear(2);
    await sync();
    await sync();
    expect((await niveles(id)).map(a => a.nivel)).toEqual(['10_dias', '3_dias']);
  });

  it('a 8 días solo 10_dias; vencido suma vencido', async () => {
    const a = await crear(8);
    const b = await crear(-2);
    await sync();
    expect((await niveles(a)).map(x => x.nivel)).toEqual(['10_dias']);
    expect((await niveles(b)).map(x => x.nivel)).toEqual(['10_dias', '3_dias', 'vencido']);
  });

  it('GET / devuelve días y estado', async () => {
    const id = await crear(5);
    const r = await llamar('GET', '/vencimientos');
    expect(r.status).toBe(200);
    const fila = (await r.json() as Array<{ id: string; dias_restantes: number; estado: string }>).find(x => x.id === id)!;
    expect(fila.dias_restantes).toBe(5);
    expect(fila.estado).toBe('alerta');
  });

  it('renovar mueve vence_el, marca avisos leídos y no regenera los del vencimiento viejo', async () => {
    const id = await crear(2, { periodo: 3, monto: 1000 });
    const viejo = enDias(2);
    await sync();
    const r = await llamar('POST', `/vencimientos/${id}/renovar`, { nota: 'pago test', updated_at: await version(id) });
    expect(r.status).toBe(200);
    const v = await r.json() as { vence_el: string; dias_restantes: number; estado: string };
    expect(v.vence_el).toBe(sumarMeses(viejo, 3));
    expect(v.estado).toBe('ok');
    expect((await niveles(id)).every(a => a.notif_leida)).toBe(true);
    await sync();
    expect((await niveles(id)).length).toBe(2);
    const { rows: [ren] } = await db.query(`SELECT monto, to_char(vencia_el,'YYYY-MM-DD') AS vencia_el FROM vencimiento_renovaciones WHERE vencimiento_id = $1`, [id]);
    expect(Number(ren.monto)).toBe(1000);
    expect(ren.vencia_el).toBe(viejo);
    const h = await (await llamar('GET', '/vencimientos/historial')).json() as Array<{ tipo: string; nombre: string }>;
    expect(h.some(e => e.tipo === 'renovacion')).toBe(true);
    expect(h.some(e => e.tipo === 'aviso')).toBe(true);
    // un nuevo vencimiento que no avanza es inválido
    const mal = await llamar('POST', `/vencimientos/${id}/renovar`, { nuevo_vencimiento: viejo, updated_at: await version(id) });
    expect(mal.status).toBe(400);
  });

  const cuerpoPut = (venceEl: string, updated_at: string) => ({ nombre: 'ZZ test venc', vence_el: venceEl, periodo_meses: 1, updated_at });

  it('PUT con updated_at viejo: 409 y no cambia nada', async () => {
    const id = await crear(30);
    const vieja = await version(id);
    expect((await llamar('POST', `/vencimientos/${id}/renovar`, { updated_at: vieja })).status).toBe(200);
    const r = await llamar('PUT', `/vencimientos/${id}`, { ...cuerpoPut(enDias(30), vieja), nombre: 'ZZ pisado' });
    expect(r.status).toBe(409);
    const { rows: [v] } = await db.query(`SELECT nombre, to_char(vence_el,'YYYY-MM-DD') AS vence_el FROM vencimientos_plataforma WHERE id = $1`, [id]);
    expect(v.nombre).toBe('ZZ test venc');
    expect(v.vence_el).toBe(sumarMeses(enDias(30), 1));
    // con la versión vigente sí edita
    expect((await llamar('PUT', `/vencimientos/${id}`, cuerpoPut(v.vence_el, await version(id)))).status).toBe(200);
  });

  it('renovar con updated_at viejo: 409, no suma otro período', async () => {
    const id = await crear(30);
    const vieja = await version(id);
    expect((await llamar('POST', `/vencimientos/${id}/renovar`, { updated_at: vieja })).status).toBe(200);
    expect((await llamar('POST', `/vencimientos/${id}/renovar`, { updated_at: vieja })).status).toBe(409);
    const { rows } = await db.query(`SELECT 1 FROM vencimiento_renovaciones WHERE vencimiento_id = $1`, [id]);
    expect(rows).toHaveLength(1);
    expect((await llamar('POST', `/vencimientos/${id}/renovar`, {})).status).toBe(400); // sin versión
  });

  it('volver a una fecha ya usada regenera sus avisos como no leídos', async () => {
    const id = await crear(2);
    const original = enDias(2);
    await sync();
    const r = await llamar('POST', `/vencimientos/${id}/renovar`, { updated_at: await version(id) });
    expect(r.status).toBe(200);
    expect((await niveles(id)).every(a => a.notif_leida)).toBe(true);
    const p = await llamar('PUT', `/vencimientos/${id}`, cuerpoPut(original, await version(id)));
    expect(p.status).toBe(200); // el PUT ya sincroniza
    const av = await niveles(id);
    expect(av.map(a => a.nivel)).toEqual(['10_dias', '3_dias']);
    expect(av.every(a => !a.notif_leida)).toBe(true);
  });

  it('monto con más de 2 decimales: 400', async () => {
    const c = await llamar('POST', '/vencimientos', { nombre: 'ZZ test monto', vence_el: enDias(30), monto_ref: 0.005 });
    expect(c.status).toBe(400);
    const ok = await llamar('POST', '/vencimientos', { nombre: 'ZZ test monto', vence_el: enDias(30), monto_ref: 1234.56 });
    expect(ok.status).toBe(201);
    const { id } = await ok.json() as { id: string };
    creados.push(id);
    const ren = await llamar('POST', `/vencimientos/${id}/renovar`, { monto: 0.005, updated_at: await version(id) });
    expect(ren.status).toBe(400);
    // Montos diminutos que numeric(14,2) guardaría como 0 también se rechazan; los decimales normales pasan.
    expect((await llamar('POST', '/vencimientos', { nombre: 'ZZ test monto', vence_el: enDias(30), monto_ref: 0.000000001 })).status).toBe(400);
    const ok2 = await llamar('POST', '/vencimientos', { nombre: 'ZZ test monto', vence_el: enDias(30), monto_ref: 19.99 });
    expect(ok2.status).toBe(201);
    creados.push((await ok2.json() as { id: string }).id);
  });

  it('notificaciones: solo el admin ve la fuente y puede marcarla', async () => {
    const id = await crear(1);
    rol = 'admin';
    const lista = async () => (await (await llamar('GET', '/notificaciones')).json() as Array<{ tipo: string; id: string; data: { vencimiento_id?: string; nivel?: string } }>)
      .filter(n => n.tipo === 'vencimiento_plataforma' && n.data?.vencimiento_id === id);
    const admin = await lista();
    expect(admin.map(n => n.data.nivel).sort()).toEqual(['10_dias', '3_dias']);
    rol = 'vendedor';
    expect(await lista()).toHaveLength(0);
    const r = await llamar('PATCH', '/notificaciones/vista', { tipo: 'vencimiento_plataforma', id: admin[0].id });
    expect(r.status).toBe(200);
    rol = 'admin';
    expect(await lista()).toHaveLength(2); // el vendedor no pudo marcarla
    await llamar('PATCH', '/notificaciones/vista', { tipo: 'vencimiento_plataforma', id: admin[0].id });
    expect(await lista()).toHaveLength(1);
  });

  it('vendedor: 403 en GET y en POST; admin crea y da de baja', async () => {
    rol = 'vendedor';
    expect((await llamar('GET', '/vencimientos')).status).toBe(403);
    expect((await llamar('GET', '/vencimientos/historial')).status).toBe(403);
    expect((await llamar('POST', '/vencimientos', { nombre: 'x', vence_el: enDias(30) })).status).toBe(403);
    rol = 'admin';
    const c = await llamar('POST', '/vencimientos', { nombre: 'ZZ test alta', vence_el: enDias(30), periodo_meses: 12 });
    expect(c.status).toBe(201);
    const { id } = await c.json() as { id: string };
    creados.push(id);
    expect((await llamar('POST', '/vencimientos', { nombre: '', vence_el: 'mañana' })).status).toBe(400);
    // Baja con versión: sin versión 400, con versión vieja 409, con la vigente 200.
    expect((await llamar('DELETE', `/vencimientos/${id}`)).status).toBe(400);
    expect((await llamar('DELETE', `/vencimientos/${id}?updated_at=${encodeURIComponent('2000-01-01T00:00:00Z')}`)).status).toBe(409);
    expect((await llamar('DELETE', `/vencimientos/${id}?updated_at=${encodeURIComponent(await version(id))}`)).status).toBe(200);
    const lista = await (await llamar('GET', '/vencimientos')).json() as Array<{ id: string }>;
    expect(lista.some(x => x.id === id)).toBe(false);
  });
});
