import { Hono } from 'hono';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { randomBytes } from 'node:crypto';
import { generateSecret, generateURI, verify as otpVerify } from 'otplib';
import QRCode from 'qrcode';
import { db } from '../db.js';
import { authMiddleware, JWT_SECRET } from '../middleware/auth.js';
import { getIp } from '../middleware/rateLimit.js';

const auth = new Hono();

export const BCRYPT_COST = 12;

// Rate limiting simple en memoria.
//  - Por IP: máx N intentos por ventana (cada intento cuenta; el login exitoso resetea).
//  - Por EMAIL: 10 FALLOS por ventana → 429. Es una ventana que vence sola (no un bloqueo
//    permanente) para que un atacante no pueda dejar afuera a un admin más de 15 minutos.
//
// Configurable por env porque en local todos los clientes comparten el bucket
// 'unknown' (sin proxy no hay x-forwarded-for), así que un par de corridas de tests
// end-to-end agotaban el límite y bloqueaban el desarrollo hasta reiniciar el
// contenedor. En prod/test NO se define la env y quedan los 5/15min de siempre.
type Bucket = { count: number; resetAt: number };
const loginAttempts = new Map<string, Bucket>();
const emailFails    = new Map<string, Bucket>();
// `|| default` y no `?? default`: docker-compose pasa la env como string VACÍO
// cuando no está en el .env, y Number('') es 0 — con ?? el límite quedaría en 0 y
// nadie podría loguearse.
const RATE_LIMIT     = Number(process.env.LOGIN_RATE_LIMIT) || 5;
const RATE_WINDOW_MS = (Number(process.env.LOGIN_RATE_WINDOW_MIN) || 15) * 60 * 1000;
const EMAIL_LIMIT    = 10;

setInterval(() => {
  const now = Date.now();
  for (const m of [loginAttempts, emailFails]) {
    for (const [k, v] of m) if (v.resetAt < now) m.delete(k);
  }
}, 5 * 60 * 1000).unref();

function checkRateLimit(ip: string): boolean {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry || entry.resetAt < now) {
    loginAttempts.set(ip, { count: 1, resetAt: now + RATE_WINDOW_MS });
    return true;
  }
  if (entry.count >= RATE_LIMIT) return false;
  entry.count++;
  return true;
}

function emailBloqueado(email: string): boolean {
  const e = emailFails.get(email);
  return !!e && e.resetAt >= Date.now() && e.count >= EMAIL_LIMIT;
}

function registrarFalloEmail(email: string) {
  const now = Date.now();
  const e = emailFails.get(email);
  if (!e || e.resetAt < now) emailFails.set(email, { count: 1, resetAt: now + RATE_WINDOW_MS });
  else e.count++;
}

function resetIntentos(ip: string, email: string) {
  loginAttempts.delete(ip);
  emailFails.delete(email);
}

const MSG_IP    = { error: 'Demasiados intentos. Esperá 15 minutos.' };
const MSG_EMAIL = { error: 'Demasiados intentos para esta cuenta, esperá 15 minutos' };

// Hash falso fijo: si el email no existe igual se corre bcrypt.compare para que la
// respuesta tarde lo mismo y no se pueda enumerar qué emails existen.
const FAKE_HASH = bcrypt.hashSync('contraseña-que-nadie-tiene', BCRYPT_COST);

interface UsuarioLogin {
  id: string; nombre: string; email: string; rol: string;
  password_hash: string; totp_activo: boolean;
}

function firmarSesion(u: { id: string; email: string; nombre: string; rol: string }) {
  const token = jwt.sign(
    { id: u.id, email: u.email, nombre: u.nombre, rol: u.rol },
    JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '12h' }
  );
  return { token, user: { id: u.id, nombre: u.nombre, email: u.email, rol: u.rol } };
}

