import { describe, it, expect } from 'vitest';
import { cbuValido, aliasValido, normalizarCbu } from '../lib/cbu.js';

// CBUs de ejemplo calculados con el algoritmo del BCRA (no son cuentas reales).
const VALIDOS = ['0110012930001234567892', '0720007688000035987086', '0140999800000000000017'];

function armar(base7: string, cuenta13: string): string {
  const dv = (d: string, p: number[]) => (10 - (p.reduce((a, x, i) => a + x * Number(d[i]), 0) % 10)) % 10;
  const dv1 = dv(base7, [7, 1, 3, 9, 7, 1, 3]);
  const dv2 = dv(cuenta13, [3, 9, 7, 1, 3, 9, 7, 1, 3, 9, 7, 1, 3]);
  return `${base7}${dv1}${cuenta13}${dv2}`;
}

describe('cbuValido', () => {
  it('acepta CBUs con dígitos verificadores correctos', () => {
    for (const c of VALIDOS) expect(cbuValido(c), c).toBe(true);
    expect(armar('0110012', '3000123456789')).toBe(VALIDOS[0]);
  });
  it('acepta espacios y guiones', () => {
    const c = armar('0110012', '3000123456789');
    expect(cbuValido(`${c.slice(0, 8)} ${c.slice(8)}`)).toBe(true);
    expect(cbuValido(`${c.slice(0, 8)}-${c.slice(8)}`)).toBe(true);
  });
  it('rechaza un dígito verificador distinto', () => {
    const c = armar('0110012', '3000123456789');
    const mal1 = c.slice(0, 7) + String((Number(c[7]) + 1) % 10) + c.slice(8);
    const mal2 = c.slice(0, 21) + String((Number(c[21]) + 1) % 10);
    expect(cbuValido(mal1)).toBe(false);
    expect(cbuValido(mal2)).toBe(false);
  });
  it('rechaza largo incorrecto y vacíos', () => {
    const c = armar('0110012', '3000123456789');
    expect(cbuValido(c.slice(0, 21))).toBe(false);
    expect(cbuValido(c + '0')).toBe(false);
    expect(cbuValido('')).toBe(false);
    expect(cbuValido(null)).toBe(false);
    expect(cbuValido('abcdefghijklmnopqrstuv')).toBe(false);
  });
  it('normalizarCbu deja solo dígitos', () => {
    expect(normalizarCbu('0110 0123-45')).toBe('0110012345');
  });
});

describe('aliasValido', () => {
  it('acepta 6 a 20 caracteres con letras, números, punto y guion', () => {
    expect(aliasValido('mi.alias-123')).toBe(true);
    expect(aliasValido('ABCDEF')).toBe(true);
    expect(aliasValido('a'.repeat(20))).toBe(true);
  });
  it('rechaza cortos, largos y caracteres raros', () => {
    expect(aliasValido('abcde')).toBe(false);
    expect(aliasValido('a'.repeat(21))).toBe(false);
    expect(aliasValido('mi alias')).toBe(false);
    expect(aliasValido('alías.ñu')).toBe(false);
    expect(aliasValido('')).toBe(false);
    expect(aliasValido(null)).toBe(false);
  });
});
