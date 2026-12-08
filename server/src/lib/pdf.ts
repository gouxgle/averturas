import puppeteer, { type Browser } from 'puppeteer-core';
import fs from 'fs';
import path from 'path';
import { detalleFicha, esFichaConfigurada, type FilaFicha } from './configuradorAbertura.js';
import { esquemaAberturaSVG } from './esquemaAbertura.js';

const NAVY = '#031d49';
const RED  = '#e31e24';

const fmt = (n: number) =>
  `$ ${Number(n).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Escapa un valor de la base o del usuario antes de interpolarlo en el HTML del PDF. */
const esc = (s: unknown) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Maneja tanto strings ISO como objetos Date devueltos por pg para columnas DATE
const fmtFecha = (iso: string | Date | unknown) => {
  try {
    const isoStr = iso instanceof Date ? iso.toISOString() : String(iso);
    return new Date(isoStr.slice(0, 10) + 'T12:00:00').toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' });
  } catch { return String(iso); }
};

// ── Chromium compartido ──────────────────────────────────────────────────────
// Antes cada PDF lanzaba y cerraba un Chromium entero (~1 s y ~150 MB por pedido, y
// varios pedidos a la vez sumaban esos picos en un VPS de 2 GB). Ahora hay un solo
// browser: se abre con el primer PDF, cada PDF usa una pestaña propia, se generan de a
// uno (cola) y el browser se cierra tras IDLE_MS sin pedidos para devolver la RAM.
const IDLE_MS = 5 * 60 * 1000;
let browserPromise: Promise<Browser> | null = null;
let idleTimer: NodeJS.Timeout | null = null;
let cola: Promise<unknown> = Promise.resolve();

function getBrowser(): Promise<Browser> {
  if (!browserPromise) {
    const executablePath = process.env.CHROMIUM_PATH ?? '/usr/bin/chromium-browser';
    const p = puppeteer.launch({
      executablePath,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
      headless: true,
    });
    browserPromise = p;
    // Si Chromium muere o no arranca, el próximo PDF lanza uno nuevo.
    p.then(b => b.on('disconnected', () => { if (browserPromise === p) browserPromise = null; }))
      .catch(() => { if (browserPromise === p) browserPromise = null; });
  }
  return browserPromise;
}

function programarCierre() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    const p = browserPromise;
    browserPromise = null;
    p?.then(b => b.close()).catch(() => {});
  }, IDLE_MS);
  idleTimer.unref();
}

async function renderEnPestana(html: string): Promise<Buffer> {
  if (idleTimer) clearTimeout(idleTimer);
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    // El HTML lleva datos de la base/usuario: sin JavaScript y sin red (solo data:/file:/about:),
    // así un HTML inyectado no puede ejecutar nada ni pedirle cosas a servicios internos.
    await page.setJavaScriptEnabled(false);
    await page.setRequestInterception(true);
    page.on('request', req => {
      const u = req.url();
      if (u.startsWith('data:') || u.startsWith('file:') || u.startsWith('about:')) void req.continue().catch(() => {});
      else void req.abort().catch(() => {});
    });
    await page.setContent(html, { waitUntil: 'domcontentloaded' });
    const pdfBuffer = await page.pdf({
      format: 'A4',
      printBackground: true,
      margin: { top: '12mm', right: '18mm', bottom: '12mm', left: '18mm' },
    });
    return Buffer.from(pdfBuffer);
  } finally {
    await page.close().catch(() => {});
    programarCierre();
  }
}

/**
 * Renderiza un HTML a PDF A4 con el Chromium del sistema. Compartido por todos los
 * generadores; los pedidos simultáneos esperan su turno en la cola.
 */
export function renderPDF(html: string): Promise<Buffer> {
  const turno = cola.then(() => renderEnPestana(html));
  cola = turno.catch(() => {});
  return turno;
}

/** Logo embebido en base64 (Puppeteer no tiene red hacia el propio servidor). */
export function logoDataURI(archivo: 'logo2.png' | 'logochico.png'): string | null {
  try {
    return `data:image/png;base64,${fs.readFileSync(path.join(process.cwd(), 'public', archivo)).toString('base64')}`;
  } catch { return null; }
}

const PAGO_LABEL: Record<string, string> = {
  efectivo:        'Efectivo',
  transferencia:   'Transferencia bancaria',
  cheque:          'Cheque',
  tarjeta_debito:  'Tarjeta de debito',
  tarjeta_credito: 'Tarjeta de credito',
  mercadopago:     'MercadoPago',
  otro:            'Otro',
};

export interface EmpresaPDF {
  nombre: string;
  cuit: string | null;
  telefono: string | null;
  email: string | null;
  direccion: string | null;
}

interface ClientePDF {
  nombre: string | null; apellido: string | null; razon_social: string | null;
  tipo_persona: string; documento_nro: string | null;
  direccion: string | null; localidad: string | null;
  telefono: string | null; email: string | null;
}

interface ItemPDF {
  id?: string; descripcion: string; cantidad: number; monto: number; producto_nombre: string | null;
}

interface CompromisoPDF {
  monto: number; fecha_vencimiento: string; tipo: string;
}

export interface ReciboPDF {
  numero: string; fecha: string | Date; estado: string;
  forma_pago: string; referencia_pago: string | null;
  concepto: string | null; notas: string | null; monto_total: number;
  descuento_pct: number; monto_lista: number; monto_descuento: number;
  cliente: ClientePDF;
  operacion: { id?: string; numero: string; precio_total: number;
    bonificacion_tipo?: 'porcentaje' | 'monto' | null; bonificacion_valor?: number | string | null; bonificacion_motivo?: string | null } | null;
  bonificacion_presupuesto_monto?: number | string | null;
  remito: { id?: string; numero: string } | null;
  visita_tecnica?: { id: string; numero: string; fecha_visita: string | Date | null; cobro_estado: string } | null;
  items: ItemPDF[];
  created_by_nombre: string | null;
  cobrado_operacion: number;
  total_descuentos_operacion: number;
  /** Lo que las devoluciones aplicaron a la deuda de la operación (baja el saldo). */
  devuelto_a_saldo_operacion?: number;
  compromiso: CompromisoPDF | null;
  /** Última revisión enviada al cliente de la proforma vinculada, si tiene alguna. */
  proforma_revision?: number | null;
  /** Desglose cuando se cobró con varios medios. Vacío = un solo medio (forma_pago). */
  pagos?: { forma_pago: string; monto: number; referencia: string | null }[] | null;
}

function buildHTML(recibo: ReciboPDF, empresa: EmpresaPDF): string {
  const cl = recibo.cliente;
  const clienteNombre = cl.tipo_persona === 'juridica'
    ? (cl.razon_social ?? '—')
    : `${cl.apellido ?? ''} ${cl.nombre ?? ''}`.trim() || '—';

  let logoTag = '';
  try {
    const logoPath = path.join(process.cwd(), 'public', 'logo2.png');
    const logoData = fs.readFileSync(logoPath);
    logoTag = `<img src="data:image/png;base64,${logoData.toString('base64')}" alt="Logo" style="height:64px;display:block;">`;
  } catch {
    try {
      const logoPath2 = path.join(process.cwd(), 'public', 'logochico.png');
      logoTag = `<img src="data:image/png;base64,${fs.readFileSync(logoPath2).toString('base64')}" alt="Logo" style="height:60px;display:block;">`;
    } catch { /* sin logo */ }
  }

  // Firma de la empresa — PNG con fondo transparente (recortado del fondo del papel
  // en la foto original) para que se vea como tinta real sobre el documento, no como
  // un recuadro gris. Se embebe en base64: Puppeteer no tiene acceso de red al propio
  // servidor, tiene que ser un archivo local igual que el logo.
  let firmaTag = '';
  try {
    const firmaPath = path.join(process.cwd(), 'public', 'firma.png');
    const firmaData = fs.readFileSync(firmaPath);
    firmaTag = `<img src="data:image/png;base64,${firmaData.toString('base64')}" alt="Firma" style="height:49px;display:block;margin:0 auto;">`;
  } catch { /* sin firma */ }

  const montoDescuento = Number(recibo.monto_descuento ?? 0);
  const descuentoPct   = Number(recibo.descuento_pct   ?? 0);
  const montoLista     = Number(recibo.monto_lista     ?? recibo.monto_total);
  const totalDesc      = Number(recibo.total_descuentos_operacion ?? 0);

  // El recibo YA NO repite el desglose de productos del presupuesto (eso generaba
  // confusion: una tabla de items que sumaba MAS que lo cobrado en un pago parcial,
  // como si el cliente hubiera pagado esos importes). En su lugar referencia numero
  // y revision de la proforma — el desglose se consulta ahi, no en el comprobante de
  // pago. Mismo criterio que ImprimirRecibo.tsx: los dos disenos tienen que coincidir.
  const proformaNumero = recibo.operacion?.numero ? recibo.operacion.numero.replace(/^OP-/, 'PRO-') : null;
  const detalleProformaHTML = recibo.operacion ? `
    <div style="margin-bottom:20px;padding:10px 12px;border:1px solid #e5e7eb;border-radius:6px;background:#f9fafb;">
      <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#888;margin-bottom:4px;">Detalle de proforma</div>
      <div style="font-size:13px;color:#333;">
        <strong>${esc(proformaNumero)}</strong>${recibo.proforma_revision ? ` &mdash; Rev. ${esc(recibo.proforma_revision)}` : ''}
      </div>
      <div style="font-size:10.5px;color:#888;margin-top:4px;">
        El detalle de productos y servicios esta en la proforma &mdash; este recibo certifica el pago, no lo repite.
      </div>
    </div>
  ` : '';

  // Forma(s) de pago. Con un solo medio se imprime igual que siempre; con varios se
  // lista cada uno con su monto y se cierra con la suma, para que quede claro que el
  // total del recibo es la suma de los medios y no un importe suelto.
  const pagosLista = recibo.pagos ?? [];
  const pagoCombinado = pagosLista.length > 1;
  const pagosHTML = pagoCombinado ? `
    <div style="color:#888;font-size:10px;text-transform:uppercase;letter-spacing:1px;">Medios de pago</div>
    <table style="margin-top:3px;margin-left:auto;border-collapse:collapse;">
      ${pagosLista.map(p => `
        <tr>
          <td style="font-size:11.5px;color:#333;padding:1px 0;text-align:left;">
            ${esc(PAGO_LABEL[p.forma_pago] ?? p.forma_pago)}${p.referencia ? `<span style="color:#777;"> &middot; Ref: ${esc(p.referencia)}</span>` : ''}
          </td>
          <td style="font-size:12px;color:${NAVY};font-weight:700;font-family:monospace;padding:1px 0 1px 14px;text-align:right;white-space:nowrap;">
            ${fmt(Number(p.monto))}
          </td>
        </tr>
      `).join('')}
      <tr>
        <td style="font-size:10.5px;color:#888;padding:4px 0 0;text-align:left;border-top:1px solid #d9d9d9;">Total</td>
        <td style="font-size:12.5px;color:${NAVY};font-weight:900;font-family:monospace;padding:4px 0 0 14px;text-align:right;border-top:1px solid #d9d9d9;white-space:nowrap;">
          ${fmt(pagosLista.reduce((a, p) => a + Number(p.monto), 0))}
        </td>
      </tr>
    </table>
  ` : `
    <div style="color:#888;font-size:10px;text-transform:uppercase;letter-spacing:1px;">Forma de pago</div>
    <div style="color:${NAVY};font-size:14px;font-weight:700;margin-top:2px;">${esc(PAGO_LABEL[recibo.forma_pago] ?? recibo.forma_pago)}</div>
    ${recibo.referencia_pago ? `<div style="color:#555;font-size:11px;margin-top:2px;">Ref: ${esc(recibo.referencia_pago)}</div>` : ''}
  `;

  // Detalle del relevamiento que se esta cobrando (sin acentos, igual que el resto del PDF server-side)
  const vt = recibo.visita_tecnica;
  const visitaHTML = vt ? `
    <div style="border:1px solid #d9d9d9;border-radius:6px;background:#fafafa;padding:10px 12px;margin-bottom:14px;">
      <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#888;margin-bottom:4px;">Visita de Relevamiento de Datos</div>
      <div style="font-size:12px;color:#333;">
        <strong>${esc(vt.numero)}</strong>${vt.fecha_visita ? ` &middot; Fecha prevista: ${fmtFecha(vt.fecha_visita)}` : ''}
      </div>
      ${cl.direccion ? `<div style="font-size:11px;color:#666;margin-top:2px;">Domicilio: ${esc([cl.direccion, cl.localidad].filter(Boolean).join(', '))}</div>` : ''}
      <div style="font-size:10px;color:#888;margin-top:4px;">
        Este importe se acredita al presupuesto que se genere a partir de este relevamiento.
      </div>
    </div>
  ` : '';

  // Bonificacion acordada en el presupuesto (se muestra aparte de la de la forma de pago).
  const bonifPres = Math.min(Number(recibo.bonificacion_presupuesto_monto ?? 0), montoDescuento);
  const bonifPago = Math.round((montoDescuento - bonifPres) * 100) / 100;
  const opB = recibo.operacion;
  const rotuloPres = opB?.bonificacion_tipo && Number(opB.bonificacion_valor) > 0
    ? (opB.bonificacion_tipo === 'porcentaje' ? `${Number(opB.bonificacion_valor)}%` : fmt(Number(opB.bonificacion_valor))) : '';
  const tituloDescuento = bonifPres > 0
    ? 'Bonificacion aplicada'
    : `Bonificacion ${descuentoPct % 1 === 0 ? descuentoPct.toFixed(0) : descuentoPct.toFixed(1)}% aplicada`;
  const desgloseBonifHTML = bonifPres > 0 ? `
      <div style="display:flex;justify-content:space-between;font-size:11px;color:#6d28d9;margin-bottom:3px;">
        <span>Bonificacion acordada en presupuesto${proformaNumero ? ` ${esc(proformaNumero)}` : ''}${rotuloPres ? ` (${esc(rotuloPres)}${opB?.bonificacion_motivo ? ` &mdash; ${esc(opB.bonificacion_motivo)}` : ''})` : ''}</span>
        <span>-${fmt(bonifPres)}</span>
      </div>
      ${bonifPago > 0.009 ? `<div style="display:flex;justify-content:space-between;font-size:11px;color:#6d28d9;margin-bottom:3px;">
        <span>Bonificacion por forma de pago${descuentoPct > 0 ? ` (${descuentoPct}%)` : ''}</span><span>-${fmt(bonifPago)}</span>
      </div>` : ''}` : '';

  const descuentoHTML = montoDescuento > 0 ? `
    <div style="background:#f5f0ff;border:1px solid #ddd6fe;border-radius:8px;padding:10px 14px;margin-bottom:16px;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
        <span style="font-size:12px;color:#7c3aed;font-weight:700;">
          ${tituloDescuento}
        </span>
        <span style="font-size:12px;color:#7c3aed;font-weight:700;">Ahorro: ${fmt(montoDescuento)}</span>
      </div>
      ${desgloseBonifHTML}
      ${recibo.operacion ? `
        <div style="display:flex;justify-content:space-between;font-size:11px;color:#888;margin-bottom:4px;">
          <span>Total del presupuesto sin descuento</span><span>${fmt(Number(recibo.operacion.precio_total))}</span>
        </div>
      ` : ''}
      <div style="display:flex;justify-content:space-between;font-size:11px;color:#666;">
        <span>Sin bonificacion pagaria</span>
        <span style="text-decoration:line-through;color:#999;">${fmt(montoLista)}</span>
      </div>
      <div style="display:flex;justify-content:space-between;font-size:11px;color:#555;margin-top:2px;">
        <span>Con bonificacion paga</span>
        <span style="font-weight:600;color:#7c3aed;">${fmt(Number(recibo.monto_total))}</span>
      </div>
    </div>
  ` : '';

  let operacionHTML = '';
  if (recibo.operacion) {
    const saldo = Math.max(0,
      Number(recibo.operacion.precio_total)
      - Number(recibo.cobrado_operacion ?? 0)
      - totalDesc
      - Number(recibo.devuelto_a_saldo_operacion ?? 0)
    );
    const fvStr = recibo.compromiso?.fecha_vencimiento
      ? fmtFecha(recibo.compromiso.fecha_vencimiento)
      : null;
    operacionHTML = `
      <div style="padding-top:10px;border-top:1px solid #eee;margin-bottom:20px;">
        <div style="display:flex;gap:40px;flex-wrap:wrap;">
          ${!montoDescuento ? `
            <div>
              <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#aaa;margin-bottom:2px;">Total del presupuesto (referencia)</div>
              <div style="font-size:12px;font-weight:400;color:#777;">${fmt(Number(recibo.operacion.precio_total))}</div>
            </div>
          ` : ''}
          ${saldo >= 0.01 ? `
            <div>
              <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#888;margin-bottom:2px;">Saldo pendiente</div>
              <div style="font-size:13px;font-weight:700;color:${RED};">${fmt(saldo)}</div>
            </div>
          ` : ''}
          ${fvStr ? `
            <div>
              <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#888;margin-bottom:2px;">Se compromete a pagar el</div>
              <div style="font-size:14px;font-weight:700;color:${NAVY};">${fvStr}</div>
            </div>
          ` : ''}
        </div>
      </div>
    `;
  }

  const contactParts = [
    empresa.cuit ? `CUIT: ${esc(empresa.cuit)}` : null,
    empresa.telefono ? `Tel: ${esc(empresa.telefono)}` : null,
    empresa.email ? esc(empresa.email) : null,
  ].filter(Boolean).join(' &nbsp;|&nbsp; ');

  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: Arial, 'Helvetica Neue', sans-serif; background: white; color: #333; }
</style>
</head>
<body>
<div style="max-width:750px;margin:0 auto;padding:14px 20px;background:white;min-height:273mm;display:flex;flex-direction:column;">

  <!-- Header: logo+datos izq, RECIBO der -->
  <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:20px;margin-bottom:12px;">
    <div style="flex:1;">
      <div style="display:flex;justify-content:center;margin-bottom:10px;">${logoTag}</div>
      <div style="height:1px;background:#e5e7eb;margin-bottom:8px;"></div>
      <div style="font-size:10.5px;color:#555;">
        ${contactParts}
      </div>
      ${empresa.direccion ? `<div style="font-size:10.5px;color:#555;margin-top:2px;">${esc(empresa.direccion)}</div>` : ''}
    </div>
    <div style="width:1px;background:#d1d5db;align-self:stretch;margin:4px 0;"></div>
    <div style="text-align:right;min-width:170px;">
      <div style="color:${RED};font-size:40px;font-weight:900;letter-spacing:3px;line-height:1;text-transform:uppercase;font-family:Georgia,serif;">Recibo</div>
      <div style="color:${NAVY};font-weight:800;font-size:16px;margin-top:8px;">${esc(recibo.numero)}</div>
      <div style="font-size:11px;color:#555;margin-top:10px;">
        <strong style="color:${NAVY};">Fecha:</strong> ${fmtFecha(recibo.fecha)}
      </div>
      ${recibo.operacion ? `<div style="font-size:11px;color:#555;margin-top:4px;">Ref. proforma: <strong style="color:${NAVY};">${esc(proformaNumero)}${recibo.proforma_revision ? ` (Rev. ${esc(recibo.proforma_revision)})` : ''}</strong></div>` : ''}
      ${recibo.remito    ? `<div style="font-size:11px;color:#555;margin-top:4px;">Ref. remito: <strong style="color:${NAVY};">${esc(recibo.remito.numero)}</strong></div>` : ''}
    </div>
  </div>

  <!-- Doble barra navy -->
  <div style="height:4px;background:${NAVY};"></div>
  <div style="height:1px;background:#3a5fad;margin-bottom:14px;"></div>

  <!-- Cliente -->
  <div style="background:#f8f9fa;border-radius:8px;padding:8px 12px;margin-bottom:14px;border-left:4px solid ${NAVY};">
    <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#888;margin-bottom:4px;">Recibimos de</div>
    <div style="display:flex;align-items:baseline;gap:16px;">
      <span style="font-size:15px;font-weight:700;color:#1a1a1a;">${esc(clienteNombre)}</span>
      ${cl.documento_nro ? `<span style="font-size:11px;color:#555;">${cl.tipo_persona === 'juridica' ? 'CUIT' : 'DNI'}: ${esc(cl.documento_nro)}</span>` : ''}
    </div>
    ${(cl.telefono || cl.email) ? `
      <div style="display:flex;gap:18px;font-size:11px;color:#555;margin-top:2px;">
        ${cl.telefono ? `<span>Tel: ${esc(cl.telefono)}</span>` : ''}
        ${cl.email    ? `<span>${esc(cl.email)}</span>` : ''}
      </div>
    ` : ''}
    ${(cl.direccion || cl.localidad) ? `
      <div style="font-size:11px;color:#555;margin-top:1px;">${esc([cl.direccion, cl.localidad].filter(Boolean).join(', '))}</div>
    ` : ''}
  </div>

  <!-- Monto grande -->
  <div style="border:2px solid ${NAVY};border-radius:10px;padding:10px 16px;display:flex;align-items:center;justify-content:space-between;margin-bottom:14px;">
    <div>
      <div style="color:#888;font-size:10px;text-transform:uppercase;letter-spacing:1px;">Importe de este recibo</div>
      <div style="color:${NAVY};font-size:28px;font-weight:900;font-family:monospace;margin-top:2px;">${fmt(Number(recibo.monto_total))}</div>
    </div>
    <div style="text-align:right;">
      ${pagosHTML}
    </div>
  </div>

  <!-- Concepto -->
  ${recibo.concepto ? `
    <div style="margin-bottom:12px;">
      <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#888;margin-bottom:3px;">Concepto</div>
      <div style="font-size:12px;color:#333;">${esc(recibo.concepto)}</div>
    </div>
  ` : ''}

  <!-- Visita tecnica -->
  ${visitaHTML}

  <!-- Detalle de proforma (referencia, sin desglose de items) -->
  ${detalleProformaHTML}

  <!-- Bonificacion -->
  ${descuentoHTML}

  <!-- Operacion + saldo -->
  ${operacionHTML}

  <!-- Notas -->
  ${recibo.notas ? `
    <div style="border:1px solid #ddd;border-radius:6px;padding:8px 12px;margin-bottom:16px;">
      <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#888;margin-bottom:3px;">Notas</div>
      <div style="font-size:12px;color:#444;">${esc(recibo.notas)}</div>
    </div>
  ` : ''}

  <!-- Firma -->
  <div style="display:grid;grid-template-columns:1fr 1fr;gap:40px;margin-top:20px;">
    <div style="text-align:center;">
      <div style="height:42px;display:flex;align-items:flex-end;justify-content:center;">${firmaTag}</div>
      <div style="border-top:1px solid #999;padding-top:10px;font-size:11px;color:#555;">
        Firma &mdash; ${esc(empresa.nombre)}${recibo.created_by_nombre ? ` (${esc(recibo.created_by_nombre)})` : ''}
      </div>
    </div>
    <div style="text-align:center;">
      <div style="height:42px;"></div>
      <div style="border-top:1px solid #999;padding-top:8px;font-size:11px;color:#555;">
        Firma y aclaracion &mdash; Cliente
      </div>
    </div>
  </div>

  <!-- Footer navy -->
  <div style="margin-top:auto;background:${NAVY};padding:10px 24px;display:flex;justify-content:center;flex-wrap:wrap;gap:0 28px;font-size:10px;color:#bfdbfe;">
    ${empresa.telefono  ? `<span>&#128222; ${esc(empresa.telefono)}</span>` : ''}
    ${empresa.email     ? `<span>&#9993; ${esc(empresa.email)}</span>` : ''}
    ${empresa.direccion ? `<span>&#128205; ${esc(empresa.direccion)}</span>` : ''}
  </div>

