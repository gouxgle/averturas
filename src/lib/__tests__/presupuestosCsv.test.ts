import { describe, it, expect } from 'vitest';
import { csvPresupuestos } from '../presupuestosCsv';
import { armarCsv, numeroExcelAR } from '../csv';

describe('csv', () => {
  it('monto con coma decimal', () => {
    expect(numeroExcelAR(1234.5)).toBe('1234,50');
  });
  it('escapa ; y comillas, BOM y separador ;', () => {
    const out = csvPresupuestos([{
      numero: 'PRO-00001', fechaCreacion: '01/12/2026', cliente: 'Pérez; "Don" Juan', telefono: null,
      estado: 'Anulado', total: 1000.5, cobrado: 200, descuentos: 50, saldo: 750.5, validezIso: '2026-12-31', respuesta: '', ultimoContacto: 'WhatsApp', visto: 'Sí',
    }]);
    expect(out.startsWith('﻿Número;')).toBe(true);
    const fila = out.split('\n')[1];
    expect(fila).toBe('PRO-00001;01/12/2026;"Pérez; ""Don"" Juan";;Anulado;1000,50;200,00;50,00;750,50;31/12/2026;;WhatsApp;Sí');
  });
  it('sin escapar mantiene la salida plana', () => {
    expect(armarCsv([['a', 1], []], { sep: ',' })).toBe('a,1\n');
  });
});