auth.post('/login', async (c) => {
  const ip = getIp(c);
  if (!checkRateLimit(ip)) return c.json(MSG_IP, 429);

  const body = await c.req.json<{ email?: string; password?: string }>().catch(() => ({} as { email?: string; password?: string }));
  const { email, password } = body;
  if (!email || !password || typeof email !== 'string' || typeof password !== 'string') {
    return c.json({ error: 'Email y contraseña requeridos' }, 400);
  }
  const emailN = email.toLowerCase().trim();
  if (emailBloqueado(emailN)) return c.json(MSG_EMAIL, 429);

  const { rows } = await db.query(
    `SELECT id, nombre, email, password_hash, rol, totp_activo
     FROM usuarios WHERE email = $1 AND activo = true`,
    [emailN]
  );
  const user = rows[0] as UsuarioLogin | undefined;

  const ok = await bcrypt.compare(password, user?.password_hash ?? FAKE_HASH);
  if (!user || !ok) {
    registrarFalloEmail(emailN);
    return c.json({ error: 'Email o contraseña incorrectos' }, 401);
  }

  // Rehash transparente: los hashes viejos (costo 10) pasan a costo 12 al loguearse.
  if (bcrypt.getRounds(user.password_hash) < BCRYPT_COST) {
    const nuevo = await bcrypt.hash(password, BCRYPT_COST);
    await db.query(`UPDATE usuarios SET password_hash = $1 WHERE id = $2`, [nuevo, user.id]);
  }

  if (user.totp_activo) {
    // Contraseña correcta pero falta el segundo factor: todavía no se resetean los contadores.
    const desafio = jwt.sign({ id: user.id, tipo: '2fa' }, JWT_SECRET, { algorithm: 'HS256', expiresIn: '5m' });
    return c.json({ requiere_2fa: true, desafio });
  }

  resetIntentos(ip, emailN);
  return c.json(firmarSesion(user));
});

const soloDigitos6 = (s: string) => /^\d{6}$/.test(s);

async function totpValido(secret: string, codigo: string): Promise<boolean> {
  try {
    // ±1 paso de 30 s
    const r = await otpVerify({ secret, token: codigo, epochTolerance: 30 });
    return !!r.valid;
  } catch {
    return false;
  }
}

auth.post('/login/2fa', async (c) => {
  const ip = getIp(c);
  if (!checkRateLimit(ip)) return c.json(MSG_IP, 429);

  const body = await c.req.json<{ desafio?: string; codigo?: string }>().catch(() => ({} as { desafio?: string; codigo?: string }));
  if (!body.desafio || !body.codigo || typeof body.codigo !== 'string') {
    return c.json({ error: 'Código requerido' }, 400);
  }
  let id: string;
  try {
    const p = jwt.verify(body.desafio, JWT_SECRET, { algorithms: ['HS256'] }) as { id?: string; tipo?: string };
    if (p.tipo !== '2fa' || !p.id) throw new Error('tipo');
    id = p.id;
  } catch {
    return c.json({ error: 'El paso de verificación venció, ingresá de nuevo' }, 401);
  }

  const { rows } = await db.query(
    `SELECT id, nombre, email, rol, totp_secret, totp_activo, totp_recuperacion
     FROM usuarios WHERE id = $1 AND activo = true`, [id]);
  const u = rows[0];
  if (!u || !u.totp_activo || !u.totp_secret) {
    return c.json({ error: 'El paso de verificación venció, ingresá de nuevo' }, 401);
  }
  if (emailBloqueado(u.email)) return c.json(MSG_EMAIL, 429);

  const codigo = body.codigo.trim();
  let valido = false;
  if (soloDigitos6(codigo.replace(/\s/g, ''))) {
    valido = await totpValido(u.totp_secret, codigo.replace(/\s/g, ''));
  } else {
    const norm = codigo.toLowerCase().replace(/\s/g, '');
    for (const h of (u.totp_recuperacion ?? []) as string[]) {
      if (await bcrypt.compare(norm, h)) {
        // Un solo uso: se consume de forma atómica (si dos requests compiten, gana una).
        const r = await db.query(
          `UPDATE usuarios SET totp_recuperacion = array_remove(totp_recuperacion, $2)
           WHERE id = $1 AND $2 = ANY(totp_recuperacion)`, [u.id, h]);
        valido = (r.rowCount ?? 0) > 0;
        break;
      }
    }
  }
  if (!valido) {
    registrarFalloEmail(u.email);
    return c.json({ error: 'Código incorrecto' }, 401);
  }

  resetIntentos(ip, u.email);
  return c.json(firmarSesion(u));
});