</div>
</body>
</html>`;
}

// ─── Estado de Cuenta PDF ────────────────────────────────────────────────────

export interface EstadoCuentaPDF {
  cliente: {
    nombre: string | null; apellido: string | null; razon_social: string | null;
    tipo_persona: string; documento_nro: string | null;
    telefono: string | null; email: string | null;
    direccion: string | null; localidad: string | null;
  };
  totales: { presupuestado: number; cobrado: number; saldo: number };
  movimientos: Array<{
    fecha: string; tipo: 'cargo' | 'abono'; numero: string;
    concepto: string; monto: number; saldo: number;
  }>;
  compromisos: Array<{
    tipo: string; monto: number; fecha_vencimiento: string;
    descripcion: string | null; estado: string;
    operacion: { numero: string } | null;
    numero_cheque: string | null; banco: string | null;
  }>;
}

function buildEstadoCuentaHTML(data: EstadoCuentaPDF, empresa: EmpresaPDF): string {
  const cl = data.cliente;
  const clienteNombre = cl.tipo_persona === 'juridica'
    ? (cl.razon_social ?? '—')
    : `${cl.apellido ?? ''} ${cl.nombre ?? ''}`.trim() || '—';

  let logoTag = '';
  try {
    const logoPath = path.join(process.cwd(), 'public', 'logochico.png');
    const logoData = fs.readFileSync(logoPath);
    logoTag = `<img src="data:image/png;base64,${logoData.toString('base64')}" alt="Logo" style="height:34px;margin-right:10px;">`;
  } catch { /* sin logo */ }

  const { presupuestado, cobrado, saldo } = data.totales;
  const pct = presupuestado > 0 ? Math.min(100, Math.round(cobrado / presupuestado * 100)) : 0;
  const saldado = Math.abs(saldo) <= 0.01;
  const saldoColor = saldado ? '#059669' : '#d97706';
  const hoy = new Date().toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' });

  const COMP_TIPO: Record<string, string> = {
    cuota: 'Cuota', cheque: 'Cheque', efectivo_futuro: 'Efectivo futuro', transferencia: 'Transferencia',
  };

  const compsPendientes = data.compromisos.filter(c => c.estado === 'pendiente' || c.estado === 'vencido');

  const movHTML = data.movimientos.length > 0 ? `
    <div style="margin-bottom:20px;">
      <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#888;margin-bottom:8px;">Cuenta Corriente</div>
      <table style="width:100%;border-collapse:collapse;">
        <thead>
          <tr style="background:#f0f0f0;">
            <th style="text-align:left;padding:6px 8px;font-size:10px;font-weight:600;color:#555;">Fecha</th>
            <th style="text-align:left;padding:6px 8px;font-size:10px;font-weight:600;color:#555;">Comprobante</th>
            <th style="text-align:left;padding:6px 8px;font-size:10px;font-weight:600;color:#555;">Concepto</th>
            <th style="text-align:right;padding:6px 8px;font-size:10px;font-weight:600;color:#555;">Cargo</th>
            <th style="text-align:right;padding:6px 8px;font-size:10px;font-weight:600;color:#555;">Abono</th>
            <th style="text-align:right;padding:6px 8px;font-size:10px;font-weight:600;color:#555;">Saldo</th>
          </tr>
        </thead>
        <tbody>
          ${data.movimientos.map((m, i) => `
            <tr style="background:${i % 2 === 0 ? 'white' : '#f8f9fa'};">
              <td style="padding:6px 8px;font-size:11px;color:#555;border-bottom:1px solid #eee;">${fmtFecha(m.fecha)}</td>
              <td style="padding:6px 8px;font-size:11px;font-weight:600;color:${m.tipo === 'abono' ? '#059669' : '#1a1a1a'};border-bottom:1px solid #eee;">${esc(m.numero)}</td>
              <td style="padding:6px 8px;font-size:11px;color:#555;border-bottom:1px solid #eee;">${esc(m.concepto)}</td>
              <td style="padding:6px 8px;font-size:11px;text-align:right;font-family:monospace;border-bottom:1px solid #eee;">${m.tipo === 'cargo' ? fmt(m.monto) : ''}</td>
              <td style="padding:6px 8px;font-size:11px;text-align:right;font-family:monospace;border-bottom:1px solid #eee;color:#059669;">${m.tipo === 'abono' ? fmt(m.monto) : ''}</td>
              <td style="padding:6px 8px;font-size:11px;text-align:right;font-family:monospace;font-weight:700;border-bottom:1px solid #eee;color:${m.saldo <= 0.01 ? '#059669' : '#1a1a1a'};">${fmt(Math.max(0, m.saldo))}</td>
            </tr>
          `).join('')}
        </tbody>
        <tfoot>
          <tr style="background:#f0f0f0;">
            <td colspan="3" style="padding:6px 8px;font-size:11px;font-weight:700;color:#555;">SALDO ACTUAL</td>
            <td style="padding:6px 8px;font-size:11px;text-align:right;font-family:monospace;font-weight:700;color:#1a1a1a;">${fmt(presupuestado)}</td>
            <td style="padding:6px 8px;font-size:11px;text-align:right;font-family:monospace;font-weight:700;color:#059669;">${fmt(cobrado)}</td>
            <td style="padding:6px 8px;font-size:11px;text-align:right;font-family:monospace;font-weight:700;color:${saldoColor};">${fmt(Math.max(0, saldo))}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  ` : '';

  const compHTML = compsPendientes.length > 0 ? `
    <div style="margin-bottom:20px;">
      <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#888;margin-bottom:8px;">Compromisos de Pago Pendientes</div>
      <table style="width:100%;border-collapse:collapse;">
        <thead>
          <tr style="background:#f0f0f0;">
            <th style="text-align:left;padding:6px 8px;font-size:10px;font-weight:600;color:#555;">Tipo</th>
            <th style="text-align:left;padding:6px 8px;font-size:10px;font-weight:600;color:#555;">Vencimiento</th>
            <th style="text-align:left;padding:6px 8px;font-size:10px;font-weight:600;color:#555;">Detalle</th>
            <th style="text-align:right;padding:6px 8px;font-size:10px;font-weight:600;color:#555;">Monto</th>
          </tr>
        </thead>
        <tbody>
          ${compsPendientes.map((comp, i) => {
            // fecha_vencimiento es columna DATE de Postgres → pg la devuelve como objeto Date,
            // no como string (ver convención "Columnas DATE" en CLAUDE.md). Un .slice() directo
            // sobre eso tira TypeError sin capturar → 500 en cualquier cliente con compromisos
            // pendientes. Normalizar primero, igual que ya hace fmtFecha() más arriba en este archivo.
            const vencRaw = comp.fecha_vencimiento as unknown;
            const vencISO = vencRaw instanceof Date ? vencRaw.toISOString() : String(vencRaw);
            const isVencido = comp.estado === 'vencido' || (comp.estado === 'pendiente' && new Date(vencISO.slice(0, 10) + 'T12:00:00') < new Date());
            const detalle = [comp.descripcion, comp.banco, comp.numero_cheque ? 'Ch. ' + comp.numero_cheque : null, comp.operacion ? 'Op. ' + comp.operacion.numero : null].filter(Boolean).join(' · ') || '—';
            return `
              <tr style="background:${isVencido ? '#fff5f5' : i % 2 === 0 ? 'white' : '#f8f9fa'};">
                <td style="padding:6px 8px;font-size:11px;color:#555;border-bottom:1px solid #eee;">${esc(COMP_TIPO[comp.tipo] ?? comp.tipo)}</td>
                <td style="padding:6px 8px;font-size:11px;font-weight:600;color:${isVencido ? '#dc2626' : '#1a1a1a'};border-bottom:1px solid #eee;">${fmtFecha(comp.fecha_vencimiento)}${isVencido ? ' &#9888;' : ''}</td>
                <td style="padding:6px 8px;font-size:11px;color:#555;border-bottom:1px solid #eee;">${esc(detalle)}</td>
                <td style="padding:6px 8px;font-size:11px;text-align:right;font-family:monospace;font-weight:700;color:${isVencido ? '#dc2626' : '#1a1a1a'};border-bottom:1px solid #eee;">${fmt(Number(comp.monto))}</td>
              </tr>
            `;
          }).join('')}
        </tbody>
      </table>
    </div>
  ` : '';

  const footerParts = esc([empresa.nombre, empresa.cuit ? `CUIT ${empresa.cuit}` : null, empresa.telefono ? `Tel: ${empresa.telefono}` : null, empresa.email, empresa.direccion].filter(Boolean).join(' · '));

  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: Arial, sans-serif; background: white; color: #333; }
</style>
</head>
<body>
<div style="max-width:750px;margin:0 auto;padding:32px 40px;background:white;min-height:297mm;">

  <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:24px;">
    <div>
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:4px;">
        ${logoTag}
        <div style="color:${NAVY};font-size:15px;font-weight:900;">${esc(empresa.nombre)}</div>
      </div>
      ${empresa.cuit     ? `<div style="color:#555;font-size:11px;">CUIT: ${esc(empresa.cuit)}</div>` : ''}
      ${empresa.telefono ? `<div style="color:#555;font-size:11px;">Tel: ${esc(empresa.telefono)}</div>` : ''}
      ${empresa.email    ? `<div style="color:#555;font-size:11px;">${esc(empresa.email)}</div>` : ''}
      ${empresa.direccion? `<div style="color:#555;font-size:11px;">${esc(empresa.direccion)}</div>` : ''}
    </div>
    <div style="text-align:right;">
      <div style="color:${NAVY};font-size:22px;font-weight:900;letter-spacing:1px;">ESTADO DE CUENTA</div>
      <div style="color:#666;font-size:11px;margin-top:4px;">Generado: ${hoy}</div>
    </div>
  </div>

  <div style="background:${NAVY};height:2px;margin-bottom:20px;"></div>

  <div style="background:#f8f9fa;border-radius:8px;padding:10px 14px;margin-bottom:20px;border-left:4px solid ${NAVY};">
    <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#888;margin-bottom:4px;">Cliente</div>
    <div style="display:flex;align-items:baseline;gap:16px;">
      <span style="font-size:15px;font-weight:700;color:#1a1a1a;">${esc(clienteNombre)}</span>
      ${cl.documento_nro ? `<span style="font-size:11px;color:#555;">${cl.tipo_persona === 'juridica' ? 'CUIT' : 'DNI'}: ${esc(cl.documento_nro)}</span>` : ''}
    </div>
    ${(cl.telefono || cl.email) ? `
      <div style="display:flex;gap:18px;font-size:11px;color:#555;margin-top:2px;">
        ${cl.telefono ? `<span>Tel: ${esc(cl.telefono)}</span>` : ''}
        ${cl.email    ? `<span>${esc(cl.email)}</span>` : ''}
      </div>
    ` : ''}
    ${(cl.direccion || cl.localidad) ? `<div style="font-size:11px;color:#555;margin-top:1px;">${esc([cl.direccion, cl.localidad].filter(Boolean).join(', '))}</div>` : ''}
  </div>

  <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:12px;margin-bottom:24px;">
    <div style="background:#f8f9fa;border-radius:8px;padding:12px 14px;border:1px solid #e5e7eb;">
      <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#888;margin-bottom:4px;">Total Facturado</div>
      <div style="font-size:18px;font-weight:900;color:#1a1a1a;font-family:monospace;">${fmt(presupuestado)}</div>
    </div>
    <div style="background:#f0fdf4;border-radius:8px;padding:12px 14px;border:1px solid #bbf7d0;">
      <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#888;margin-bottom:4px;">Total Cobrado</div>
      <div style="font-size:18px;font-weight:900;color:#059669;font-family:monospace;">${fmt(cobrado)}</div>
      <div style="font-size:10px;color:#059669;margin-top:2px;">${pct}% del total</div>
    </div>
    <div style="background:${saldado ? '#f0fdf4' : '#fffbeb'};border-radius:8px;padding:12px 14px;border:1px solid ${saldado ? '#bbf7d0' : '#fde68a'};">
      <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#888;margin-bottom:4px;">Saldo Pendiente</div>
      <div style="font-size:18px;font-weight:900;color:${saldoColor};font-family:monospace;">${fmt(Math.max(0, saldo))}</div>
      <div style="font-size:10px;color:${saldoColor};margin-top:2px;">${saldado ? 'Sin deuda' : 'Pendiente de cobro'}</div>
    </div>
  </div>

  ${movHTML}
  ${compHTML}

  <div style="border-top:2px solid ${RED};margin-top:28px;padding-top:12px;text-align:center;font-size:10px;color:#999;">
    ${footerParts}
  </div>

</div>
</body>
</html>`;
}

