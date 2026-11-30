import { createMiddleware } from 'hono/factory';
import jwt from 'jsonwebtoken';
import { db } from '../db.js';

export interface JwtPayload {
  id: string;
  email: string;
  nombre: string;
  rol: string;
}

declare module 'hono' {
  interface ContextVariableMap {
    user: JwtPayload;
  }
}

// Sin secreto no se arranca: antes un JWT_SECRET faltante firmaba/verificaba con "undefined".
export const JWT_SECRET: string = (() => {
  const s = process.env.JWT_SECRET;
  if (!s) throw new Error('Falta la variable de entorno JWT_SECRET');
  return s;
})();

// Caché de 30 s por usuario: el rol, nombre y estado salen de la BASE (no del token), así
// desactivar a alguien o cambiarle el rol corta su sesión en segundos sin pegarle a la
// base en cada request. Los endpoints que editan usuarios llaman a invalidarCacheUsuario.
const CACHE_MS = 30_000;
const cache = new Map<string, { user: JwtPayload | null; exp: number }>();

export function invalidarCacheUsuario(id?: string) {
  if (id) cache.delete(id); else cache.clear();
}

setInterval(() => {
  const now = Date.now();
  for (const [k, v] of cache) if (v.exp < now) cache.delete(k);
}, 5 * 60 * 1000).unref();

async function usuarioVigente(id: string): Promise<JwtPayload | null> {
  const hit = cache.get(id);
  if (hit && hit.exp > Date.now()) return hit.user;
  const { rows } = await db.query(
    `SELECT id, nombre, email, rol, activo FROM usuarios WHERE id = $1`, [id]
  );
  const r = rows[0];
  const user = r && r.activo ? { id: r.id, nombre: r.nombre, email: r.email, rol: r.rol } : null;
  cache.set(id, { user, exp: Date.now() + CACHE_MS });
  return user;
}

export const authMiddleware = createMiddleware(async (c, next) => {
  const header = c.req.header('Authorization');
  if (!header?.startsWith('Bearer ')) {
    return c.json({ error: 'No autorizado' }, 401);
  }
  const token = header.slice(7);
  let payload: { id?: string; tipo?: string };
  try {
    payload = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] }) as typeof payload;
  } catch {
    return c.json({ error: 'Tu sesión venció, volvé a ingresar' }, 401);
  }
  // El desafío del segundo paso del login (tipo '2fa') no es una sesión.
  if (!payload.id || payload.tipo) {
    return c.json({ error: 'Token inválido' }, 401);
  }
  const user = await usuarioVigente(payload.id);
  if (!user) {
    return c.json({ error: 'Sesión cerrada: tu usuario está desactivado' }, 401);
  }
  c.set('user', user);
  await next();
});