auth.get('/me', authMiddleware, (c) => {
  // El middleware ya leyó nombre/rol/estado de la base.
  return c.json({ user: c.get('user') });
});

// ── Segundo factor (TOTP) opcional ────────────────────────────────────────────

auth.get('/2fa/estado', authMiddleware, async (c) => {
  const { rows } = await db.query(
    `SELECT totp_activo, totp_activado_at, COALESCE(array_length(totp_recuperacion, 1), 0) AS recuperacion
     FROM usuarios WHERE id = $1`, [c.get('user').id]);
  return c.json({
    activo: !!rows[0]?.totp_activo,
    activado_at: rows[0]?.totp_activado_at ?? null,
    codigos_recuperacion: Number(rows[0]?.recuperacion ?? 0),
  });
});

auth.post('/2fa/iniciar', authMiddleware, async (c) => {
  const u = c.get('user');
  const { rows } = await db.query(`SELECT totp_activo FROM usuarios WHERE id = $1`, [u.id]);
  if (rows[0]?.totp_activo) return c.json({ error: 'El segundo factor ya está activado' }, 400);

  const secret = generateSecret();
  await db.query(`UPDATE usuarios SET totp_secret = $1, totp_activo = false WHERE id = $2`, [secret, u.id]);
  const otpauth = generateURI({ issuer: 'Aberturas', label: u.email, secret });
  const qr = await QRCode.toDataURL(otpauth, { margin: 1, width: 240 });
  return c.json({ secret, otpauth, qr });
});

auth.post('/2fa/activar', authMiddleware, async (c) => {
  const u = c.get('user');
  const { codigo } = await c.req.json<{ codigo?: string }>().catch(() => ({} as { codigo?: string }));
  const { rows } = await db.query(`SELECT totp_secret, totp_activo FROM usuarios WHERE id = $1`, [u.id]);
  const r = rows[0];
  if (r?.totp_activo) return c.json({ error: 'El segundo factor ya está activado' }, 400);
  if (!r?.totp_secret) return c.json({ error: 'Primero iniciá la activación' }, 400);
  const limpio = String(codigo ?? '').replace(/\s/g, '');
  if (!soloDigitos6(limpio) || !(await totpValido(r.totp_secret, limpio))) {
    return c.json({ error: 'Código incorrecto' }, 400);
  }

  // 8 códigos de recuperación de un solo uso: se muestran UNA vez, se guardan los hashes.
  const codigos = Array.from({ length: 8 }, () => {
    const h = randomBytes(5).toString('hex');
    return `${h.slice(0, 5)}-${h.slice(5)}`;
  });
  const hashes = await Promise.all(codigos.map(k => bcrypt.hash(k, 10)));
  await db.query(
    `UPDATE usuarios SET totp_activo = true, totp_recuperacion = $1, totp_activado_at = now() WHERE id = $2`,
    [hashes, u.id]);
  return c.json({ activo: true, codigos_recuperacion: codigos });
});

auth.post('/2fa/desactivar', authMiddleware, async (c) => {
  const u = c.get('user');
  const ip = getIp(c);
  if (!checkRateLimit(ip)) return c.json(MSG_IP, 429);
  if (emailBloqueado(u.email)) return c.json(MSG_EMAIL, 429);
  const { clave } = await c.req.json<{ clave?: string }>().catch(() => ({} as { clave?: string }));
  if (!clave || typeof clave !== 'string') return c.json({ error: 'Ingresá tu contraseña' }, 400);

  const { rows } = await db.query(`SELECT password_hash FROM usuarios WHERE id = $1`, [u.id]);
  if (!rows[0] || !(await bcrypt.compare(clave, rows[0].password_hash))) {
    registrarFalloEmail(u.email);
    return c.json({ error: 'Contraseña incorrecta' }, 400);
  }
  await db.query(
    `UPDATE usuarios SET totp_activo = false, totp_secret = NULL, totp_recuperacion = NULL, totp_activado_at = NULL WHERE id = $1`,
    [u.id]);
  loginAttempts.delete(ip);
  return c.json({ activo: false });
});

export default auth;