export async function generarPDFEstadoCuenta(data: EstadoCuentaPDF, empresa: EmpresaPDF): Promise<Buffer> {
  return renderPDF(buildEstadoCuentaHTML(data, empresa));
}

// ─── Recibo PDF ───────────────────────────────────────────────────────────────

export async function generarPDFRecibo(recibo: ReciboPDF, empresa: EmpresaPDF): Promise<Buffer> {
  return renderPDF(buildHTML(recibo, empresa));
}

// ─── Compras: Pedido de cotización (PC) y Orden de compra (OC) ───────────────

export interface CompraItemPDF {
  descripcion: string;
  /** Texto corto de la ficha técnica (ver resumenEspecificaciones en lib/compras.ts). */
  especificaciones: string | null;
  cantidad: number;
  unidad: string;
  /** Cliente / obra de origen (OC consolidada). */
  referencia?: string | null;
  proveedor_sku?: string | null;
  /** Ficha completa del configurador de aberturas (tabla + esquema) y croquis del ítem. */
  ficha?: { filas: FilaFicha[]; svg: string } | null;
  imagenes?: string[];
  anexos?: string[];
  // Solo OC:
  precio_unitario_neto?: number | null;
  descuento_pct?: number | null;
  iva_pct?: number | null;
}

export interface CompraPDF {
  tipo: 'cotizacion' | 'orden';
  numero: string;
  fecha: string | Date;
  proveedor: { nombre: string; contacto: string | null; telefono: string | null; email: string | null; direccion?: string | null };
  items: CompraItemPDF[];
  /** PC: fecha límite para responder. OC: fecha prometida de entrega. */
  fecha_clave: string | Date | null;
  forma_pago?: string | null;
  observaciones?: string | null;
  /** SC / PC / operación de referencia, para el pie ("Ref.: SC-202609-0001"). */
  referencias?: string[];
  totales?: { subtotal_neto: number; descuento_monto: number; iva_monto: number; flete: number; total: number } | null;
}

