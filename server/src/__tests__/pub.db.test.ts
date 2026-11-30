import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sinDatosPersonales } from '../routes/pub.js';

describe('sinDatosPersonales', () => {
  it('quita documento_nro y email del cliente y respeta el resto', () => {
    const snap = { numero: 'PRO-1', cliente: { nombre: 'Ana', documento_nro: '123', email: 'a@b.c', telefono: '11', direccion: 'X' } };
    const r = sinDatosPersonales(snap);
    expect(r.cliente).toEqual({ nombre: 'Ana', telefono: '11', direccion: 'X' });
    expect(r.numero).toBe('PRO-1');
    expect(snap.cliente.documento_nro).toBe('123');   // no muta el original
  });
  it('tolera snapshots sin cliente', () => {
    expect(sinDatosPersonales({ a: 1 })).toEqual({ a: 1 });
    expect(sinDatosPersonales(null)).toBeNull();
  });
});

describe.skipIf(!process.env.DATABASE_URL)('links públicos', () => {
  let db: typeof import('../db.js')['db'];
  let pub: import('hono').Hono;
  const ids: { cli?: string; rem?: string; tokRem?: string } = {};

  beforeAll(async () => {
    db = (await import('../db.js')).db;
    pub = (await import('../routes/pub.js')).default;
    const { rows: [cli] } = await db.query(
      `INSERT INTO clientes (tipo_persona, nombre, apellido, documento_nro, email, telefono) VALUES ('fisica','PubTest','Priv','30111222','privado@test.com','1155550000') RETURNING id`);
    ids.cli = cli.id;
    const { rows: [rem] } = await db.query(
      `INSERT INTO remitos (numero, cliente_id, estado, token_acceso, token_acceso_at) VALUES ('R-TEST-PUB-1', $1, 'emitido', gen_random_uuid(), now()) RETURNING id, token_acceso`, [cli.id]);
    ids.rem = rem.id; ids.tokRem = rem.token_acceso;
  });
  afterAll(async () => {
    if (ids.rem) await db.query(`DELETE FROM remitos WHERE id = $1`, [ids.rem]);
    if (ids.cli) await db.query(`DELETE FROM clientes WHERE id = $1`, [ids.cli]);
  });

  it('el remito público no devuelve documento_nro ni email del cliente', async () => {
    const res = await pub.request(`/remito/${ids.tokRem}`);
    expect(res.status).toBe(200);
    const body = await res.json() as { cliente: Record<string, unknown> };
    expect(body.cliente.nombre).toBe('PubTest');
    expect(body.cliente.telefono).toBe('1155550000');
    expect(body.cliente).not.toHaveProperty('documento_nro');
    expect(body.cliente).not.toHaveProperty('email');
    expect(JSON.stringify(body)).not.toContain('30111222');
    expect(JSON.stringify(body)).not.toContain('privado@test.com');
  });

  it('revisión con n no numérico responde 404 y no 500', async () => {
    const tok = '00000000-0000-4000-8000-000000000000';
    for (const n of ['abc', '1abc', '1.5', '99999999999999']) {
      const res = await pub.request(`/presupuesto/${tok}/revisiones/${n}`);
      expect(res.status).toBe(404);
    }
  });
});
