import { describe, it, expect } from 'vitest';
import { armarCsv, celdaNumero, escaparCelda } from '../csv';

describe('csv anti-fórmulas', () => {
  it('texto que empieza con = + - @ sale con comilla', () => {
    expect(escaparCelda('=HYPERLINK("http://x","a")')).toBe('"\'=HYPERLINK(""http://x"",""a"")"');
    expect(escaparCelda('+54 11')).toBe("'+54 11");
    expect(escaparCelda('-algo')).toBe("'-algo");
    expect(escaparCelda('@SUM(1)')).toBe("'@SUM(1)");
    expect(escaparCelda('\tx')).toBe("'\tx");
    expect(escaparCelda('Juan = Pérez')).toBe('Juan = Pérez');
  });
  it('monto negativo como celdaNumero no recibe comilla', () => {
    expect(armarCsv([[celdaNumero(-1500)]], { sep: ';', escapar: true })).toBe('-1500,00');
    expect(armarCsv([[celdaNumero(-1500), 'x']], { sep: ';' })).toBe('-1500,00;x');
  });
  it('number crudo no se toca', () => {
    expect(escaparCelda(-3)).toBe('-3');
  });
});