/** Imagen subida (`/uploads/...`) como data URI para el PDF; null si no es una imagen local legible. */
export function uploadDataURI(url: string): string | null {
  if (!/^\/uploads\/[\w./-]+\.(webp|png|jpe?g|gif)$/i.test(url) || url.includes('..')) return null;
  try {
    const ext = url.split('.').pop()!.toLowerCase();
    const mime = ext === 'jpg' ? 'jpeg' : ext;
    return `data:image/${mime};base64,${fs.readFileSync(path.join(process.cwd(), url)).toString('base64')}`;
  } catch { return null; }
}

/** Tope de los planos que viajan con un envío (email y WhatsApp tienen límites; 10 MB entra en todos). */
const MAX_BYTES_ANEXOS_PDF = 10 * 1024 * 1024;

/**
 * PDFs subidos a los ítems (planos, croquis) que se mandan al proveedor junto al PDF de la PC/OC: máx. 5 y 10 MB en
 * total; los que no entran se omiten (el PDF del pedido lista solo los que viajan).
 */
export function leerAnexosPDF(adjuntosPorItem: unknown[]): { nombre: string; url: string; buffer: Buffer }[] {
  const urls = adjuntosPorItem.flatMap(a => (Array.isArray(a) ? a : [])).filter((u): u is string => typeof u === 'string');
  const out: { nombre: string; url: string; buffer: Buffer }[] = [];
  let bytes = 0;
  for (const url of [...new Set(urls)]) {
    if (!/^\/uploads\/[\w./-]+\.pdf$/i.test(url) || url.includes('..')) continue;
    try {
      const buffer = fs.readFileSync(path.join(process.cwd(), url));
      if (bytes + buffer.length > MAX_BYTES_ANEXOS_PDF) continue;
      out.push({ nombre: url.split('/').pop()!, url, buffer });
      bytes += buffer.length;
    } catch { /* archivo faltante: se omite */ }
    if (out.length >= 5) break;
  }
  return out;
}

