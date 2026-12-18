import { createMiddleware } from 'hono/factory';

/**
 * Control de roles en las escrituras de la API autenticada (se monta DESPUÉS de authMiddleware).
 *
 * Política:
 *  - GET / HEAD / OPTIONS: siempre permitidos, para cualquier rol.
 *  - admin: todo.
 *  - vendedor: todo, EXCEPTO las reglas de SOLO_ADMIN (configuración del sistema,
 *    borrados maestros, importaciones masivas y correcciones de inventario).
 *  - consulta: ninguna escritura, EXCEPTO la lista blanca CONSULTA_PERMITIDO
 *    (acciones personales y no destructivas).
 *  - Cualquier otro rol desconocido se trata como `consulta` (el más restrictivo).
 *
 * Los paths se comparan sin el prefijo /api. `*` = un segmento, `**` = el resto del path (puede ser vacío).
 */

type Regla = { metodos: string[]; path: string };

const ESCRIBIR = ['POST', 'PUT', 'PATCH', 'DELETE'];

/** Lo único que puede escribir un usuario de solo consulta. */
export const CONSULTA_PERMITIDO: Regla[] = [
  // "Leído" / "Recordar en X": recordatorio propio por usuario (tarea_recordatorios)
  { metodos: ['POST'], path: '/agenda/recordar' },
  // Buzón de comentarios / sugerencias
  { metodos: ['POST'], path: '/comentarios' },
];

/** Lo que un vendedor NO puede hacer (solo admin). */
export const SOLO_ADMIN: Regla[] = [
  { metodos: ['POST', 'PUT', 'PATCH'], path: '/empresa' },
  { metodos: ESCRIBIR,                  path: '/configuracion/**' },
  { metodos: ESCRIBIR,                  path: '/usuarios/**' },
  { metodos: ESCRIBIR,                  path: '/backups/**' },
  { metodos: ESCRIBIR,                  path: '/mercadopago/**' },
  { metodos: ESCRIBIR,                  path: '/cobros-online/**' }, // la lectura también es solo admin (se chequea en la ruta)
  { metodos: ESCRIBIR,                  path: '/vencimientos/**' }, // vencimientos de la plataforma (la lectura también se chequea en la ruta)
  // Confirmar o rechazar una transferencia informada (genera el recibo): solo admin. Informar y mandar el link: admin y vendedor.
  { metodos: ['POST'],                  path: '/pagos-online/*/confirmar' },
  { metodos: ['POST'],                  path: '/pagos-online/*/rechazar' },
  { metodos: ['DELETE'],                path: '/productos/*' },
  { metodos: ['DELETE'],                path: '/clientes/*' },
  { metodos: ['DELETE'],                path: '/proveedores/*' },
  // Tablas de configuración del catálogo. /catalogo/proveedor-precios (listas de precios de
  // trabajo diario) queda afuera a propósito.
  ...['tipos-abertura', 'categorias', 'modelos', 'sistemas', 'colores', 'materiales', 'lineas',
      'vidrios', 'servicios', 'formas-pago', 'proveedores']
    .map((t): Regla => ({ metodos: ['DELETE'], path: `/catalogo/${t}/*` })),
  { metodos: ['POST'],                  path: '/clientes/importar' },
  { metodos: ['POST'],                  path: '/stock/ajustar' },
  // Datos de configuración sin chequeo propio: dar de alta/editar se permite (trabajo diario), borrar no.
  { metodos: ['DELETE'],                path: '/localidades/*' },
  { metodos: ['DELETE'],                path: '/transportistas/*' },
];

/** Notificaciones: sus flags de "leída" son globales (las ven todos). Un usuario de consulta no los cambia
 *  (no puede "leer" por un admin una aprobación o un reclamo), pero la respuesta es OK sin cambios para que
 *  su campanita y sus avisos no muestren errores (AvisosEmergentes ya recuerda en memoria lo que cerró). */
const NOTIFICACIONES_SIN_CAMBIOS: Regla[] = [
  { metodos: ['PATCH'], path: '/notificaciones/vista' },
  { metodos: ['PATCH'], path: '/notificaciones/marcar-leidas' },
];

function coincide(r: Regla, metodo: string, path: string): boolean {
  if (!r.metodos.includes(metodo)) return false;
  const pat = r.path.split('/');
  const seg = path.split('/');
  for (let i = 0; i < pat.length; i++) {
    if (pat[i] === '**') return true; // el resto del path (también la raíz: /usuarios)
    if (i >= seg.length) return false;
    if (pat[i] !== '*' && pat[i] !== seg[i]) return false;
  }
  return pat.length === seg.length;
}

export const rolesMiddleware = createMiddleware(async (c, next) => {
  const metodo = c.req.method.toUpperCase();
  if (metodo === 'GET' || metodo === 'HEAD' || metodo === 'OPTIONS') return next();

  const rol = c.get('user')?.rol;
  if (rol === 'admin') return next();

  const path = c.req.path.replace(/^\/api(?=\/|$)/, '').replace(/\/+$/, '') || '/';

  if (rol === 'vendedor') {
    if (SOLO_ADMIN.some(r => coincide(r, metodo, path))) {
      return c.json({ error: 'Solo un administrador puede hacer esto' }, 403);
    }
    return next();
  }

  // consulta (y cualquier rol desconocido)
  if (NOTIFICACIONES_SIN_CAMBIOS.some(r => coincide(r, metodo, path))) return c.json({ ok: true, sin_cambios: true });
  if (CONSULTA_PERMITIDO.some(r => coincide(r, metodo, path))) return next();
  return c.json({ error: 'Tu usuario es de solo consulta' }, 403);
});
