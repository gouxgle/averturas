import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import type { Context, Next } from 'hono';

/**
 * Archivos privados: viven en `uploads/privado/**` y NUNCA se sirven públicamente (index.ts responde 404 a
 * `/uploads/privado/*`). Hoy: comprobantes de transferencia que sube el cliente desde el portal de pago.
 * En la base se guarda la ruta relativa a `uploads/` (ej. `privado/comprobantes/<uuid>.webp`).
 */

export const COMPROBANTE_MAX_BYTES = 10 * 1024 * 1024;
const DIR_UPLOADS = () => path.resolve('./uploads');
const DIR_PRIVADO = () => path.join(DIR_UPLOADS(), 'privado');

export class ArchivoError extends Error {
  constructor(message: string, public status: 400 | 413 | 422 = 422) { super(message); }
}

export type TipoArchivo = 'jpeg' | 'png' | 'webp' | 'heic' | 'pdf';

/** Tipo real por los primeros bytes (el nombre y el Content-Type los manda el cliente: no se confía). */
export function detectarTipo(b: Buffer): TipoArchivo | null {
  if (b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  if (b.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  if (b.subarray(4, 8).toString('latin1') === 'ftyp') {
    const marca = b.subarray(8, 12).toString('latin1');
    if (['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1', 'heif'].includes(marca)) return 'heic';
  }
  return null;
}

/** sha256 (hex) del contenido tal cual lo subió el cliente. */
export const hashContenido = (b: Buffer) => createHash('sha256').update(b).digest('hex');

export interface ComprobanteGuardado { ruta: string; hash: string; mime: 'image/webp' | 'application/pdf' }

/** Valida, convierte (imágenes → webp 1600 px q82) y guarda. `nombreOriginal` solo se usa para el mensaje de error. */
export async function guardarComprobante(buffer: Buffer, nombreOriginal = ''): Promise<ComprobanteGuardado> {
  if (!buffer.length) throw new ArchivoError('No se recibió el archivo', 400);
  if (buffer.length > COMPROBANTE_MAX_BYTES) throw new ArchivoError('El archivo supera los 10 MB', 413);
  const tipo = detectarTipo(buffer);
  if (!tipo) throw new ArchivoError(`Formato no soportado${nombreOriginal ? ` (${nombreOriginal.slice(0, 40)})` : ''}, mandá foto JPG o PDF`);
  const hash = hashContenido(buffer);

  let salida: Buffer;
  let ext: 'webp' | 'pdf';
  let mime: ComprobanteGuardado['mime'];
  if (tipo === 'pdf') { salida = buffer; ext = 'pdf'; mime = 'application/pdf'; }
  else {
    try {
      salida = await sharp(buffer)
        .rotate()
        .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 82 })
        .toBuffer();
    } catch {
      throw new ArchivoError('Formato no soportado, mandá foto JPG o PDF');
    }
    ext = 'webp'; mime = 'image/webp';
  }

  const dir = path.join(DIR_PRIVADO(), 'comprobantes');
  await mkdir(dir, { recursive: true });
  const archivo = `${randomUUID()}.${ext}`;
  await writeFile(path.join(dir, archivo), salida);
  return { ruta: `privado/comprobantes/${archivo}`, hash, mime };
}

/** Ruta absoluta de un archivo privado, o null si se sale de `uploads/privado` (path traversal) o no es válida. */
export function rutaPrivadaAbsoluta(ruta: string): string | null {
  if (typeof ruta !== 'string' || !ruta.startsWith('privado/') || ruta.includes('\0')) return null;
  const abs = path.resolve(DIR_UPLOADS(), ruta);
  return abs.startsWith(DIR_PRIVADO() + path.sep) ? abs : null;
}

/** Lee un archivo privado (la etapa 3 lo sirve con sesión). Lanza ArchivoError(400) si la ruta no es válida. */
export async function leerComprobante(ruta: string): Promise<{ buffer: Buffer; mime: string }> {
  const abs = rutaPrivadaAbsoluta(ruta);
  if (!abs) throw new ArchivoError('Ruta de archivo inválida', 400);
  const buffer = await readFile(abs);
  const mime = abs.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/webp';
  return { buffer, mime };
}

/** Middleware para `/uploads/*`: responde 404 a `uploads/privado/**` (con la ruta decodificada, por si viene `%70rivado`). */
export async function bloquearUploadsPrivados(c: Context, next: Next) {
  let ruta = c.req.path;
  try { ruta = decodeURIComponent(ruta); } catch { return c.json({ error: 'No encontrado' }, 404); }
  if (/^\/+uploads\/+(\.\/+)*privado(\/|$)/i.test(ruta.replace(/\\/g, '/'))) return c.json({ error: 'No encontrado' }, 404);
  await next();
}