/**
 * Lo que va en el PDF de PC/OC además de la línea del ítem: la ficha completa y el esquema si salió del
 * configurador, las imágenes adjuntas (croquis, fotos; hasta 4) y los PDF adjuntos como anexo.
 */
export function fichaCompraPDF(especificaciones: unknown, adjuntos: unknown, anexosEnviados: string[] = []): Pick<CompraItemPDF, 'ficha' | 'imagenes' | 'anexos'> {
  const e = (especificaciones && typeof especificaciones === 'object' ? especificaciones : {}) as Record<string, unknown>;
  const urls = Array.isArray(adjuntos) ? adjuntos.filter((u): u is string => typeof u === 'string') : [];
  const imagenes = urls.map(uploadDataURI).filter((u): u is string => !!u).slice(0, 4);
  const anexos = urls.filter(u => anexosEnviados.includes(u)).map(u => u.split('/').pop() ?? u);   // solo los que viajan
  return {
    ficha: esFichaConfigurada(e) ? { filas: detalleFicha(e), svg: esquemaAberturaSVG(e, { ancho: 230 }) } : null,
    imagenes, anexos,
  };
}

const fmtCant = (n: number, unidad: string) => {
  const v = Number(n);
  const s = Number.isInteger(v) ? String(v) : v.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return unidad && unidad !== 'u' ? `${s} ${unidad}` : s;
};

