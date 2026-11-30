import { describe, it, expect } from 'vitest';
import { htmlRecibo, htmlEstadoCuenta, type ReciboPDF, type EmpresaPDF, type EstadoCuentaPDF } from '../lib/pdf.js';

const XSS = '<img src=x onerror=alert(1)>';
const empresa: EmpresaPDF = { nombre: XSS, cuit: '20-1', telefono: XSS, email: XSS, direccion: XSS };

describe('PDF: los textos de la base salen escapados', () => {
  it('recibo', () => {
    const cliente = { nombre: XSS, apellido: XSS, razon_social: XSS, tipo_persona: 'fisica', documento_nro: XSS, direccion: XSS, localidad: XSS, telefono: XSS, email: XSS };
    const recibo = {
      numero: 'REC-1', fecha: '2026-11-29', estado: 'emitido', forma_pago: XSS, referencia_pago: XSS, concepto: XSS, notas: XSS,
      monto_total: 100, descuento_pct: 0, monto_lista: 100, monto_descuento: 0, cliente, operacion: null, remito: { numero: XSS },
      items: [], created_by_nombre: XSS, cobrado_operacion: 0, total_descuentos_operacion: 0, compromiso: null,
    } as unknown as ReciboPDF;
    const html = htmlRecibo(recibo, empresa);
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });
  it('estado de cuenta', () => {
    const data = {
      cliente: { nombre: XSS, apellido: XSS, razon_social: XSS, tipo_persona: 'fisica', documento_nro: XSS, telefono: XSS, email: XSS, direccion: XSS, localidad: XSS },
      totales: { presupuestado: 1, cobrado: 0, saldo: 1 },
      movimientos: [{ fecha: '2026-11-01', tipo: 'cargo', numero: XSS, concepto: XSS, monto: 1, saldo: 1 }],
      compromisos: [{ tipo: XSS, monto: 1, fecha_vencimiento: '2026-12-01', descripcion: XSS, estado: 'pendiente', operacion: { numero: XSS }, numero_cheque: XSS, banco: XSS }],
    } as unknown as EstadoCuentaPDF;
    const html = htmlEstadoCuenta(data, empresa);
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });
});
