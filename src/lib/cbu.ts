// Espejo de server/src/lib/cbu.ts (si cambia una, copiar sobre la otra).
// Validación de CBU (22 dígitos con los dos dígitos verificadores del BCRA) y alias de CBU.

export function normalizarCbu(v: string | null | undefined): string {
  return String(v ?? '').replace(/\D/g, '');
}

function digitoVerificador(digitos: string, pesos: number[]): number {
  const suma = pesos.reduce((acc, p, i) => acc + p * Number(digitos[i]), 0);
  return (10 - (suma % 10)) % 10;
}

/** Bloque 1: banco (3) + sucursal (4) + DV. Bloque 2: cuenta (13) + DV. */
export function cbuValido(v: string | null | undefined): boolean {
  const c = normalizarCbu(v);
  if (!/^\d{22}$/.test(c)) return false;
  const dv1 = digitoVerificador(c.slice(0, 7), [7, 1, 3, 9, 7, 1, 3]);
  if (dv1 !== Number(c[7])) return false;
  const dv2 = digitoVerificador(c.slice(8, 21), [3, 9, 7, 1, 3, 9, 7, 1, 3, 9, 7, 1, 3]);
  return dv2 === Number(c[21]);
}

/** Alias: 6 a 20 caracteres, letras, números, punto o guion (sin ñ ni acentos, como en el BCRA). */
export function aliasValido(v: string | null | undefined): boolean {
  return /^[A-Za-z0-9.-]{6,20}$/.test(String(v ?? '').trim());
}