/** Fichas técnicas completas: un bloque por ítem que tenga ficha del configurador, croquis o anexos. */
function fichasHTML(items: CompraItemPDF[]): string {
  let primero = true;
  const bloques = items.map((it, i) => {
    if (!it.ficha && !it.imagenes?.length && !it.anexos?.length) return '';
    const tabla = it.ficha ? `<table style="border-collapse:collapse;width:100%;">${it.ficha.filas.map(f => `
        <tr><td style="padding:3px 6px;font-size:10.5px;color:#6b7280;vertical-align:top;width:38%;border-bottom:1px solid #f0f0f0;">${esc(f.label)}</td>
        <td style="padding:3px 6px;font-size:11px;color:#111;font-weight:600;border-bottom:1px solid #f0f0f0;">${esc(f.valor)}</td></tr>`).join('')}</table>` : '';
    // El título va dentro del primer bloque: suelto quedaría al pie de la hoja anterior
    const titulo = primero ? `<div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#888;margin-bottom:6px;">Fichas t&eacute;cnicas</div>` : '';
    primero = false;
    const imgs = (it.imagenes ?? []).map(src => `<img src="${src}" alt="" style="max-height:200px;max-width:48%;object-fit:contain;border:1px solid #e5e7eb;border-radius:4px;">`).join('');
    return `
    <div style="page-break-inside:avoid;margin-top:12px;">${titulo}<div style="border:1px solid #d1d5db;border-radius:8px;padding:10px 12px;">
      <div style="font-size:12px;font-weight:800;color:${NAVY};margin-bottom:6px;">&Iacute;tem ${i + 1} &mdash; ${esc(it.descripcion)} <span style="font-weight:600;color:#555;">(cant. ${fmtCant(Number(it.cantidad), it.unidad)})</span></div>
      ${it.ficha ? `<div style="display:flex;gap:12px;align-items:flex-start;"><div style="flex:1;">${tabla}</div><div style="width:240px;flex-shrink:0;">${it.ficha.svg}</div></div>` : ''}
      ${imgs ? `<div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px;">${imgs}</div>` : ''}
      ${it.anexos?.length ? `<div style="font-size:10.5px;color:#555;margin-top:6px;">Planos en PDF (van adjuntos a este env&iacute;o): ${it.anexos.map(esc).join(', ')}</div>` : ''}
    </div></div>`;
  }).filter(Boolean).join('');
  return bloques ? `<div style="margin-top:4px;">${bloques}</div>` : '';
}

function buildCompraHTML(d: CompraPDF, empresa: EmpresaPDF): string {
  const esOrden = d.tipo === 'orden';
  const titulo  = esOrden ? 'Orden de compra' : 'Pedido de cotizaci&oacute;n';
  const logo    = logoDataURI('logo2.png') ?? logoDataURI('logochico.png');
  const logoTag = logo ? `<img src="${logo}" alt="Logo" style="height:64px;display:block;">` : '';

  const contactParts = [
    empresa.cuit ? `CUIT: ${esc(empresa.cuit)}` : null,
    empresa.telefono ? `Tel: ${esc(empresa.telefono)}` : null,
    empresa.email ? esc(empresa.email) : null,
  ].filter(Boolean).join(' &nbsp;|&nbsp; ');

  const th = (t: string, right = false) =>
    `<th style="text-align:${right ? 'right' : 'left'};padding:6px 8px;font-size:10px;font-weight:700;color:#555;text-transform:uppercase;letter-spacing:.5px;border-bottom:2px solid ${NAVY};">${t}</th>`;
  const td = (t: string, right = false, extra = '') =>
    `<td style="text-align:${right ? 'right' : 'left'};padding:7px 8px;font-size:11.5px;color:#222;border-bottom:1px solid #e5e7eb;vertical-align:top;${extra}">${t}</td>`;

  const filas = d.items.map((it, i) => {
    const pu    = Number(it.precio_unitario_neto ?? 0);
    const cant  = Number(it.cantidad);
    const dPct  = Number(it.descuento_pct ?? 0);
    const iPct  = Number(it.iva_pct ?? 0);
    const neto  = cant * pu * (1 - dPct / 100);
    const desc  = `<div style="font-weight:600;">${esc(it.descripcion)}</div>`
      + (it.especificaciones ? `<div style="font-size:10.5px;color:#555;margin-top:2px;">${esc(it.especificaciones)}</div>` : '')
      + (it.referencia ? `<div style="font-size:10px;color:#6b7280;margin-top:2px;">Ref.: ${esc(it.referencia)}</div>` : '')
      + (it.proveedor_sku ? `<div style="font-size:10px;color:#6b7280;margin-top:1px;">C&oacute;d. proveedor: ${esc(it.proveedor_sku)}</div>` : '');
    return `<tr>
      ${td(String(i + 1), false, 'color:#888;width:22px;')}
      ${td(desc)}
      ${td(fmtCant(cant, it.unidad), true, 'white-space:nowrap;font-weight:600;')}
      ${esOrden ? td(fmt(pu), true, 'white-space:nowrap;font-family:monospace;') : ''}
      ${esOrden ? td(dPct ? `${dPct}%` : '&mdash;', true) : ''}
      ${esOrden ? td(`${iPct}%`, true) : ''}
      ${esOrden ? td(fmt(neto), true, 'white-space:nowrap;font-family:monospace;font-weight:600;') : ''}
    </tr>`;
  }).join('');

  const t = d.totales;
  const totalesHTML = esOrden && t ? `
    <table style="margin-left:auto;margin-top:10px;border-collapse:collapse;min-width:260px;">
      <tr><td style="padding:3px 10px;font-size:11px;color:#555;">Subtotal neto</td><td style="padding:3px 0;font-size:11.5px;text-align:right;font-family:monospace;">${fmt(t.subtotal_neto)}</td></tr>
      ${t.descuento_monto > 0 ? `<tr><td style="padding:3px 10px;font-size:11px;color:#555;">Descuento</td><td style="padding:3px 0;font-size:11.5px;text-align:right;font-family:monospace;color:#b45309;">&minus; ${fmt(t.descuento_monto)}</td></tr>` : ''}
      <tr><td style="padding:3px 10px;font-size:11px;color:#555;">IVA</td><td style="padding:3px 0;font-size:11.5px;text-align:right;font-family:monospace;">${fmt(t.iva_monto)}</td></tr>
      ${t.flete > 0 ? `<tr><td style="padding:3px 10px;font-size:11px;color:#555;">Flete</td><td style="padding:3px 0;font-size:11.5px;text-align:right;font-family:monospace;">${fmt(t.flete)}</td></tr>` : ''}
      <tr><td style="padding:6px 10px 3px;font-size:12px;font-weight:800;color:${NAVY};border-top:2px solid ${NAVY};">TOTAL</td><td style="padding:6px 0 3px;font-size:14px;text-align:right;font-family:monospace;font-weight:900;color:${NAVY};border-top:2px solid ${NAVY};">${fmt(t.total)}</td></tr>
    </table>` : '';

  const fechaClaveLabel = esOrden ? 'Entrega prometida' : 'Responder antes del';
  const condiciones = [
    d.fecha_clave ? `<div><span style="color:#888;">${fechaClaveLabel}:</span> <strong>${fmtFecha(d.fecha_clave)}</strong></div>` : '',
    d.forma_pago  ? `<div><span style="color:#888;">Forma de pago:</span> <strong>${esc(d.forma_pago)}</strong></div>` : '',
  ].filter(Boolean).join('');

  const pedidoTexto = esOrden
    ? 'Por favor confirmar recepci&oacute;n de esta orden, precio, caracter&iacute;sticas y plazo de entrega.'
    : 'Solicitamos cotizar los &iacute;tems detallados indicando precio unitario neto, IVA, plazo de entrega, disponibilidad, forma de pago y validez de la oferta.';

  return `<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: Arial, 'Helvetica Neue', sans-serif; background: white; color: #333; }
  tr { page-break-inside: avoid; }
</style>
</head>
<body>
<div style="max-width:750px;margin:0 auto;padding:14px 20px;background:white;min-height:273mm;display:flex;flex-direction:column;">

  <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:20px;margin-bottom:12px;">
    <div style="flex:1;">
      <div style="display:flex;justify-content:center;margin-bottom:10px;">${logoTag}</div>
      <div style="height:1px;background:#e5e7eb;margin-bottom:8px;"></div>
      <div style="font-size:10.5px;color:#555;">${contactParts}</div>
      ${empresa.direccion ? `<div style="font-size:10.5px;color:#555;margin-top:2px;">${esc(empresa.direccion)}</div>` : ''}
    </div>
    <div style="width:1px;background:#d1d5db;align-self:stretch;margin:4px 0;"></div>
    <div style="text-align:right;min-width:210px;">
      <div style="color:${RED};font-size:${esOrden ? 30 : 24}px;font-weight:900;letter-spacing:1px;line-height:1.05;text-transform:uppercase;font-family:Georgia,serif;">${titulo}</div>
      <div style="color:${NAVY};font-weight:800;font-size:16px;margin-top:8px;">${esc(d.numero)}</div>
      <div style="font-size:11px;color:#555;margin-top:10px;"><strong style="color:${NAVY};">Fecha:</strong> ${fmtFecha(d.fecha)}</div>
      ${(d.referencias ?? []).length ? `<div style="font-size:10.5px;color:#555;margin-top:4px;">Ref.: ${d.referencias!.map(esc).join(' &middot; ')}</div>` : ''}
    </div>
  </div>

  <div style="height:4px;background:${NAVY};"></div>
  <div style="height:1px;background:#3a5fad;margin-bottom:14px;"></div>

  <div style="background:#f8f9fa;border-radius:8px;padding:8px 12px;margin-bottom:14px;border-left:4px solid ${NAVY};">
    <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#888;margin-bottom:4px;">Proveedor</div>
    <div style="font-size:15px;font-weight:700;color:#1a1a1a;">${esc(d.proveedor.nombre)}</div>
    <div style="display:flex;gap:18px;font-size:11px;color:#555;margin-top:2px;flex-wrap:wrap;">
      ${d.proveedor.contacto ? `<span>At.: ${esc(d.proveedor.contacto)}</span>` : ''}
      ${d.proveedor.telefono ? `<span>Tel: ${esc(d.proveedor.telefono)}</span>` : ''}
      ${d.proveedor.email    ? `<span>${esc(d.proveedor.email)}</span>` : ''}
    </div>
  </div>

  <p style="font-size:11.5px;color:#444;margin-bottom:10px;">${pedidoTexto}</p>

  <table style="width:100%;border-collapse:collapse;margin-bottom:6px;">
    <thead><tr>
      ${th('#')}${th('Detalle')}${th('Cant.', true)}
      ${esOrden ? th('P. unit. neto', true) + th('Desc.', true) + th('IVA', true) + th('Neto', true) : ''}
    </tr></thead>
    <tbody>${filas}</tbody>
  </table>

  ${totalesHTML}

  ${fichasHTML(d.items)}

  ${condiciones ? `<div style="margin-top:14px;display:flex;gap:30px;flex-wrap:wrap;font-size:11.5px;color:#333;">${condiciones}</div>` : ''}

  ${d.observaciones ? `
    <div style="border:1px solid #ddd;border-radius:6px;padding:8px 12px;margin-top:14px;">
      <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#888;margin-bottom:3px;">Observaciones</div>
      <div style="font-size:11.5px;color:#444;white-space:pre-wrap;">${esc(d.observaciones)}</div>
    </div>` : ''}

  <div style="margin-top:auto;background:${NAVY};padding:10px 24px;display:flex;justify-content:center;flex-wrap:wrap;gap:0 28px;font-size:10px;color:#bfdbfe;">
    ${empresa.telefono  ? `<span>&#128222; ${esc(empresa.telefono)}</span>` : ''}
    ${empresa.email     ? `<span>&#9993; ${esc(empresa.email)}</span>` : ''}
    ${empresa.direccion ? `<span>&#128205; ${esc(empresa.direccion)}</span>` : ''}
  </div>
</div>
</body>
</html>`;
}

export async function generarPDFCompra(data: CompraPDF, empresa: EmpresaPDF): Promise<Buffer> {
  return renderPDF(buildCompraHTML(data, empresa));
}

// ─── Estado de cuenta del proveedor ──────────────────────────────────────────

export interface EstadoCuentaProveedorPDF {
  proveedor: {
    nombre: string; cuit?: string | null; telefono: string | null; email: string | null;
    contacto?: string | null; direccion?: string | null; localidad?: string | null;
  };
  periodo: { desde: string | null; hasta: string | null };
  saldo_inicial: number;
  movimientos: Array<{
    fecha: string | Date; tipo: string; concepto: string | null; monto: number;
    saldo_acumulado: number; pedido_numero?: string | null; factura_numero?: string | null;
  }>;
  totales: { compras: number; debitos: number; pagos: number; creditos: number; saldo_final: number };
}

const CC_TIPO_LABEL: Record<string, string> = {
  saldo_inicial: 'Saldo inicial', compra: 'Compra', debito: 'Nota de debito',
  pago: 'Pago', credito: 'Nota de credito', anticipo: 'Anticipo', ajuste: 'Ajuste',
};

function buildEstadoCuentaProveedorHTML(d: EstadoCuentaProveedorPDF, empresa: EmpresaPDF): string {
  const logo = logoDataURI('logochico.png');
  const logoTag = logo ? `<img src="${logo}" alt="Logo" style="height:34px;margin-right:10px;">` : '';
  const hoy = new Date().toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' });
  const { compras, debitos, pagos, creditos, saldo_final } = d.totales;
  const saldado = Math.abs(saldo_final) <= 0.01;
  const aFavor = saldo_final < -0.01;
  const saldoColor = saldado ? '#059669' : aFavor ? '#0369a1' : '#d97706';
  const esc2 = esc;

  const periodo = d.periodo.desde || d.periodo.hasta
    ? `${d.periodo.desde ? `del ${fmtFecha(d.periodo.desde)}` : ''}${d.periodo.hasta ? ` al ${fmtFecha(d.periodo.hasta)}` : ''}`.trim()
    : 'todos los movimientos';

  const filas = d.movimientos.map((m, i) => {
    const aumenta = m.monto > 0;
    // El concepto ya suele traer el número de la factura: no repetirlo al lado
    const concepto = String(m.concepto ?? '');
    const ref = [m.pedido_numero, m.factura_numero]
      .filter(v => v && !concepto.includes(String(v))).join(' · ');
    return `
      <tr style="background:${i % 2 === 0 ? 'white' : '#f8f9fa'};">
        <td style="padding:6px 8px;font-size:11px;color:#555;border-bottom:1px solid #eee;white-space:nowrap;">${fmtFecha(m.fecha)}</td>
        <td style="padding:6px 8px;font-size:11px;font-weight:600;color:#1a1a1a;border-bottom:1px solid #eee;">${esc2(CC_TIPO_LABEL[m.tipo] ?? m.tipo)}</td>
        <td style="padding:6px 8px;font-size:11px;color:#555;border-bottom:1px solid #eee;">
          ${esc2(m.concepto)}${ref ? `<span style="color:#888;"> &middot; ${esc2(ref)}</span>` : ''}
        </td>
        <td style="padding:6px 8px;font-size:11px;text-align:right;font-family:monospace;border-bottom:1px solid #eee;">${aumenta ? fmt(m.monto) : ''}</td>
        <td style="padding:6px 8px;font-size:11px;text-align:right;font-family:monospace;border-bottom:1px solid #eee;color:#059669;">${aumenta ? '' : fmt(Math.abs(m.monto))}</td>
        <td style="padding:6px 8px;font-size:11px;text-align:right;font-family:monospace;font-weight:700;border-bottom:1px solid #eee;">${fmt(m.saldo_acumulado)}</td>
      </tr>`;
  }).join('');

  const footerParts = [empresa.nombre, empresa.cuit ? `CUIT ${empresa.cuit}` : null,
    empresa.telefono ? `Tel: ${empresa.telefono}` : null, empresa.email, empresa.direccion].filter(Boolean).join(' · ');

  return `<!DOCTYPE html>
<html lang="es">
<head><meta charset="UTF-8">
<style>* { box-sizing: border-box; margin: 0; padding: 0; } body { font-family: Arial, sans-serif; background: white; color: #333; } tr { page-break-inside: avoid; }</style>
</head>
<body>
<div style="max-width:750px;margin:0 auto;padding:24px 32px;background:white;min-height:268mm;">

  <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:24px;">
    <div>
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:4px;">
        ${logoTag}<div style="color:${NAVY};font-size:15px;font-weight:900;">${esc2(empresa.nombre)}</div>
      </div>
      ${empresa.cuit     ? `<div style="color:#555;font-size:11px;">CUIT: ${esc2(empresa.cuit)}</div>` : ''}
      ${empresa.telefono ? `<div style="color:#555;font-size:11px;">Tel: ${esc2(empresa.telefono)}</div>` : ''}
      ${empresa.email    ? `<div style="color:#555;font-size:11px;">${esc2(empresa.email)}</div>` : ''}
    </div>
    <div style="text-align:right;">
      <div style="color:${NAVY};font-size:20px;font-weight:900;letter-spacing:1px;">CUENTA CORRIENTE</div>
      <div style="color:#666;font-size:11px;margin-top:4px;">Proveedor &middot; ${esc2(periodo)}</div>
      <div style="color:#666;font-size:11px;">Generado: ${hoy}</div>
    </div>
  </div>

  <div style="background:${NAVY};height:2px;margin-bottom:20px;"></div>

  <div style="background:#f8f9fa;border-radius:8px;padding:10px 14px;margin-bottom:20px;border-left:4px solid ${NAVY};">
    <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#888;margin-bottom:4px;">Proveedor</div>
    <div style="font-size:15px;font-weight:700;color:#1a1a1a;">${esc2(d.proveedor.nombre)}</div>
    <div style="display:flex;gap:18px;font-size:11px;color:#555;margin-top:2px;flex-wrap:wrap;">
      ${d.proveedor.cuit     ? `<span>CUIT: ${esc2(d.proveedor.cuit)}</span>` : ''}
      ${d.proveedor.contacto ? `<span>At.: ${esc2(d.proveedor.contacto)}</span>` : ''}
      ${d.proveedor.telefono ? `<span>Tel: ${esc2(d.proveedor.telefono)}</span>` : ''}
      ${d.proveedor.email    ? `<span>${esc2(d.proveedor.email)}</span>` : ''}
    </div>
  </div>

  <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:12px;margin-bottom:20px;">
    <div style="background:#f8f9fa;border-radius:8px;padding:12px 14px;border:1px solid #e5e7eb;">
      <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#888;margin-bottom:4px;">Compras + debitos</div>
      <div style="font-size:17px;font-weight:900;color:#1a1a1a;font-family:monospace;">${fmt(compras + debitos)}</div>
    </div>
    <div style="background:#f0fdf4;border-radius:8px;padding:12px 14px;border:1px solid #bbf7d0;">
      <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#888;margin-bottom:4px;">Pagos + creditos</div>
      <div style="font-size:17px;font-weight:900;color:#059669;font-family:monospace;">${fmt(pagos + creditos)}</div>
    </div>
    <div style="background:${saldado ? '#f0fdf4' : aFavor ? '#eff6ff' : '#fffbeb'};border-radius:8px;padding:12px 14px;border:1px solid ${saldado ? '#bbf7d0' : aFavor ? '#bfdbfe' : '#fde68a'};">
      <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#888;margin-bottom:4px;">${aFavor ? 'Saldo a favor' : 'Saldo adeudado'}</div>
      <div style="font-size:17px;font-weight:900;color:${saldoColor};font-family:monospace;">${fmt(Math.abs(saldo_final))}</div>
      <div style="font-size:10px;color:${saldoColor};margin-top:2px;">${saldado ? 'Cuenta al dia' : aFavor ? 'A nuestro favor' : 'Pendiente de pago'}</div>
    </div>
  </div>

  <table style="width:100%;border-collapse:collapse;margin-bottom:16px;">
    <thead>
      <tr style="background:#f0f0f0;">
        <th style="text-align:left;padding:6px 8px;font-size:10px;font-weight:600;color:#555;">Fecha</th>
        <th style="text-align:left;padding:6px 8px;font-size:10px;font-weight:600;color:#555;">Tipo</th>
        <th style="text-align:left;padding:6px 8px;font-size:10px;font-weight:600;color:#555;">Concepto</th>
        <th style="text-align:right;padding:6px 8px;font-size:10px;font-weight:600;color:#555;">Debe</th>
        <th style="text-align:right;padding:6px 8px;font-size:10px;font-weight:600;color:#555;">Haber</th>
        <th style="text-align:right;padding:6px 8px;font-size:10px;font-weight:600;color:#555;">Saldo</th>
      </tr>
    </thead>
    <tbody>
      <tr style="background:#fafafa;">
        <td colspan="5" style="padding:6px 8px;font-size:11px;font-weight:600;color:#555;border-bottom:1px solid #eee;">Saldo anterior</td>
        <td style="padding:6px 8px;font-size:11px;text-align:right;font-family:monospace;font-weight:700;border-bottom:1px solid #eee;">${fmt(d.saldo_inicial)}</td>
      </tr>
      ${filas}
    </tbody>
    <tfoot>
      <tr style="background:#f0f0f0;">
        <td colspan="3" style="padding:6px 8px;font-size:11px;font-weight:700;color:#555;">TOTALES</td>
        <td style="padding:6px 8px;font-size:11px;text-align:right;font-family:monospace;font-weight:700;">${fmt(compras + debitos)}</td>
        <td style="padding:6px 8px;font-size:11px;text-align:right;font-family:monospace;font-weight:700;color:#059669;">${fmt(pagos + creditos)}</td>
        <td style="padding:6px 8px;font-size:12px;text-align:right;font-family:monospace;font-weight:900;color:${saldoColor};">${fmt(saldo_final)}</td>
      </tr>
    </tfoot>
  </table>

  <div style="font-size:10px;color:#888;">Saldo positivo = pendiente de pago al proveedor. Saldo negativo = saldo a nuestro favor.</div>

  <div style="border-top:2px solid ${RED};margin-top:28px;padding-top:12px;text-align:center;font-size:10px;color:#999;">
    ${esc2(footerParts)}
  </div>
</div>
</body>
</html>`;
}

export async function generarPDFEstadoCuentaProveedor(data: EstadoCuentaProveedorPDF, empresa: EmpresaPDF): Promise<Buffer> {
  return renderPDF(buildEstadoCuentaProveedorHTML(data, empresa));
}

// ── Ficha de servicio técnico (comprobante de cada visita, firmado por el cliente) ─────────────────

export interface ServicioPDF {
  numero: string;
  tipo: string;                 // etiqueta: Garantía / Reparación con cargo / Mantenimiento
  visita: number; visitas: number;
  fecha: string;
  tecnico: string | null;
  cliente: { nombre: string; documento: string | null; telefono: string | null; direccion: string | null };
  producto: string | null;
  referencias: string[];        // presupuesto, remito
  problema_informado: string;
  problema_encontrado: string | null;
  trabajo_tipo: string;         // etiqueta
  trabajo_detalle: string;
  tareas?: { texto: string }[];                  // tareas realizadas (lista con tilde)
  hora_inicio?: string | null; hora_fin?: string | null;   // llegada / salida del técnico (ISO)
  materiales: { descripcion: string; cantidad: number }[];
  fotos_antes: string[]; fotos_despues: string[];
  observaciones: string | null; pendientes: string | null;
  con_cargo: boolean;
  resultado: string;            // etiqueta
  firma_url: string | null; recibio_nombre: string | null; recibio_dni: string | null;
  conformidad: 'conforme' | 'con_observaciones' | null; conformidad_obs: string | null;
  sin_firma_motivo: string | null; firmada_at: string | null;
}

function buildServicioHTML(d: ServicioPDF, empresa: EmpresaPDF): string {
  const logo = logoDataURI('logo2.png') ?? logoDataURI('logochico.png');
  const contacto = [empresa.cuit ? `CUIT: ${esc(empresa.cuit)}` : null, empresa.telefono ? `Tel: ${esc(empresa.telefono)}` : null,
    empresa.email ? esc(empresa.email) : null].filter(Boolean).join(' &nbsp;|&nbsp; ');
  const bloque = (titulo: string, cuerpo: string) => `
    <div style="border:1px solid #e5e7eb;border-radius:8px;padding:8px 12px;margin-top:10px;page-break-inside:avoid;">
      <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#888;margin-bottom:4px;">${titulo}</div>
      ${cuerpo}
    </div>`;
  const texto = (t: string | null) => `<div style="font-size:11.5px;color:#222;white-space:pre-wrap;line-height:1.45;">${esc(t)}</div>`;
  const tareas = d.tareas ?? [];
  const tareasHtml = tareas.length
    ? `<div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#888;margin-bottom:3px;">Tareas realizadas</div>
       <ul style="list-style:none;font-size:11.5px;color:#222;line-height:1.5;margin-bottom:${d.trabajo_detalle ? '6px' : '0'};">${tareas.map(t => `<li>&#10003; ${esc(t.texto)}</li>`).join('')}</ul>` : '';
  const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'America/Argentina/Buenos_Aires' });
  const minutos = d.hora_inicio && d.hora_fin ? Math.round((new Date(d.hora_fin).getTime() - new Date(d.hora_inicio).getTime()) / 60000) : null;
  const horarioHtml = d.hora_inicio || d.hora_fin
    ? `<div style="font-size:10.5px;color:#555;margin-bottom:${d.trabajo_detalle ? '6px' : '0'};">${[
        d.hora_inicio ? `Llegada ${esc(hhmm(d.hora_inicio))}` : '', d.hora_fin ? `Salida ${esc(hhmm(d.hora_fin))}` : '',
        minutos != null && minutos >= 0 ? `Duraci&oacute;n ${esc(minutos)} min` : '']
        .filter(Boolean).join(' &middot; ')}</div>` : '';
  const fotos = (urls: string[]) => urls.map(uploadDataURI).filter(Boolean).slice(0, 4)
    .map(src => `<img src="${src}" style="width:150px;height:110px;object-fit:cover;border-radius:6px;border:1px solid #ddd;">`).join('');
  const fotosAntes = fotos(d.fotos_antes), fotosDespues = fotos(d.fotos_despues);
  const firma = d.firma_url ? uploadDataURI(d.firma_url) : null;
  const conformidad = d.conformidad === 'conforme' ? 'Recibido conforme'
    : d.conformidad === 'con_observaciones' ? 'Recibido con observaciones' : null;

  return `<!DOCTYPE html>
<html lang="es"><head><meta charset="UTF-8">
<style>* { box-sizing: border-box; margin: 0; padding: 0; } body { font-family: Arial, 'Helvetica Neue', sans-serif; color: #333; }</style>
</head><body>
<div style="max-width:750px;margin:0 auto;padding:14px 20px;min-height:265mm;display:flex;flex-direction:column;">
  <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:20px;margin-bottom:12px;">
    <div style="flex:1;">
      ${logo ? `<div style="display:flex;justify-content:center;margin-bottom:10px;"><img src="${logo}" style="height:64px;"></div>` : ''}
      <div style="height:1px;background:#e5e7eb;margin-bottom:8px;"></div>
      <div style="font-size:10.5px;color:#555;">${contacto}</div>
      ${empresa.direccion ? `<div style="font-size:10.5px;color:#555;margin-top:2px;">${esc(empresa.direccion)}</div>` : ''}
    </div>
    <div style="width:1px;background:#d1d5db;align-self:stretch;margin:4px 0;"></div>
    <div style="text-align:right;min-width:210px;">
      <div style="color:${RED};font-size:22px;font-weight:900;letter-spacing:1px;line-height:1.05;text-transform:uppercase;font-family:Georgia,serif;">Ficha de servicio</div>
      <div style="color:${NAVY};font-weight:800;font-size:16px;margin-top:8px;">${esc(d.numero)}</div>
      <div style="font-size:11px;color:#555;margin-top:6px;"><strong style="color:${NAVY};">${esc(d.tipo)}</strong> &middot; Visita ${d.visita}${d.visitas > 1 ? ` de ${d.visitas}` : ''}</div>
      <div style="font-size:11px;color:#555;margin-top:4px;"><strong style="color:${NAVY};">Fecha:</strong> ${fmtFecha(d.fecha)}</div>
      ${d.tecnico ? `<div style="font-size:11px;color:#555;margin-top:2px;">T&eacute;cnico: ${esc(d.tecnico)}</div>` : ''}
    </div>
  </div>
  <div style="height:4px;background:${NAVY};"></div>
  <div style="height:1px;background:#3a5fad;margin-bottom:10px;"></div>

  <div style="display:flex;gap:10px;">
    <div style="flex:1;background:#f8f9fa;border-radius:8px;padding:8px 12px;border-left:4px solid ${NAVY};">
      <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#888;margin-bottom:3px;">Cliente</div>
      <div style="font-size:14px;font-weight:700;color:#1a1a1a;">${esc(d.cliente.nombre)}</div>
      <div style="font-size:10.5px;color:#555;margin-top:2px;">${[d.cliente.documento ? `DNI/CUIT ${esc(d.cliente.documento)}` : '', d.cliente.telefono ? `Tel: ${esc(d.cliente.telefono)}` : ''].filter(Boolean).join(' &middot; ')}</div>
      ${d.cliente.direccion ? `<div style="font-size:10.5px;color:#555;">${esc(d.cliente.direccion)}</div>` : ''}
    </div>
    <div style="flex:1;background:#f8f9fa;border-radius:8px;padding:8px 12px;border-left:4px solid ${NAVY};">
      <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:#888;margin-bottom:3px;">Producto</div>
      <div style="font-size:13px;font-weight:700;color:#1a1a1a;">${esc(d.producto ?? 'Sin producto vinculado')}</div>
      ${d.referencias.length ? `<div style="font-size:10.5px;color:#555;margin-top:2px;">${d.referencias.map(esc).join(' &middot; ')}</div>` : ''}
    </div>
  </div>

  ${bloque('Problema informado por el cliente', texto(d.problema_informado))}
  ${d.problema_encontrado ? bloque('Problema encontrado', texto(d.problema_encontrado)) : ''}
  ${bloque(`Trabajo realizado &mdash; ${esc(d.trabajo_tipo)}`, `${tareasHtml}${horarioHtml}${d.trabajo_detalle ? texto(d.trabajo_detalle) : ''}`)}
  ${d.materiales.length ? bloque('Repuestos y materiales', `<ul style="font-size:11.5px;color:#222;padding-left:16px;">${d.materiales.map(m => `<li>${esc(m.cantidad)} &times; ${esc(m.descripcion)}</li>`).join('')}</ul>`) : ''}
  ${fotosAntes || fotosDespues ? bloque('Fotos', `<div style="display:flex;gap:14px;flex-wrap:wrap;">
    ${fotosAntes ? `<div><div style="font-size:10.5px;color:#555;margin-bottom:3px;">Antes</div><div style="display:flex;gap:6px;flex-wrap:wrap;">${fotosAntes}</div></div>` : ''}
    ${fotosDespues ? `<div><div style="font-size:10.5px;color:#555;margin-bottom:3px;">Despu&eacute;s</div><div style="display:flex;gap:6px;flex-wrap:wrap;">${fotosDespues}</div></div>` : ''}
  </div>`) : ''}
  ${d.observaciones ? bloque('Observaciones', texto(d.observaciones)) : ''}
  ${d.pendientes ? bloque('Trabajos pendientes', texto(d.pendientes)) : ''}

  <div style="display:flex;gap:10px;margin-top:10px;font-size:11.5px;">
    <div style="flex:1;border:1px solid #e5e7eb;border-radius:8px;padding:8px 12px;"><span style="color:#888;">Cargo:</span> <strong>${d.con_cargo ? 'Con cargo al cliente' : 'Sin cargo (garant&iacute;a)'}</strong></div>
    <div style="flex:1;border:1px solid #e5e7eb;border-radius:8px;padding:8px 12px;"><span style="color:#888;">Resultado:</span> <strong>${esc(d.resultado)}</strong></div>
  </div>

  <div style="margin-top:14px;border:2px solid ${NAVY};border-radius:8px;padding:10px 14px;page-break-inside:avoid;">
    <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:1px;color:${NAVY};margin-bottom:6px;">Conformidad del cliente</div>
    ${d.firmada_at ? `
      <div style="display:flex;gap:16px;align-items:flex-end;">
        <div style="flex:1;font-size:11.5px;color:#222;">
          ${conformidad ? `<div style="font-size:13px;font-weight:800;color:${d.conformidad === 'conforme' ? '#047857' : '#b45309'};">${conformidad}</div>` : ''}
          ${d.conformidad_obs ? `<div style="margin-top:3px;white-space:pre-wrap;">${esc(d.conformidad_obs)}</div>` : ''}
          ${d.recibio_nombre ? `<div style="margin-top:6px;">Recibi&oacute;: <strong>${esc(d.recibio_nombre)}</strong>${d.recibio_dni ? ` &middot; DNI ${esc(d.recibio_dni)}` : ''}</div>` : ''}
          ${d.sin_firma_motivo ? `<div style="margin-top:6px;color:#b45309;">Sin firma: ${esc(d.sin_firma_motivo)}</div>` : ''}
          <div style="margin-top:3px;color:#666;font-size:10.5px;">${fmtFecha(d.firmada_at)}</div>
        </div>
        ${firma ? `<div style="text-align:center;"><img src="${firma}" style="height:56px;max-width:220px;object-fit:contain;"><div style="border-top:1px solid #999;font-size:9.5px;color:#666;padding-top:2px;">Firma del cliente</div></div>` : ''}
      </div>` : `<div style="font-size:11.5px;color:#666;">Pendiente de firma.</div>`}
    <div style="margin-top:8px;font-size:9.5px;color:#666;">La firma deja constancia del servicio recibido y no impide reclamos futuros que correspondan.</div>
  </div>

  <div style="margin-top:auto;background:${NAVY};padding:10px 24px;display:flex;justify-content:center;flex-wrap:wrap;gap:0 28px;font-size:10px;color:#bfdbfe;">
    ${empresa.telefono ? `<span>&#128222; ${esc(empresa.telefono)}</span>` : ''}
    ${empresa.email ? `<span>&#9993; ${esc(empresa.email)}</span>` : ''}
    ${empresa.direccion ? `<span>&#128205; ${esc(empresa.direccion)}</span>` : ''}
  </div>
</div>
</body></html>`;
}

export async function generarPDFServicio(data: ServicioPDF, empresa: EmpresaPDF): Promise<Buffer> {
  return renderPDF(buildServicioHTML(data, empresa));
}
export { buildHTML as htmlRecibo, buildEstadoCuentaHTML as htmlEstadoCuenta };
