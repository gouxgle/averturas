import { FileText, MapPin, Zap, ShoppingCart, Scale, Undo2, HeartHandshake, BarChart3, Landmark, type LucideIcon } from 'lucide-react';
import type { SeccionManual } from './tipos';
import { MANUAL_PRESUPUESTOS } from './manualPresupuestos';
import { MANUAL_COBROS_ONLINE } from './manualCobrosOnline';
import { MANUAL_VISITAS } from './manualVisitas';
import { MANUAL_VENTA_RAPIDA } from './manualVentaRapida';
import { MANUAL_COMPRAS } from './manualCompras';
import { MANUAL_PRECIOS } from './manualPrecios';
import { MANUAL_DEVOLUCIONES } from './manualDevoluciones';
import { MANUAL_POSTVENTA } from './manualPostventa';
import { MANUAL_BALANCE } from './manualBalance';

export interface Manual {
  /** Va en la URL: `/ayuda/:slug` y `/imprimir/manual/:slug`. No cambiarlo sin migrar los links. */
  slug: string;
  titulo: string;
  sub: string;
  icono: LucideIcon;
  /** Clave de `SECTION_COLORS` (SectionHero.tsx) — tiñe el fondo y la franja. */
  seccion: string;
  /** Adónde lleva el botón "Ir a…" del encabezado. */
  ruta: string;
  rutaLabel: string;
  secciones: SeccionManual[];
}

/**
 * Los manuales del sistema, en orden de circuito comercial. El índice de `/ayuda` los
 * lista en este orden.
 */
export const MANUALES: Manual[] = [
  {
    slug: 'presupuestos',
    titulo: 'Presupuestos',
    sub: 'De la propuesta al cliente hasta el cobro',
    icono: FileText,
    seccion: 'presupuestos',
    ruta: '/presupuestos',
    rutaLabel: 'Ir a Presupuestos',
    secciones: MANUAL_PRESUPUESTOS,
  },
  {
    slug: 'cobros-online',
    titulo: 'Cobros online (pago de proformas)',
    sub: 'Que el cliente pague solo por transferencia o Mercado Pago, y cómo verificar y confirmar esos pagos',
    icono: Landmark,
    seccion: 'recibos',
    ruta: '/recibos?tab=verificar',
    rutaLabel: 'Ir a Pagos a verificar',
    secciones: MANUAL_COBROS_ONLINE,
  },
  {
    slug: 'visitas',
    titulo: 'Visitas de Relevamiento',
    sub: 'Medir en la obra y convertirlo en presupuesto',
    icono: MapPin,
    seccion: 'presupuestos',
    ruta: '/presupuestos/visitas-tecnicas',
    rutaLabel: 'Ir a Visitas',
    secciones: MANUAL_VISITAS,
  },
  {
    slug: 'venta-rapida',
    titulo: 'Venta rápida',
    sub: 'Vender en el mostrador en una sola pantalla',
    icono: Zap,
    seccion: 'recibos',
    ruta: '/ventas/rapida',
    rutaLabel: 'Ir a Venta rápida',
    secciones: MANUAL_VENTA_RAPIDA,
  },
  {
    slug: 'compras',
    titulo: 'Compras',
    sub: 'Cómo comprarle a un proveedor de punta a punta',
    icono: ShoppingCart,
    seccion: 'pedidos',
    ruta: '/compras',
    rutaLabel: 'Ir a Compras',
    secciones: MANUAL_COMPRAS,
  },
  {
    slug: 'precios',
    titulo: 'Revisión integral de precios',
    sub: 'Qué precios renovar, cuáles subir, la fórmula de los estándar y la lista de cada proveedor',
    icono: Scale,
    seccion: 'productos',
    ruta: '/productos/precios',
    rutaLabel: 'Ir a la revisión de precios',
    secciones: MANUAL_PRECIOS,
  },
  {
    slug: 'devoluciones',
    titulo: 'Devoluciones y cambios',
    sub: 'Qué hacer cuando el cliente devuelve mercadería: stock, plata, saldo a favor y cambios',
    icono: Undo2,
    seccion: 'remitos',
    ruta: '/devoluciones',
    rutaLabel: 'Ir a Devoluciones',
    secciones: MANUAL_DEVOLUCIONES,
  },
  {
    slug: 'postventa',
    titulo: 'Post venta',
    sub: 'Preguntarle al cliente cómo le fue después de la entrega y registrar su opinión',
    icono: HeartHandshake,
    seccion: 'crm',
    ruta: '/postventa',
    rutaLabel: 'Ir a Post venta',
    secciones: MANUAL_POSTVENTA,
  },
  {
    slug: 'balance',
    titulo: 'Balance anual',
    sub: 'Qué cuenta cada número del balance del año y con qué fecha',
    icono: BarChart3,
    seccion: 'reportes',
    ruta: '/reportes',
    rutaLabel: 'Ir a Reportes',
    secciones: MANUAL_BALANCE,
  },
];

export function buscarManual(slug: string | undefined): Manual | undefined {
  return MANUALES.find(m => m.slug === slug);
}
