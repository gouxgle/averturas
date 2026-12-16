/** Helpers compartidos para exportar a CSV (se abre en Excel). */

export type CeldaCsv = string | number | null | undefined | CeldaNumero;

/** Celda numérica ya formateada (p. ej. "-1500,00"): no lleva protección anti-fórmula. */
export class CeldaNumero {
  constructor(readonly texto: string) {}
  toString(): string { return this.texto; }
}
export const celdaNumero = (n: number): CeldaNumero => new CeldaNumero(numeroExcelAR(n));

/** Evita que Excel interprete un texto como fórmula (=, +, -, @, tab, CR). */
export function protegerFormula(s: string): string {
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

/** Entrecomilla la celda si trae separador, comillas o saltos de línea. */
export function escaparCelda(v: CeldaCsv, sep = ','): string {
  const s = v == null ? '' : v instanceof CeldaNumero ? v.texto : typeof v === 'number' ? String(v) : protegerFormula(String(v));
  // Con coma como separador se entrecomilla también el `;` (salida histórica de BalanceAnual).
  const especial = sep === ',' ? /["\n\r;,]/ : /["\n\r]/;
  return s.includes(sep) || especial.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Monto con coma decimal y sin separador de miles (lo que Excel AR lee como número). */
export function numeroExcelAR(n: number): string {
  return (Math.round(n * 100) / 100).toFixed(2).replace('.', ',');
}

export interface OpcionesCsv {
  sep?: string;
  /** BOM UTF-8: sin él Excel rompe las tildes. */
  bom?: boolean;
  /** Entrecomillar celdas que lo necesiten. */
  escapar?: boolean;
}

export function armarCsv(filas: CeldaCsv[][], { sep = ',', bom = false, escapar = false }: OpcionesCsv = {}): string {
  const cuerpo = filas
    .map(f => f.map(c => (escapar ? escaparCelda(c, sep) : c instanceof CeldaNumero ? c.texto : String(c ?? ''))).join(sep))
    .join('\n');
  return (bom ? '﻿' : '') + cuerpo;
}

export function descargarCsv(nombre: string, contenido: string): void {
  const url = URL.createObjectURL(new Blob([contenido], { type: 'text/csv;charset=utf-8;' }));
  const a = document.createElement('a');
  a.href = url; a.download = nombre; a.click();
  URL.revokeObjectURL(url);
}
