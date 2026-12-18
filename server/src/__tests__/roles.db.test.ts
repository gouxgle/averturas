import { describe, it, expect } from 'vitest';
import { Hono } from 'hono';
import { rolesMiddleware } from '../middleware/roles.js';

// Monta el middleware con handlers dummy en los mismos paths que la API real (con prefijo /api).
function appCon(rol: string) {
  const app = new Hono();
  app.use('*', async (c, next) => { c.set('user', { id: '1', email: 'x@x', nombre: 'X', rol }); await next(); });
  app.use('/api/*', rolesMiddleware);
  app.all('/api/*', (c) => c.json({ ok: true }));
  return app;
}
const call = (rol: string, metodo: string, path: string) =>
  appCon(rol).request(path, { method: metodo, body: metodo === 'GET' ? undefined : '{}' });

describe('roles: consulta', () => {
  it('GET permitido', async () => { expect((await call('consulta', 'GET', '/api/clientes')).status).toBe(200); });
  it.each([
    ['POST', '/api/operaciones'], ['PUT', '/api/clientes/1'], ['PATCH', '/api/tareas/1/completar'],
    ['DELETE', '/api/productos/1'], ['POST', '/api/recibos'], ['POST', '/api/agenda/tareas'],
  ])('%s %s -> 403', async (m, p) => {
    const r = await call('consulta', m, p);
    expect(r.status).toBe(403);
    expect(await r.json()).toEqual({ error: 'Tu usuario es de solo consulta' });
  });
  it.each([
    ['POST', '/api/agenda/recordar'], ['POST', '/api/comentarios'],
  ])('lista blanca %s %s -> 200', async (m, p) => { expect((await call('consulta', m, p)).status).toBe(200); });
  it.each([['PATCH', '/api/notificaciones/vista'], ['PATCH', '/api/notificaciones/marcar-leidas']])(
    '%s %s -> OK sin cambios (no toca los flags globales)', async (m, p) => {
      const r = await call('consulta', m, p);
      expect(r.status).toBe(200);
      expect(await r.json()).toEqual({ ok: true, sin_cambios: true });
    });
  it.each([['DELETE', '/api/notificaciones/vista'], ['POST', '/api/notificaciones/marcar-leidas'], ['PATCH', '/api/notificaciones/otra']])(
    'consulta %s %s -> 403 (el OK sin cambios es solo para los dos PATCH)', async (m, p) => {
      expect((await call('consulta', m, p)).status).toBe(403);
    });
  it('la lista blanca no se extiende a otras acciones de comentarios', async () => {
    expect((await call('consulta', 'DELETE', '/api/comentarios/1')).status).toBe(403);
  });
  it('rol desconocido = consulta', async () => { expect((await call('raro', 'POST', '/api/recibos')).status).toBe(403); });
});

describe('roles: vendedor', () => {
  it.each([
    ['PUT', '/api/empresa'], ['PUT', '/api/configuracion/mensajes/x'], ['POST', '/api/usuarios'],
    ['POST', '/api/backups/ejecutar'], ['DELETE', '/api/productos/1'], ['DELETE', '/api/clientes/1'],
    ['DELETE', '/api/catalogo/colores/1'], ['DELETE', '/api/catalogo/proveedores/1'],
    ['POST', '/api/clientes/importar'], ['POST', '/api/stock/ajustar'], ['PUT', '/api/cobros-online/config'],
    ['DELETE', '/api/localidades/1'], ['DELETE', '/api/transportistas/1'],
  ])('%s %s -> 403', async (m, p) => {
    const r = await call('vendedor', m, p);
    expect(r.status).toBe(403);
    expect(await r.json()).toEqual({ error: 'Solo un administrador puede hacer esto' });
  });
  it.each([
    ['GET', '/api/empresa'], ['POST', '/api/operaciones'], ['POST', '/api/recibos'], ['PUT', '/api/clientes/1'],
    ['POST', '/api/clientes'], ['POST', '/api/stock/ingresar'], ['DELETE', '/api/catalogo/proveedor-precios/1'],
    ['POST', '/api/catalogo/colores'], ['DELETE', '/api/agenda/tareas/1'],
    ['POST', '/api/localidades'], ['POST', '/api/transportistas'], ['PATCH', '/api/notificaciones/vista'],
  ])('%s %s -> 200', async (m, p) => { expect((await call('vendedor', m, p)).status).toBe(200); });
});

describe('roles: admin', () => {
  it.each([
    ['PUT', '/api/empresa'], ['DELETE', '/api/productos/1'], ['POST', '/api/stock/ajustar'],
    ['POST', '/api/clientes/importar'], ['DELETE', '/api/catalogo/colores/1'], ['POST', '/api/recibos'],
  ])('%s %s -> 200', async (m, p) => { expect((await call('admin', m, p)).status).toBe(200); });
});
