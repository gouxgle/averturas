import { rotuloBonificacion } from '@/lib/bonificacion';
import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { HelpButton } from '@/components/HelpButton';
import { SectionHero } from '@/components/SectionHero';
import { CompactStatsBar } from '@/components/CompactStatsBar';
import {
  Plus, Search, FileText, CheckCircle, XCircle,
  X, Pen, Printer, Share2, Check, Phone, Mail, User,
  CreditCard, Truck, MapPin, Gift, Building2, Package,
  ChevronLeft, ChevronRight, MoreVertical, AlertTriangle,
  Clock, MessageSquare, Download, Flame, Receipt, ShoppingCart, Ruler, Target,
  Eye, EyeOff, Undo2, Loader2, Wrench,
} from 'lucide-react';
import { api } from '@/lib/api';
import { formatCurrency, formatDate, cn, fechaDiaAR } from '@/lib/utils';
import { descargarCsv } from '@/lib/csv';
import { csvPresupuestos, type FilaPresupuestoCsv } from '@/lib/presupuestosCsv';
import { haceCuanto } from '@/lib/utils';
import type { EstadoOperacion } from '@/types';
import { toast } from 'sonner';
import { toastApiError } from '@/lib/apiError';
import { ModalOportunidad } from '@/components/oportunidades/ModalOportunidad';
import type { Oportunidad } from '@/components/oportunidades/types';
import { VersionesPresupuesto } from '@/components/VersionesPresupuesto';
import { RevisionesEnviadas } from '@/components/RevisionesEnviadas';
import { FacturasVinculadas } from '@/components/facturacion/FacturasVinculadas';
import { AsistenteDevolucion } from '@/components/devoluciones/AsistenteDevolucion';
import { AnularPresupuesto, BannerAnulado } from '@/components/presupuestos/AnularPresupuesto';
import { MOTIVOS_ANULACION } from '@/lib/anulacion';
import { PanelReserva } from '@/components/presupuestos/PanelReserva';
import { NuevoServicio } from '@/components/servicios/NuevoServicio';
import { ParaRecuperar, type ResumenRec, type SegmentoElegido } from '@/components/presupuestos/ParaRecuperar';
import { FranjaRecotizar } from '@/components/agenda/FranjaRecotizar';

// ── Types ────────────────────────────────────────────────────────────────────

interface ClienteMin {
  id: string;
  nombre: string | null;
  apellido: string | null;
  razon_social: string | null;
  tipo_persona: string;
  telefono: string | null;
  email?: string | null;
}

interface PresupuestoPanel {
  id: string;
  numero: string;
  tipo: string;
  estado: string;
  precio_total: number;
  created_at: string;
  fecha_validez: string | null;
  aprobado_online_at: string | null;
  link_enviado: boolean;
  /** Primera apertura del último link enviado (null = el cliente no lo abrió). */
  link_visto_at: string | null;
  link_vistas: number | null;
  enviado_wa_at: string | null;
  pendiente_envio: boolean;
  respuesta_cliente: 'mas_tiempo' | 'consulta' | 'llamada' | 'modificar' | null;
  respuesta_cliente_at: string | null;
  motivo_rechazo: string | null;
  anulacion_motivo?: string | null; anulacion_detalle?: string | null;
  dias_vencido: number | null;
  dias_hasta_vencimiento: number | null;
  dias_sin_respuesta: number;
  ultimo_contacto_canal: string | null;
  prioridad: 'alta' | 'media' | 'baja';
  cobrado_total: number;
  descuentos_total?: number;
  /** Saldo según la vista operacion_cobranza (bonificaciones, descuentos y devoluciones incluidos). */
  saldo?: number;
  credito_visita: number;
  visita_pendiente_numero: string | null;
  tiene_items_a_relevar: boolean;
  estado_cobro: 'sin_cobrar' | 'seña' | 'cobrado' | null;
  tiene_pedido: boolean;
  pedido_estado: 'pendiente' | 'enviado' | 'recibido' | 'cancelado' | null;
  items_total: number;
  items_en_pedido: number;
  version_count: number;
  cliente: ClienteMin;
}

interface VentasStats {
  total_activos: number;
  importe_total: number;
  sin_respuesta_count: number;
  sin_respuesta_monto: number;
  vencidos_count: number;
  vencidos_monto: number;
  tasa_cierre_pct: number;
  en_riesgo_total: number;
}

interface VentasPanel {
  stats: VentasStats;
  presupuestos: PresupuestoPanel[];
  seguimiento_sugerido: PresupuestoPanel[];
  prob_cierre: { alta: number; media: number; baja: number };
}

interface PedidoResumen {
  id: string;
  numero: string;
  estado: 'pendiente' | 'enviado' | 'recibido' | 'cancelado';
  proveedor: { nombre: string };
  monto_total: number;
  fecha_pedido: string;
}

interface OpDetalle {
  id: string; numero: string; tipo: string; estado: EstadoOperacion;
  enviado_wa_at: string | null;
  respuesta_cliente: 'mas_tiempo' | 'consulta' | 'llamada' | 'modificar' | null;
  respuesta_cliente_at: string | null;
  respuesta_cliente_detalle: string | null;
  stock_cubre_todo: boolean;
  cliente_id: string; cobrado_total: number; total_descuentos: number; proveedor_id: string | null;
  /** Lo que las devoluciones aplicaron a la deuda (vista operacion_cobranza). */
  devuelto_a_saldo?: number;
  motivo_rechazo: string | null;
  anulado_at?: string | null; anulado_por_nombre?: string | null; anulacion_motivo?: string | null;
  anulacion_detalle?: string | null; anulado_desde?: string | null;
  /** Stock reservado por esta venta: nace con el primer pago (lib/reservas.ts). */
  reservas?: { producto_id: string; nombre: string; codigo: string | null; cantidad: number }[];
  credito_visita: number;
  /** Pagos con Mercado Pago hechos desde el link público de la proforma. */
  pagos_online?: {
    id: string; tipo: 'sena' | 'total'; monto: number;
    estado: 'pendiente' | 'aprobado' | 'en_proceso' | 'rechazado' | 'cancelado' | 'reembolsado' | 'contracargo';
    mp_payment_id: string | null; medio: string | null; cuotas: number | null;
    comision: number | null; monto_neto: number | null;
    recibo_id: string | null; recibo_numero: string | null;
    created_at: string; aprobado_at: string | null;
  }[];
  tiene_items_a_relevar: boolean;
  visita_tecnica: {
    id: string; numero: string; estado: string;
    cobro_estado: 'pendiente' | 'cobrada' | 'sin_cargo' | 'bonificada';
    costo_cobrado: number | null; recibo_id: string | null; recibo_numero: string | null;
  } | null;
  tipo_proyecto: string | null; forma_pago: string | null;
  tiempo_entrega: number | null; fecha_validez: string | null;
  notas: string | null; created_at: string; updated_at: string;
  forma_envio: string | null; costo_envio: number;
  bonificacion_tipo?: 'porcentaje' | 'monto' | null; bonificacion_valor?: number | string | null;
  bonificacion_motivo?: string | null; bonificacion_monto?: number | string | null;
  /** Última revisión ENVIADA al cliente y si coincide con el estado vivo — si no
   *  coincide, se editó después del último envío y conviene reenviar. */
  revision_vigente: {
    numero: number; token: string; enviada_at: string; coincide_con_vivo: boolean;
    primera_vista_at: string | null; ultima_vista_at: string | null; vistas: number;
  } | null;
  cliente: {
    nombre: string | null; apellido: string | null; razon_social: string | null;
    tipo_persona: string; telefono: string | null; email: string | null;
    direccion: string | null; localidad: string | null;
  };
  items: Array<{
    id: string; descripcion: string; cantidad: number;
    precio_unitario: number; precio_instalacion: number;
    incluye_instalacion: boolean; precio_total: number;
    medida_ancho: number | null; medida_alto: number | null;
    color: string | null; vidrio: string | null; accesorios: string[];
    tipo_abertura_nombre: string | null; sistema_nombre: string | null;
    producto_atributos: Record<string, unknown> | null;
  }>;
}

// ── Constants ─────────────────────────────────────────────────────────────────

const PAGO_ONLINE_ESTADO: Record<string, { label: string; cls: string }> = {
  aprobado:    { label: 'Aprobado',     cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  pendiente:   { label: 'Pendiente',    cls: 'bg-gray-100 text-gray-700 border-gray-200' },
  en_proceso:  { label: 'En proceso',   cls: 'bg-amber-50 text-amber-700 border-amber-200' },
  rechazado:   { label: 'Rechazado',    cls: 'bg-red-50 text-red-700 border-red-200' },
  cancelado:   { label: 'Cancelado',    cls: 'bg-gray-100 text-gray-600 border-gray-200' },
  reembolsado: { label: 'Reembolsado',  cls: 'bg-sky-50 text-sky-700 border-sky-200' },
  contracargo: { label: 'Contracargo',  cls: 'bg-red-50 text-red-700 border-red-200' },
};

type Tab = 'todos' | 'seguimiento' | 'sin_respuesta' | 'por_vencer' | 'vencidos' | 'aprobados' | 'perdidos' | 'recuperar';
type Orden = 'prioridad' | 'monto' | 'vencimiento' | 'reciente';

const PER_PAGE = 6;

/**
 * Jerarquía de etiquetas de la fila (3 niveles, diferenciados por FORMA además de color
 * — a 1366x768 el color solo no alcanza):
 *
 *   N1 · Estado del documento — sólido, rectangular. Exactamente uno por fila, siempre.
 *   N2 · Señales (plata y cosas que piden acción) — píldora pastel con borde.
 *   N3 · Rastro (cómo llegó hasta acá) — texto gris, sin caja.
 *
 * El orden de las señales N2 no depende del orden del JSX: se arma el array `senales[]`
 * y se renderea. Así el orden es uno solo, auditable y testeable.
 */
const N1_CLS = 'inline-flex items-center gap-1 text-[10px] font-bold px-2 py-[3px] rounded-md whitespace-nowrap';
const N2_CLS = 'inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full border whitespace-nowrap';
const N3_CLS = 'inline-flex items-center gap-1 text-[10px] text-gray-500';

/** Ancho de columnas de la lista. Compartido por la cabecera y la fila: si se duplica, se desalinean. */
const GRID = 'sm:grid-cols-[72px_minmax(0,1fr)_196px_84px_92px_76px]';

const PRIO_CFG = {
  alta:  { label: 'Alta prioridad',  badge: 'bg-red-50 text-red-700 border-red-200' },
  media: { label: 'Media prioridad', badge: 'bg-amber-50 text-amber-700 border-amber-200' },
  baja:  { label: 'Listo p/ cerrar', badge: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
};

/**
 * Única fuente del estado del documento: label + variante sólida (N1, fila y cabecera del
 * modal de detalle) + franja lateral izquierda de la fila.
 * Cubre los 10 valores posibles — antes faltaban `en_produccion`, `listo`, `instalado`,
 * `entregado` y `consulta`, y esas filas mostraban el valor crudo de la base.
 * `presupuesto` va en slate neutro a propósito: es la mitad de la lista y casi todas esas
 * filas llevan además el chip rojo de vencido; si el N1 también gritara no habría jerarquía.
 */
const ESTADO_DOC: Record<string, { label: string; solid: string; franja: string }> = {
  consulta:      { label: 'Consulta',                solid: 'bg-slate-500 text-white', franja: 'border-l-slate-400' },
  presupuesto:   { label: 'Pendiente de Aprobación', solid: 'bg-slate-600 text-white', franja: 'border-l-slate-500' },
  enviado:       { label: 'Enviado',                 solid: 'bg-blue-600 text-white', franja: 'border-l-blue-500' },
  aprobado:      { label: 'Aprobado',                solid: 'bg-emerald-600 text-white', franja: 'border-l-emerald-600' },
  rechazado:     { label: 'Rechazado',               solid: 'bg-red-600 text-white', franja: 'border-l-red-600' },
  cancelado:     { label: 'Anulado',                 solid: 'bg-gray-500 text-white', franja: 'border-l-gray-300' },
  en_produccion: { label: 'En producción',           solid: 'bg-amber-600 text-white', franja: 'border-l-amber-500' },
  listo:         { label: 'Listo',                   solid: 'bg-teal-600 text-white', franja: 'border-l-teal-500' },
  instalado:     { label: 'Instalado',               solid: 'bg-violet-600 text-white', franja: 'border-l-violet-500' },
  entregado:     { label: 'Entregado',               solid: 'bg-blue-700 text-white', franja: 'border-l-blue-700' },
};

/** Ningún valor de la base tiene que llegar crudo a la pantalla. */
function humanizar(v: string): string {
  const s = v.replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function estadoDoc(estado: string) {
  return ESTADO_DOC[estado] ?? {
    label: humanizar(estado), solid: 'bg-gray-500 text-white',
    franja: 'border-l-gray-300',
  };
}

const RESPUESTA_CLIENTE: Record<string, { label: string; cls: string }> = {
  mas_tiempo: { label: '⏳ Pidió más tiempo', cls: 'bg-sky-50 text-sky-700 border-sky-200' },
  consulta:   { label: '💬 Consulta',         cls: 'bg-cyan-50 text-cyan-700 border-cyan-200' },
  llamada:    { label: '📞 Pidió llamado',    cls: 'bg-green-50 text-green-700 border-green-200' },
  modificar:  { label: '✏️ Pidió cambios',    cls: 'bg-violet-50 text-violet-700 border-violet-200' },
};

const COBRO_CFG: Record<string, { label: string; cls: string; title: string }> = {
  // Las claves son literales del backend — 'seña' va con tilde y ñ.
  sin_cobrar: { label: '○ Sin cobrar', cls: 'bg-amber-50 text-amber-700 border-amber-200',       title: 'No se registró ningún pago' },
  'seña':     { label: '◑ Señado',     cls: 'bg-sky-50 text-sky-700 border-sky-200',             title: 'Pago parcial — saldo pendiente' },
  cobrado:    { label: '● Pago total', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200', title: 'Total cobrado' },
};

const FORMA_ENVIO_LABEL: Record<string, { label: string; icon: React.ElementType }> = {
  retiro_local:     { label: 'Retiro en local',                icon: MapPin },
  envio_bonificado: { label: 'Envío bonificado',               icon: Gift },
  envio_destino:    { label: 'Envío a destino (paga cliente)', icon: Truck },
  envio_empresa:    { label: 'Envío a cargo de la empresa',    icon: Building2 },
};

// ── Helpers ───────────────────────────────────────────────────────────────────

function nombreCliente(c: ClienteMin): string {
  if (c.tipo_persona === 'juridica') return c.razon_social ?? '-';
  return `${c.apellido ?? ''} ${c.nombre ?? ''}`.trim() || '-';
}

function initials(c: ClienteMin): string {
  const name = nombreCliente(c);
  const parts = name.split(' ').filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return name.slice(0, 2).toUpperCase();
}

const AVATAR_COLORS = [
  'bg-violet-100 text-violet-700',
  'bg-blue-100 text-blue-700',
  'bg-emerald-100 text-emerald-700',
  'bg-amber-100 text-amber-700',
  'bg-rose-100 text-rose-700',
  'bg-indigo-100 text-indigo-700',
];

function avatarColor(c: ClienteMin): string {
  return AVATAR_COLORS[(nombreCliente(c).charCodeAt(0) || 0) % AVATAR_COLORS.length];
}

/**
 * Último contacto con el cliente. Las claves son valores de `interacciones.tipo`: los
 * cuatro primeros son los que realmente inserta el backend y antes salían crudos en
 * pantalla ("proforma_enviada"); los de abajo son manuales o legacy.
 */
const CANAL_CFG: Record<string, { label: string; cls: string; Icon: React.ElementType }> = {
  proforma_enviada:     { label: 'Proforma enviada',    cls: 'text-violet-500',  Icon: FileText },
  respuesta_proforma:   { label: 'Respondió proforma',  cls: 'text-sky-500',     Icon: MessageSquare },
  whatsapp:             { label: 'WhatsApp',            cls: 'text-green-600',   Icon: MessageSquare },
  seguimiento_resuelto: { label: 'Seguimiento cerrado', cls: 'text-emerald-600', Icon: CheckCircle },
  llamada:              { label: 'Llamada',             cls: 'text-blue-600',    Icon: Phone },
  nota:                 { label: 'Nota',                cls: 'text-gray-500',    Icon: Pen },
  email:                { label: 'Email',               cls: 'text-violet-600',  Icon: Mail },
  visita:               { label: 'Visita',              cls: 'text-amber-600',   Icon: MapPin },
  presupuesto_enviado:  { label: 'Presupuesto',         cls: 'text-violet-500',  Icon: FileText },
  operacion_completada: { label: 'Operación',           cls: 'text-emerald-600', Icon: CheckCircle },
};

function canalCfg(canal: string | null) {
  if (!canal) return null;
  return CANAL_CFG[canal] ?? { label: humanizar(canal), cls: 'text-gray-500', Icon: Clock };
}

function fmtDias(dias: number): string {
  if (dias >= 999) return 'Sin registro';
  if (dias === 0)  return 'Hoy';
  if (dias === 1)  return 'Hace 1 día';
  return `Hace ${dias} días`;
}

/**
 * El vencimiento cambia de nivel según qué tan urgente es: vencido / hoy / dentro de una
 * semana son señales N2 (van con el estado, en la columna del medio); una fecha lejana es
 * rastro N3 y se queda en la columna Validez.
 */
type Venc = { label: string; nivel: 2 | 3; cls: string };

function fmtVencimiento(p: PresupuestoPanel): Venc | null {
  // La validez ya no aplica una vez que el presupuesto se resolvió.
  if (['aprobado', 'rechazado', 'cancelado', 'instalado', 'entregado'].includes(p.estado)) return null;
  if (!p.fecha_validez) return null;
  const dv = p.dias_vencido ?? 0;
  const dh = p.dias_hasta_vencimiento ?? 0;
  if (dv > 0)   return { label: `Vencido hace ${dv} día${dv !== 1 ? 's' : ''}`, nivel: 2, cls: 'bg-red-50 text-red-700 border-red-200' };
  if (dh === 0) return { label: 'Vence hoy',        nivel: 2, cls: 'bg-orange-50 text-orange-700 border-orange-200' };
  if (dh <= 7)  return { label: `Vence en ${dh} días`, nivel: 2, cls: 'bg-amber-50 text-amber-700 border-amber-200' };
  return { label: `Vence ${formatDate(p.fecha_validez.slice(0, 10) + 'T12:00:00')}`, nivel: 3, cls: 'text-gray-500' };
}

/**
 * La franja lateral codifica SOLO el estado. Antes significaba estado en las filas
 * aprobadas/rechazadas/canceladas y prioridad en todas las demás, así que el mismo rojo
 * quería decir "rechazado" en una fila y "alta prioridad" en la de abajo. La prioridad no
 * se pierde: tiene su propia señal N2 con ícono.
 */
function borderColor(p: PresupuestoPanel): string {
  return estadoDoc(p.estado).franja;
}

/** Una señal N2. `data-nivel` documenta la jerarquía y deja testearla sin atarse a clases. */
type SenalCfg = { key: string; label: string; cls: string; Icon?: React.ElementType; title?: string };

function Senal({ label, cls, Icon, title }: Omit<SenalCfg, 'key'>) {
  return (
    <span data-nivel="2" title={title} className={cn(N2_CLS, cls, title && 'cursor-default')}>
      {Icon && <Icon size={9} />}{label}
    </span>
  );
}

// ── DonutChart ────────────────────────────────────────────────────────────────

function DonutChart({ segments }: { segments: { value: number; color: string }[] }) {
  const total = segments.reduce((s, g) => s + g.value, 0);
  const r = 36; const circ = 2 * Math.PI * r; const cx = 44; const cy = 44;
  let offset = 0;
  const paths = segments.map((seg, i) => {
    const pct = total > 0 ? seg.value / total : 0;
    const dash = pct * circ;
    const el = (
      <circle key={i} cx={cx} cy={cy} r={r} fill="none"
        stroke={seg.color} strokeWidth={14}
        strokeDasharray={`${dash} ${circ - dash}`}
        strokeDashoffset={-offset}
        style={{ transform: 'rotate(-90deg)', transformOrigin: `${cx}px ${cy}px` }}
      />
    );
    offset += dash;
    return el;
  });
  return (
    <svg width={88} height={88}>
      <circle cx={cx} cy={cy} r={r} fill="none" stroke="#f3f4f6" strokeWidth={14} />
      {paths}
    </svg>
  );
}


// ── PresupuestoModal ──────────────────────────────────────────────────────────

function PresupuestoModal({
  id, onClose, onEstadoChange, onRefresh, itemsEnPedido, itemsTotal,
}: {
  id: string;
  onClose: () => void;
  onEstadoChange: (id: string, estado: EstadoOperacion) => void;
  onRefresh: () => void;
  itemsEnPedido?: number;
  itemsTotal?: number;
}) {
  const navigate = useNavigate();
  const [op, setOp] = useState<OpDetalle | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [cambiando, setCambiando]         = useState(false);
  const [confirmarDesaprobar, setConfirmarDesaprobar] = useState(false);
  const [devolviendo, setDevolviendo]     = useState(false);
  const [generandoServicio, setGenerandoServicio] = useState(false);
  const [desaprobando, setDesaprobando]   = useState(false);
  const [resolviendo, setResolviendo]     = useState(false);
  const [linkUrl, setLinkUrl]             = useState<string | null>(null);
  const [linkRevision, setLinkRevision]   = useState<{ numero: number; nueva: boolean } | null>(null);
  const [generandoLink, setGenerandoLink] = useState(false);
  const [enviandoWA, setEnviandoWA]       = useState(false);
  const [enviandoEmail, setEnviandoEmail] = useState(false);
  const [pedidos, setPedidos]             = useState<PedidoResumen[]>([]);
  const [confirmAcreditar, setConfirmAcreditar] = useState(false);
  const [acreditando, setAcreditando]     = useState(false);
  const [mostrarOportunidad, setMostrarOportunidad] = useState(false);
  const [oportunidadVinculada, setOportunidadVinculada] = useState<Oportunidad | null>(null);
  const [extendiendoValidez, setExtendiendoValidez] = useState(false);

  async function extenderValidez(dias: number) {
    setExtendiendoValidez(true);
    try {
      await api.patch(`/operaciones/${id}/extender-validez`, { dias });
      toast.success(`Validez extendida +${dias} días`);
      await cargarDetalle();
      onRefresh();
    } catch (e) {
      toastApiError(e, { fallback: 'No se pudo extender la validez' });
    } finally {
      setExtendiendoValidez(false);
    }
  }

  // ESC cierra el modal
  useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [onClose]);

  const todosItemsEnviados = (itemsTotal ?? 0) > 0 && (itemsEnPedido ?? 0) >= (itemsTotal ?? 1);

  function cargarDetalle() {
    return api.get<OpDetalle>(`/operaciones/${id}`)
      .then(d => {
        setOp(d);
        setLoading(false);
        if (d.estado === 'aprobado') {
          api.get<PedidoResumen[]>(`/pedidos?operacion_id=${d.id}`)
            .then(setPedidos)
            .catch(() => {});
        }
        // ¿Ya se registró una oportunidad futura para este presupuesto? Si la hay
        // y sigue abierta, la franja de "¿lo va a retomar?" debe mostrar la
        // confirmación en vez de volver a ofrecer registrarla.
        api.get<Oportunidad[]>(`/oportunidades?operacion_id_origen=${d.id}&vista=todas`)
          .then(rows => setOportunidadVinculada(rows.find(o => o.estado === 'pendiente' || o.estado === 'contactada') ?? null))
          .catch(() => {});
      });
  }

  useEffect(() => {
    setLoading(true); setError(null);
    cargarDetalle()
      .catch(err => { setError(err.message ?? 'Error al cargar'); setLoading(false); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // Acredita el recibo de la visita técnica como pago a cuenta de este presupuesto
  async function acreditarVisita(acreditar: boolean) {
    if (!op?.visita_tecnica) return;
    setAcreditando(true);
    try {
      const ruta = acreditar ? 'bonificar' : 'desbonificar';
      await api.post(`/visitas-tecnicas/${op.visita_tecnica.id}/${ruta}`,
        acreditar ? { operacion_id: op.id } : {});
      toast.success(acreditar ? 'Visita acreditada al presupuesto' : 'Acreditación revertida');
      setConfirmAcreditar(false);
      await cargarDetalle();
      onRefresh();
    } catch (e) {
      toastApiError(e, { fallback: 'No se pudo acreditar la visita' });
    } finally {
      setAcreditando(false);
    }
  }

  // Tarjeta del crédito de la visita de relevamiento. Se usa en dos lugares: dentro del
  // panel de Cobranza cuando el presupuesto está aprobado, y como bloque suelto cuando
  // todavía no lo está. Acreditar no depende de la aprobación (el backend solo bloquea
  // cancelado/rechazado), y el error típico — visita generada sin costo, corregida
  // después — se arregla justamente antes de que el cliente apruebe.
  function creditoVisitaCard(saldo: number) {
    const vt = op?.visita_tecnica;
    if (!vt) return null;
    const importe = Number(vt.costo_cobrado ?? 0);

    if (vt.cobro_estado === 'cobrada') {
      return (
        <div className="mb-2 p-3 rounded-xl bg-violet-50 border border-violet-200">
          {!confirmAcreditar ? (
            <>
              <p className="text-xs font-semibold text-violet-800 flex items-center gap-1.5">
                <Ruler size={13} className="text-violet-600" />
                Visita de Relevamiento de Datos {vt.numero} — cobrada {formatCurrency(importe)}
              </p>
              <p className="text-[11px] text-violet-700 mt-0.5">
                Podés acreditar ese importe como pago a cuenta de este presupuesto.
              </p>
              <button onClick={() => setConfirmAcreditar(true)}
                className="mt-2 w-full py-2 bg-violet-600 hover:bg-violet-700 text-white rounded-lg text-xs font-semibold transition-colors">
                Acreditar al presupuesto
              </button>
            </>
          ) : (
            <>
              <p className="text-xs font-semibold text-violet-800">¿Acreditar la visita?</p>
              <p className="text-[11px] text-violet-700 mt-1">
                Se acreditan {formatCurrency(importe)} como pago a cuenta.
                El recibo {vt.recibo_numero ?? ''} queda vinculado a este presupuesto.
              </p>
              {importe > saldo + 0.01 && (
                <p className="text-[11px] text-amber-700 mt-1 font-medium">
                  El crédito supera el saldo pendiente — quedará un excedente de{' '}
                  {formatCurrency(importe - saldo)} sin aplicar.
                </p>
              )}
              <div className="flex gap-2 mt-2">
                <button onClick={() => acreditarVisita(true)} disabled={acreditando}
                  className="flex-1 py-2 bg-violet-600 hover:bg-violet-700 disabled:opacity-60 text-white rounded-lg text-xs font-semibold">
                  {acreditando ? 'Acreditando...' : 'Confirmar'}
                </button>
                <button onClick={() => setConfirmAcreditar(false)}
                  className="px-3 py-2 border border-violet-200 text-violet-700 rounded-lg text-xs font-semibold hover:bg-white">
                  Cancelar
                </button>
              </div>
            </>
          )}
        </div>
      );
    }

    if (vt.cobro_estado === 'bonificada') {
      return (
        <div className="mb-2 flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-violet-50 border border-violet-200">
          <span className="text-[11px] text-violet-700">
            Visita {vt.numero} acreditada
            {vt.recibo_numero && <> · {vt.recibo_numero}</>}
            {' '}({formatCurrency(importe)})
          </span>
          <button onClick={() => acreditarVisita(false)} disabled={acreditando}
            className="text-[11px] font-bold text-violet-600 hover:underline disabled:opacity-60 shrink-0">
            Revertir
          </button>
        </div>
      );
    }

    return null;
  }

  async function generarLink() {
    if (esVencido) {
      toast.error('El presupuesto está vencido. Editalo para actualizar la fecha de validez antes de compartir.');
      return;
    }
    setGenerandoLink(true);
    try {
      const { url, revision, nueva } = await api.post<{ token: string; url: string; revision: number; nueva: boolean }>(
        `/operaciones/${id}/generar-link`, {}
      );
      setLinkUrl(url);
      setLinkRevision({ numero: revision, nueva });
      onRefresh();
    } catch (e) {
      toastApiError(e, { fallback: 'No se pudo generar el link' });
    } finally { setGenerandoLink(false); }
  }

  async function enviarWhatsApp() {
    if (!op) return;
    setEnviandoWA(true);
    try {
      const res = await api.post<{ enviado: boolean; numero: string; url: string; revision: number; nueva: boolean }>(
        `/operaciones/${id}/enviar-whatsapp`, {}
      );
      setLinkUrl(res.url);
      setLinkRevision({ numero: res.revision, nueva: res.nueva });
      setOp(prev => prev ? { ...prev, enviado_wa_at: new Date().toISOString() } : prev);
      onRefresh();
      toast.success(`Mensaje enviado al ${res.numero}`);
    } catch (e) {
      toastApiError(e, { fallback: 'Error al enviar por WhatsApp' });
    } finally {
      setEnviandoWA(false);
    }
  }

  async function enviarEmail() {
    if (!op) return;
    setEnviandoEmail(true);
    try {
      const res = await api.post<{ enviado: boolean; email: string; url: string; revision: number; nueva: boolean }>(
        `/operaciones/${id}/enviar-email`, {}
      );
      setLinkUrl(res.url);
      setLinkRevision({ numero: res.revision, nueva: res.nueva });
      onRefresh();
      toast.success(`Presupuesto enviado a ${res.email}`);
    } catch (e) {
      toastApiError(e, { fallback: 'Error al enviar por email' });
    } finally {
      setEnviandoEmail(false);
    }
  }

  async function cambiarEstado(nuevoEstado: EstadoOperacion) {
    if (!op) return;
    setCambiando(true);
    await api.patch(`/operaciones/${id}/estado`, { estado: nuevoEstado });
    const updated = { ...op, estado: nuevoEstado };
    setOp(updated);
    onEstadoChange(id, nuevoEstado);
    onRefresh();
    setCambiando(false);
  }

  async function desaprobar() {
    if (!op) return;
    setDesaprobando(true);
    try {
      const row = await api.post<{ estado: EstadoOperacion }>(`/operaciones/${id}/desaprobar`, {});
      setOp(prev => prev ? { ...prev, estado: row.estado, aprobado_online_at: null } : prev);
      onEstadoChange(id, row.estado);
      onRefresh();
      setConfirmarDesaprobar(false);
      toast.success('Aprobación deshecha');
    } catch (e) {
      toastApiError(e, { fallback: 'No se pudo deshacer la aprobación' });
    } finally {
      setDesaprobando(false);
    }
  }

  async function resolverRespuesta() {
    if (!op) return;
    setResolviendo(true);
    try {
      await api.patch(`/operaciones/${id}/resolver-respuesta`, {});
      setOp(prev => prev ? { ...prev, respuesta_cliente: null, respuesta_cliente_at: null } : prev);
      onRefresh();
      toast.success('Seguimiento marcado como atendido');
    } catch (e) {
      toastApiError(e, { fallback: 'No se pudo actualizar' });
    } finally {
      setResolviendo(false);
    }
  }

  const esAprobado  = op?.estado === 'aprobado';
  const esAnulado = op?.estado === 'cancelado';
  const puedeEditar = op && !esAprobado && !esAnulado;
  // Chequeo primario: ¿quedan ítems "a relevar" sin resolver? Cubre tanto el caso con
  // visita ya generada como el de un ítem recién agregado que todavía no tiene visita.
  const tienePendientes = !!op?.tiene_items_a_relevar;
  const vtPendiente = tienePendientes
    ? (op?.visita_tecnica && !['convertida', 'cancelada'].includes(op.visita_tecnica.estado) ? op.visita_tecnica : null)
    : null;
  const esVencido   = op?.fecha_validez
    ? new Date(op.fecha_validez.slice(0, 10) + 'T23:59:59') < new Date()
    : false;
  const subtotal    = op ? op.items.reduce((s, it) => s + Number(it.precio_total), 0) : 0;
  const costoEnvio  = op?.forma_envio === 'envio_empresa' ? Number(op.costo_envio ?? 0) : 0;
  const total       = subtotal + costoEnvio;
  const esCuotas    = op?.forma_pago === 'Tarjeta de crédito 3 cuotas sin interés';
  const fmtEnvio    = op?.forma_envio ? FORMA_ENVIO_LABEL[op.forma_envio] : null;
  const EnvioIcon   = fmtEnvio?.icon ?? null;

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-black/50">
      <div className="flex min-h-full items-start justify-center p-4 pt-6">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-3xl mb-6">
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200">
          <div className="flex items-center gap-3">
            <FileText size={16} className="text-violet-600" />
            <div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-bold text-gray-900">{op?.numero ?? '...'}</span>
                {op && (
                  <span data-nivel="1" className={cn('text-xs font-bold px-2 py-[3px] rounded-md', estadoDoc(op.estado).solid)}>
                    {estadoDoc(op.estado).label}
                  </span>
                )}
                {op && !op.enviado_wa_at && !['aprobado', 'cancelado', 'rechazado'].includes(op.estado) && (
                  <span className="text-xs px-2 py-0.5 rounded-full font-semibold bg-orange-50 text-orange-700 border border-orange-200">
                    ✉ Pendiente de envío
                  </span>
                )}
                {op && op.respuesta_cliente && RESPUESTA_CLIENTE[op.respuesta_cliente] && op.estado !== 'aprobado' && (
                  <span className={cn('text-xs px-2 py-0.5 rounded-full font-semibold border', RESPUESTA_CLIENTE[op.respuesta_cliente].cls)}>
                    {RESPUESTA_CLIENTE[op.respuesta_cliente].label}
                  </span>
                )}
                {tienePendientes && (
                  <span className="text-xs px-2 py-0.5 rounded-full font-semibold bg-amber-50 text-amber-700 border border-amber-200">
                    {vtPendiente ? `Esperando relevamiento — ${vtPendiente.numero}` : 'Ítems pendientes de relevar'}
                  </span>
                )}
                {op?.revision_vigente && ['presupuesto', 'enviado'].includes(op.estado) && (
                  op.revision_vigente.primera_vista_at
                    ? <span title={`Abierto por primera vez el ${formatDate(op.revision_vigente.primera_vista_at)} · ${op.revision_vigente.vistas} apertura${op.revision_vigente.vistas !== 1 ? 's' : ''}`}
                        className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full font-semibold bg-sky-50 text-sky-700 border border-sky-200">
                        <Eye size={12} /> El cliente lo vio {haceCuanto(op.revision_vigente.ultima_vista_at ?? op.revision_vigente.primera_vista_at)}
                      </span>
                    : <span title="El link de la última revisión todavía no fue abierto"
                        className="inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full font-semibold bg-gray-50 text-gray-600 border border-gray-200">
                        <EyeOff size={12} /> Todavía no lo abrió
                      </span>
                )}
                {op?.revision_vigente && !op.revision_vigente.coincide_con_vivo && (
                  <span title="Se editó después del último envío — el cliente todavía ve la versión anterior en su link"
                    className="text-xs px-2 py-0.5 rounded-full font-semibold bg-violet-50 text-violet-700 border border-violet-200">
                    Editado después de la Rev. {op.revision_vigente.numero} — reenviar
                  </span>
                )}
              </div>
              {op && <p className="text-xs text-gray-600 mt-0.5">{formatDate(op.created_at)}</p>}
            </div>
          </div>
          <div className="flex items-center gap-2">
            {op && (
              <>
                {puedeEditar && (
                  <button onClick={() => navigate(`/presupuestos/${id}/editar`)}
                    className="flex items-center gap-1.5 px-3 py-1.5 text-xs bg-violet-50 hover:bg-violet-100 text-violet-700 border border-violet-200 rounded-lg font-medium transition-colors">
                    <Pen size={13} /> Editar
                  </button>
                )}
                {/* El crédito de la visita técnica no es seña del cliente: no habilita comprarle al proveedor */}
                {esAprobado && Number(op.cobrado_total) - Number(op.credito_visita ?? 0) > 0.01 && (
                  <button onClick={() => { onClose(); navigate(`/compras/nueva-solicitud?operacion_id=${op.id}`); }}
                    className="flex items-center gap-1.5 px-3 py-1.5 text-xs bg-lime-50 hover:bg-lime-100 text-lime-700 border border-lime-200 rounded-lg font-medium transition-colors">
                    <ShoppingCart size={13} />
                    {pedidos.filter(p => p.estado !== 'cancelado').length > 0 ? 'Otro pedido' : 'Pedido al proveedor'}
                  </button>
                )}
                <button onClick={() => window.open(`/imprimir/presupuesto/${id}`, '_blank')}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-xs bg-gray-50 hover:bg-gray-100 text-gray-600 border border-gray-200 rounded-lg font-medium transition-colors">
                  <Printer size={13} /> PDF
                </button>
                {!esAnulado && (
                <button onClick={generarLink} disabled={generandoLink || esVencido || tienePendientes}
                  title={
                    tienePendientes
                      ? (vtPendiente
                          ? `Falta relevar la Visita de Relevamiento de Datos ${vtPendiente.numero} antes de compartir`
                          : 'Hay ítems pendientes de relevar antes de compartir')
                    : esVencido ? 'Presupuesto vencido — actualizá la fecha de validez antes de compartir'
                    : undefined
                  }
                  className={`flex items-center gap-1.5 px-3 py-1.5 text-xs border rounded-lg font-medium transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                    esVencido || tienePendientes
                      ? 'bg-gray-50 text-gray-600 border-gray-200'
                      : 'bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border-emerald-200'
                  }`}>
                  <Share2 size={13} /> {generandoLink ? '...' : 'Compartir'}
                </button>
                )}
              </>
            )}
            <button onClick={onClose} className="p-1.5 hover:bg-gray-100 rounded-lg">
              <X size={16} className="text-gray-600" />
            </button>
          </div>
        </div>

        {linkUrl && (
          <div className="mx-5 mt-4 bg-emerald-50 border border-emerald-200 rounded-xl p-3 space-y-2.5">
            <p className="text-xs font-semibold text-emerald-800 flex items-center gap-1.5">
              <Check size={12} className="text-emerald-600" />
              {linkRevision
                ? `Link de aprobación listo — Rev. ${linkRevision.numero}${linkRevision.nueva ? '' : ' (mismo link, sin cambios)'}`
                : 'Link de aprobación listo'}
            </p>
            {/* URL (solo referencia, sin copiar) */}
            <input readOnly value={linkUrl}
              className="w-full text-xs bg-white border border-emerald-200 rounded-lg px-2.5 py-1.5 text-gray-700 font-mono select-all"
              onClick={e => (e.target as HTMLInputElement).select()} />
            {/* Acción única: enviar por WhatsApp */}
            <button onClick={enviarWhatsApp} disabled={enviandoWA}
              className="w-full flex items-center justify-center gap-1.5 py-2 bg-[#25D366] hover:bg-[#1ebe5a] disabled:opacity-60 disabled:cursor-not-allowed text-white rounded-lg text-xs font-semibold transition-colors">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z" /></svg>
              {enviandoWA ? 'Enviando...' : 'Enviar por WhatsApp'}
            </button>
            {op?.cliente.email && (
              <button onClick={enviarEmail} disabled={enviandoEmail}
                className="w-full flex items-center justify-center gap-1.5 py-2 bg-sky-600 hover:bg-sky-700 disabled:opacity-60 disabled:cursor-not-allowed text-white rounded-lg text-xs font-semibold transition-colors">
                <Mail size={12} />
                {enviandoEmail ? 'Enviando...' : 'Enviar por email'}
              </button>
            )}
            <p className="text-[10px] text-emerald-700 text-center">
              Si editás y volvés a compartir se genera un link nuevo — los anteriores siguen visibles para el cliente
            </p>
          </div>
        )}

        {op && op.respuesta_cliente && RESPUESTA_CLIENTE[op.respuesta_cliente] && !['aprobado','rechazado'].includes(op.estado) && (
          <div className="mx-5 mt-4 bg-sky-50 border border-sky-200 rounded-xl p-3 space-y-2">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <p className="text-xs font-semibold text-sky-800">
                {RESPUESTA_CLIENTE[op.respuesta_cliente].label} — {formatDate(op.respuesta_cliente_at ?? op.created_at)}
              </p>
            </div>
            {op.respuesta_cliente_detalle && (
              <p className="text-xs text-sky-700 bg-white border border-sky-100 rounded-lg px-3 py-2 whitespace-pre-wrap">
                {op.respuesta_cliente_detalle}
              </p>
            )}
            <div className="flex items-center gap-2 flex-wrap">
              {op.respuesta_cliente === 'llamada' && op.cliente.telefono && (
                <a href={`tel:${op.cliente.telefono}`}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-sky-200 text-sky-700 text-xs font-semibold hover:bg-sky-100">
                  <Phone size={12}/> Llamar
                </a>
              )}
              {op.respuesta_cliente === 'modificar' && puedeEditar && (
                <button onClick={() => { onClose(); navigate(`/presupuestos/${id}/editar`); }}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-sky-200 text-sky-700 text-xs font-semibold hover:bg-sky-100">
                  <Pen size={12}/> Editar y reenviar
                </button>
              )}
              <button onClick={resolverRespuesta} disabled={resolviendo}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 disabled:opacity-60 text-white text-xs font-semibold">
                <Check size={12}/> {resolviendo ? '...' : 'Marcar atendido'}
              </button>
            </div>
          </div>
        )}

        {loading ? (
          <div className="flex items-center justify-center py-20 text-gray-600 text-sm">Cargando...</div>
        ) : error ? (
          <div className="flex items-center justify-center py-20 text-red-500 text-sm">{error}</div>
        ) : op ? (
          <div className="divide-y divide-gray-100">
            {op.estado === 'cancelado' && <BannerAnulado op={op} />}
            <div className="px-5 py-4">
              <div className="flex items-center gap-2 mb-2.5">
                <User size={13} className="text-gray-600" />
                <p className="text-[10px] font-semibold text-gray-600 uppercase tracking-wider">Cliente</p>
              </div>
              <p className="text-sm font-semibold text-gray-900">
                {op.cliente.tipo_persona === 'juridica'
                  ? op.cliente.razon_social
                  : `${op.cliente.apellido ?? ''} ${op.cliente.nombre ?? ''}`.trim()}
              </p>
              <div className="flex gap-4 mt-1 text-xs text-gray-600">
                {op.cliente.telefono  && <span>{op.cliente.telefono}</span>}
                {op.cliente.email     && <span>{op.cliente.email}</span>}
                {(op.cliente.direccion || op.cliente.localidad) && (
                  <span>{[op.cliente.direccion, op.cliente.localidad].filter(Boolean).join(', ')}</span>
                )}
              </div>
            </div>

            <div className="px-5 py-3 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              {op.tipo_proyecto   && <div><span className="text-gray-600">Proyecto: </span><span className="font-medium">{op.tipo_proyecto}</span></div>}
              {op.tiempo_entrega  && <div><span className="text-gray-600">Entrega: </span><span className="font-medium">{op.tiempo_entrega} días</span></div>}
              {op.fecha_validez   && (
                <div>
                  <span className="text-gray-600">Válido hasta: </span>
                  <span className={cn('font-medium', esVencido && 'text-red-500 font-bold')}>
                    {formatDate(op.fecha_validez.slice(0, 10) + 'T12:00:00')}
                  </span>
                  {['presupuesto','enviado'].includes(op.estado) && (
                    <span className="ml-2 inline-flex gap-1">
                      {[7, 15].map(dias => (
                        <button key={dias} onClick={() => extenderValidez(dias)} disabled={extendiendoValidez}
                          title={`Extender validez ${dias} días`}
                          className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-sky-50 hover:bg-sky-100 disabled:opacity-50 text-sky-700 border border-sky-200">
                          +{dias}d
                        </button>
                      ))}
                    </span>
                  )}
                </div>
              )}
              {op.forma_pago      && <div className="col-span-2"><span className="text-gray-600">Pago: </span><span className="font-semibold text-violet-700">{op.forma_pago}</span></div>}
            </div>

            <div className="px-5 py-4">
              <div className="flex items-center gap-2 mb-3">
                <Package size={13} className="text-gray-600" />
                <p className="text-[10px] font-semibold text-gray-600 uppercase tracking-wider">Ítems ({op.items.length})</p>
              </div>
              <div className="space-y-2.5">
                {op.items.map((item, i) => {
                  const attr = item.producto_atributos ?? {};
                  const hojas = (attr as any).hojas ? `${(attr as any).hojas} hojas` : (attr as any).config_hojas ? String((attr as any).config_hojas) : null;
                  const specs = [
                    item.tipo_abertura_nombre, item.sistema_nombre, item.color, hojas,
                    (item.medida_ancho || item.medida_alto) ? `${item.medida_ancho ?? '?'} × ${item.medida_alto ?? '?'} m` : null,
                  ].filter(Boolean).join(' · ');
                  return (
                    <div key={item.id} className="flex items-start justify-between gap-3 py-2 border-b border-gray-200 last:border-0">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold text-gray-600 shrink-0">{i + 1}.</span>
                          <span className="text-sm font-semibold text-gray-800 truncate">{specs || item.descripcion}</span>
                          {item.cantidad > 1 && <span className="text-xs text-gray-600 shrink-0">× {item.cantidad}</span>}
                        </div>
                        {specs && item.descripcion && item.descripcion !== specs && (
                          <p className="text-[11px] text-gray-600 mt-0.5 ml-4">{item.descripcion}</p>
                        )}
                        {item.accesorios.length > 0 && <p className="text-[11px] text-gray-600 mt-0.5 ml-4">Incluye: {item.accesorios.join(', ')}</p>}
                        {item.incluye_instalacion && <span className="ml-4 text-[10px] text-emerald-600 font-medium">✓ Con instalación</span>}
                      </div>
                      <span className="text-sm font-bold text-gray-800 shrink-0">{formatCurrency(Number(item.precio_total))}</span>
                    </div>
                  );
                })}
              </div>
            </div>

            <RevisionesEnviadas operacionId={op.id} numero={op.numero} />
            <VersionesPresupuesto operacionId={op.id} numero={op.numero} />

            <div className="px-5 py-4 space-y-2">
              {fmtEnvio && (
                <div className="flex items-center gap-2 text-xs text-gray-600">
                  <CreditCard size={13} className="text-gray-600" />
                  {EnvioIcon && <EnvioIcon size={13} className="text-gray-600" />}
                  <span>{fmtEnvio.label}</span>
                  {costoEnvio > 0 && <span className="font-semibold">({formatCurrency(costoEnvio)})</span>}
                </div>
              )}
              <div className="flex items-center justify-end gap-3">
                {costoEnvio > 0 && (
                  <span className="text-xs text-gray-600">Productos: {formatCurrency(subtotal)} + Envío: {formatCurrency(costoEnvio)}</span>
                )}
                <span className="text-xs text-gray-600">Total:</span>
                {Number(op.bonificacion_monto ?? 0) > 0.01 && (
                  <span className="text-sm text-gray-500 line-through">{formatCurrency(total)}</span>
                )}
                <span className="text-xl font-bold text-gray-900">{formatCurrency(total - Number(op.bonificacion_monto ?? 0))}</span>
              </div>
              {Number(op.bonificacion_monto ?? 0) > 0.01 && (
                <div className="flex justify-end">
                  <span className="text-xs text-emerald-700 font-semibold bg-emerald-50 px-3 py-1 rounded-lg border border-emerald-100" data-testid="chip-bonificacion">
                    Bonificación {rotuloBonificacion(op.bonificacion_tipo, op.bonificacion_valor)}
                    {op.bonificacion_motivo ? ` — ${op.bonificacion_motivo}` : ''}: −{formatCurrency(Number(op.bonificacion_monto))}
                  </span>
                </div>
              )}
              {esCuotas && total > 0 && (
                <div className="flex justify-end">
                  <span className="text-xs text-violet-600 font-semibold bg-violet-50 px-3 py-1 rounded-lg border border-violet-100">
                    3 cuotas de {formatCurrency(total / 3)}
                  </span>
                </div>
              )}
              {op.notas && (
                <div className="mt-2 bg-amber-50 rounded-lg px-3 py-2 text-xs text-amber-700 border border-amber-100">{op.notas}</div>
              )}
            </div>

            {/* Presupuesto todavía sin aprobar: el panel de Cobranza no se muestra, pero el
                crédito de la visita sí tiene que poder acreditarse — si no, una visita
                corregida a último momento queda sin reflejarse en la proforma. */}
            {op.estado !== 'aprobado' && op.visita_tecnica && (
              <div className="px-5 pb-4">
                {creditoVisitaCard(Math.max(0, total - Number(op.cobrado_total ?? 0) - Number(op.total_descuentos ?? 0) - Number(op.devuelto_a_saldo ?? 0)))}
              </div>
            )}

            {op.estado === 'aprobado' && (() => {
              const cobrado       = Number(op.cobrado_total    ?? 0);
              const descuentos    = Number(op.total_descuentos ?? 0);
              const creditoVisita = Number(op.credito_visita   ?? 0);
              const devuelto      = Number(op.devuelto_a_saldo ?? 0);
              const saldo      = Math.max(0, total - cobrado - descuentos - devuelto);
              const pct        = total > 0 ? Math.min(100, Math.round((cobrado + descuentos + devuelto) / total * 100)) : 0;
              const ecLabel    = cobrado < 0.01 ? 'Sin cobrar' : saldo < 0.01 ? 'Cobrado' : 'Pago parcial (seña)';
              const ecColor    = cobrado < 0.01 ? 'text-amber-600' : saldo < 0.01 ? 'text-emerald-600' : 'text-sky-600';
              return (
                <div className="px-5 py-4 bg-gray-50/60">
                  <div className="flex items-center justify-between mb-3">
                    <div className="flex items-center gap-2">
                      <Receipt size={13} className="text-gray-600" />
                      <p className="text-[10px] font-semibold text-gray-600 uppercase tracking-wider">Cobranza</p>
                    </div>
                    <span className={cn('text-[10px] font-semibold', ecColor)}>{ecLabel}</span>
                  </div>
                  <div className="grid grid-cols-3 gap-2 sm:gap-3 mb-3 text-center">
                    <div className="bg-white rounded-lg px-2 py-2 border border-gray-200">
                      <p className="text-[9px] text-gray-600 uppercase tracking-wide mb-1">Total</p>
                      <p className="text-xs font-bold text-gray-800">{formatCurrency(total)}</p>
                    </div>
                    <div className="bg-emerald-50 rounded-lg px-2 py-2 border border-emerald-100">
                      <p className="text-[9px] text-gray-600 uppercase tracking-wide mb-1">Cobrado</p>
                      <p className="text-xs font-bold text-emerald-700">{formatCurrency(cobrado)}</p>
                      {descuentos > 0.01 && (
                        <p className="text-[9px] text-violet-500 mt-0.5">+{formatCurrency(descuentos)} bonif.</p>
                      )}
                      {creditoVisita > 0.01 && (
                        <p className="text-[9px] text-violet-500 mt-0.5">incl. {formatCurrency(creditoVisita)} visita</p>
                      )}
                    </div>
                    <div className={cn('rounded-lg px-2 py-2 border', saldo > 0.01 ? 'bg-amber-50 border-amber-100' : 'bg-gray-50 border-gray-200')}>
                      <p className="text-[9px] text-gray-600 uppercase tracking-wide mb-1">Saldo</p>
                      <p className={cn('text-xs font-bold', saldo > 0.01 ? 'text-amber-700' : 'text-gray-600')}>{formatCurrency(saldo)}</p>
                      {devuelto > 0.01 && (
                        <p className="text-[9px] text-violet-500 mt-0.5">−{formatCurrency(devuelto)} devuelto</p>
                      )}
                    </div>
                  </div>
                  {total > 0 && (
                    <div className="mb-3">
                      <div className="h-1.5 bg-gray-200 rounded-full overflow-hidden">
                        <div className="h-full bg-emerald-500 rounded-full transition-all" style={{ width: `${pct}%` }} />
                      </div>
                      <p className="text-[10px] text-gray-600 mt-1 text-right">{pct}% cobrado</p>
                    </div>
                  )}
                  {/* Visita de relevamiento cobrada: se puede acreditar como pago a cuenta */}
                  {creditoVisitaCard(saldo)}

                  {saldo > 0.01 && (
                    <button
                      onClick={() => { onClose(); navigate(`/recibos/nuevo?operacion_id=${op.id}&cliente_id=${op.cliente_id}&monto=${Math.round(saldo)}&concepto=${encodeURIComponent(cobrado > 0.01 ? 'Cancelación de saldo' : 'Pago total')}`); }}
                      className="w-full flex items-center justify-center gap-2 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-semibold transition-colors"
                    >
                      <Receipt size={13} /> Registrar cobro
                    </button>
                  )}
                  {/* Todo en stock: no hace falta pedido, se puede entregar directo */}
                  {op.stock_cubre_todo && pedidos.filter(p => p.estado !== 'cancelado').length === 0 && (
                    <div className="mt-1 p-3 rounded-xl bg-sky-50 border border-sky-200">
                      <p className="text-xs font-semibold text-sky-800 flex items-center gap-1.5">
                        <Package size={13} className="text-sky-600" /> Todo en stock — lista para entregar
                      </p>
                      <p className="text-[11px] text-sky-700 mt-0.5">
                        No necesitás pedido al proveedor. Hacé un pedido solo si querés reponer stock.
                      </p>
                      <button
                        onClick={() => { onClose(); navigate(`/remitos/nuevo?operacion_id=${op.id}&cliente_id=${op.cliente_id}`); }}
                        className="w-full flex items-center justify-center gap-2 py-2 bg-sky-600 hover:bg-sky-700 text-white rounded-lg text-xs font-semibold transition-colors mt-2"
                      >
                        <Truck size={13} /> Registrar entrega (remito)
                      </button>
                      <button
                        onClick={() => { onClose(); navigate(`/compras/nueva-solicitud?operacion_id=${op.id}`); }}
                        className="w-full text-[11px] text-sky-600 hover:underline font-semibold mt-1.5"
                      >
                        Reponer stock igual →
                      </button>
                    </div>
                  )}
                  {cobrado - creditoVisita > 0.01 && !todosItemsEnviados && !op.stock_cubre_todo && (
                    <button
                      onClick={() => { onClose(); navigate(`/compras/nueva-solicitud?operacion_id=${op.id}`); }}
                      className="w-full flex items-center justify-center gap-2 py-2 bg-lime-500 hover:bg-lime-600 text-white rounded-xl text-xs font-semibold transition-colors mt-1"
                    >
                      <ShoppingCart size={13} />
                      {pedidos.filter(p => p.estado !== 'cancelado').length > 0
                        ? 'Generar pedido a otro proveedor'
                        : 'Generar pedido al proveedor'}
                    </button>
                  )}

                  {/* Pedidos vinculados — trazabilidad por proveedor */}
                  {pedidos.length > 0 && (
                    <div className="mt-3 pt-3 border-t border-gray-200">
                      <div className="flex items-center justify-between mb-2">
                        <div className="flex items-center gap-2">
                          <ShoppingCart size={11} className="text-gray-600" />
                          <p className="text-[10px] font-semibold text-gray-600 uppercase tracking-wider">
                            Pedidos al proveedor ({pedidos.length})
                          </p>
                        </div>
                      </div>
                      <div className="space-y-1.5">
                        {pedidos.map(ped => {
                          const estadoColor = {
                            pendiente: 'bg-gray-100 text-gray-600',
                            enviado:   'bg-blue-100 text-blue-700',
                            recibido:  'bg-emerald-100 text-emerald-700',
                            cancelado: 'bg-red-100 text-red-600',
                          }[ped.estado] ?? 'bg-gray-100 text-gray-600';
                          return (
                            <button
                              key={ped.id}
                              onClick={() => { onClose(); navigate(`/pedidos?operacion_id=${op.id}`); }}
                              className="w-full flex items-center justify-between px-3 py-2 bg-white border border-gray-200 rounded-lg hover:border-lime-300 hover:bg-lime-50 transition-colors text-left"
                            >
                              <div className="min-w-0">
                                <p className="text-xs font-semibold text-gray-700">{ped.numero}</p>
                                <p className="text-[10px] text-gray-600 truncate">{ped.proveedor.nombre}</p>
                                {ped.monto_total > 0 && (
                                  <p className="text-[10px] text-gray-600">{formatCurrency(ped.monto_total)}</p>
                                )}
                              </div>
                              <span className={cn('text-[10px] font-semibold px-2 py-0.5 rounded-full shrink-0 ml-2', estadoColor)}>
                                {ped.estado}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                      {/* Aviso si pedidos pendientes de recepción */}
                      {pedidos.some(p => p.estado !== 'cancelado' && p.estado !== 'recibido') && (
                        <p className="text-[10px] text-amber-600 mt-2 flex items-center gap-1">
                          <span>⚠</span> Hay pedidos que aún no fueron recibidos
                        </p>
                      )}
                    </div>
                  )}
                </div>
              );
            })()}

            {!esAprobado && !esAnulado && (
              <div className="px-5 py-3 flex items-center gap-2 bg-gray-50 rounded-b-2xl">
                <span className="text-xs text-gray-600 mr-1">Cambiar estado:</span>
                {op.estado !== 'aprobado' && (
                  <button onClick={() => cambiarEstado('aprobado')} disabled={cambiando || tienePendientes}
                    title={
                      tienePendientes
                        ? (vtPendiente
                            ? `Falta relevar la Visita de Relevamiento de Datos ${vtPendiente.numero} antes de aprobar`
                            : 'Hay ítems pendientes de relevar antes de aprobar')
                        : undefined
                    }
                    className="flex items-center gap-1 px-2.5 py-1.5 text-xs bg-green-50 hover:bg-green-100 text-green-700 rounded-lg font-medium disabled:opacity-50 disabled:cursor-not-allowed">
                    <CheckCircle size={11} /> Aceptar
                  </button>
                )}
                {op.estado !== 'rechazado' && (
                  <button onClick={() => cambiarEstado('rechazado')} disabled={cambiando}
                    className="flex items-center gap-1 px-2.5 py-1.5 text-xs bg-red-50 hover:bg-red-100 text-red-700 rounded-lg font-medium disabled:opacity-50">
                    <XCircle size={11} /> Rechazar
                  </button>
                )}
              </div>
            )}

            {['aprobado', 'en_produccion', 'listo', 'instalado', 'entregado'].includes(op.estado) && (
              <div className="px-5 py-3 border-t border-gray-200 flex flex-col sm:flex-row sm:items-center gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wide text-gray-500">Facturación</span>
                <FacturasVinculadas operacionId={op.id} />
              </div>
            )}

            {op.pagos_online && op.pagos_online.length > 0 && (
              <div className="px-5 py-3 border-t border-gray-200" data-testid="pagos-online">
                <p className="text-[11px] font-bold uppercase tracking-wide text-gray-500 mb-2">Pagos online (Mercado Pago)</p>
                <div className="space-y-2">
                  {op.pagos_online.map(pg => {
                    const est = PAGO_ONLINE_ESTADO[pg.estado] ?? { label: pg.estado, cls: 'bg-gray-100 text-gray-700 border-gray-200' };
                    const medio = [pg.medio, pg.cuotas && pg.cuotas > 1 ? `${pg.cuotas} cuotas` : pg.cuotas === 1 ? '1 pago' : null].filter(Boolean).join(' · ');
                    return (
                      <div key={pg.id} className="rounded-xl border border-gray-200 px-3 py-2 flex flex-wrap items-center gap-x-3 gap-y-1">
                        <span className="text-sm font-bold text-gray-800 tabular-nums">{formatCurrency(Number(pg.monto))}</span>
                        <span className="text-xs text-gray-600">{pg.tipo === 'sena' ? 'Seña' : 'Pago total'}</span>
                        <span className={cn('text-[11px] font-semibold px-2 py-0.5 rounded-full border', est.cls)}>{est.label}</span>
                        <span className="text-[11px] text-gray-500">{formatDate(pg.aprobado_at ?? pg.created_at)}</span>
                        {medio && <span className="text-xs text-gray-600 basis-full sm:basis-auto">{medio}</span>}
                        {pg.comision != null && Number(pg.comision) > 0 && (
                          <span className="text-xs text-gray-600">Comisión {formatCurrency(Number(pg.comision))}</span>
                        )}
                        {pg.recibo_numero && (
                          <span className="text-xs text-gray-700 sm:ml-auto">Recibo <span className="font-mono font-semibold">{pg.recibo_numero}</span></span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Devolución: solo si ya se entregó o instaló algo (el asistente avisa si no hay mercadería entregada) */}
            {['instalado', 'entregado'].includes(op.estado) && (
              <div className="px-5 py-3 border-t border-gray-200 flex flex-col sm:flex-row sm:items-center gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wide text-gray-500">Post venta</span>
                <button onClick={() => setDevolviendo(true)}
                  className="h-11 sm:h-auto flex items-center justify-center gap-1.5 px-3 sm:py-1.5 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-800 text-xs font-semibold">
                  <Undo2 size={13} /> Registrar devolución
                </button>
                <button onClick={() => setGenerandoServicio(true)} data-testid="btn-generar-servicio-op"
                  className="h-11 sm:h-auto flex items-center justify-center gap-1.5 px-3 sm:py-1.5 rounded-lg border border-teal-300 bg-teal-50 hover:bg-teal-100 text-teal-800 text-xs font-semibold">
                  <Wrench size={13} /> Generar servicio / garantía
                </button>
              </div>
            )}
            {generandoServicio && (
              <NuevoServicio desde={{ operacion_id: op.id }} onClose={() => setGenerandoServicio(false)}
                onGuardado={sid => { setGenerandoServicio(false); navigate(`/postventa/servicios/${sid}`); }} />
            )}
            {devolviendo && (
              <AsistenteDevolucion origen={{ operacion_id: op.id }} onClose={() => setDevolviendo(false)}
                onDone={() => { void cargarDetalle(); onRefresh(); }} />
            )}

            {/* Deshacer una aprobación hecha por error — solo si todavía no se generó
                nada sobre el presupuesto (recibo, pedido o remito); si ya hay, el backend
                lo rechaza y hay que anular esos documentos primero. */}
            {esAprobado && !confirmarDesaprobar && (
              <div className="px-5 py-3 flex justify-end bg-gray-50 rounded-b-2xl">
                <button onClick={() => setConfirmarDesaprobar(true)}
                  className="flex items-center gap-1 px-2.5 py-1.5 text-xs bg-white hover:bg-gray-100 text-gray-600 border border-gray-200 rounded-lg font-medium transition-colors">
                  <Undo2 size={11} /> Deshacer aprobación
                </button>
              </div>
            )}
            {esAprobado && confirmarDesaprobar && (
              <div className="p-4 mx-5 mb-4 bg-red-50 rounded-xl border border-red-200 space-y-3">
                <div className="flex items-center gap-2 text-red-700">
                  <AlertTriangle size={16} />
                  <p className="text-sm font-semibold">¿Deshacer la aprobación de {op.numero}?</p>
                </div>
                <p className="text-xs text-red-600">
                  Vuelve a {op.enviado_wa_at || op.revision_vigente ? '"Enviado"' : '"Pendiente de Aprobación"'}.
                  Si el cliente ya lo había aprobado por el link, esa marca también se borra.
                </p>
                <div className="flex gap-2">
                  <button onClick={desaprobar} disabled={desaprobando}
                    className="flex-1 bg-red-500 text-white text-sm font-semibold py-2 rounded-lg hover:bg-red-600 disabled:opacity-50">
                    {desaprobando ? <Loader2 size={14} className="animate-spin mx-auto" /> : 'Sí, deshacer'}
                  </button>
                  <button onClick={() => setConfirmarDesaprobar(false)}
                    className="flex-1 border border-gray-200 text-gray-600 text-sm font-semibold py-2 rounded-lg hover:bg-gray-50">
                    No, volver
                  </button>
                </div>
              </div>
            )}

            {/* Stock reservado: la venta está señada (nace con el primer pago) */}
            {(op.reservas?.length ?? 0) > 0 && (
              <PanelReserva operacionId={op.id} reservas={op.reservas!} onLiberada={() => void cargarDetalle()} />
            )}

            {/* Anular: presupuesto cargado por error, cliente equivocado, duplicado… (con motivo y detalle) */}
            {!['cancelado', 'entregado', 'instalado'].includes(op.estado) && !confirmarDesaprobar && (
              <div className="px-5 py-3 flex justify-end bg-gray-50">
                <AnularPresupuesto id={op.id} numero={op.numero}
                  onAnulado={() => { onEstadoChange(id, 'cancelado'); onRefresh(); void cargarDetalle(); }} />
              </div>
            )}

            {/* Recotizar: revisar la proforma y adecuarla a lo que pidió el cliente */}
            {['presupuesto', 'enviado'].includes(op.estado) && <FranjaRecotizar operacionId={op.id} />}

            {/* ¿Lo va a retomar más adelante? — rechazado, o vencido sin confirmar */}
            {(op.estado === 'rechazado' || (esVencido && ['presupuesto', 'enviado'].includes(op.estado))) && (
              oportunidadVinculada ? (
                <div className="mx-5 mb-4 flex items-center gap-3 px-4 py-3 bg-emerald-50 border border-emerald-200 rounded-xl">
                  <CheckCircle size={16} className="text-emerald-600 shrink-0" />
                  <p className="flex-1 text-xs text-emerald-700">
                    Oportunidad futura cargada — contactar el{' '}
                    <span className="font-bold">
                      {new Date(oportunidadVinculada.fecha_recontacto.slice(0, 10) + 'T12:00:00').toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' })}
                    </span>
                  </p>
                </div>
              ) : (
                <div className="mx-5 mb-4 flex items-center gap-3 px-4 py-3 bg-fuchsia-50 border border-fuchsia-200 rounded-xl">
                  <Target size={16} className="text-fuchsia-500 shrink-0" />
                  <p className="flex-1 text-xs text-fuchsia-700">¿El cliente lo va a retomar más adelante? Guardalo como oportunidad futura para no perderlo de vista.</p>
                  <button onClick={() => setMostrarOportunidad(true)}
                    className="shrink-0 px-3 py-1.5 bg-fuchsia-600 hover:bg-fuchsia-700 text-white text-xs font-bold rounded-lg">
                    Registrar
                  </button>
                </div>
              )
            )}
          </div>
        ) : null}
      </div>
      </div>

      {mostrarOportunidad && op && (
        <ModalOportunidad
          clienteId={op.cliente_id}
          clienteNombre={nombreCliente({ id: op.cliente_id, nombre: op.cliente.nombre, apellido: op.cliente.apellido, razon_social: op.cliente.razon_social, tipo_persona: op.cliente.tipo_persona, telefono: op.cliente.telefono })}
          operacionId={op.id}
          motivoInicial={op.motivo_rechazo ?? ''}
          origen="presupuesto"
          onClose={() => setMostrarOportunidad(false)}
          onSuccess={(nueva) => { setOportunidadVinculada(nueva); setMostrarOportunidad(false); }}
        />
      )}
    </div>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

export function Presupuestos() {
  const [data, setData]         = useState<VentasPanel | null>(null);
  const [loading, setLoading]   = useState(true);
  // ?tab=recuperar[&segmento=x] abre directo "Para recuperar" (campañas, Balance anual).
  const [tab, setTab]           = useState<Tab>(() => new URLSearchParams(window.location.search).get('tab') === 'recuperar' ? 'recuperar' : 'todos');
  const [segmentoInicial] = useState(() => (new URLSearchParams(window.location.search).get('segmento') ?? undefined) as SegmentoElegido | undefined);
  const [resumenRec, setResumenRec] = useState<ResumenRec | null>(null);
  const [orden, setOrden]       = useState<Orden>('reciente');
  const [busqueda, setBusqueda] = useState('');
  const [page, setPage]         = useState(1);
  // ?id= abre el detalle directo (links desde Facturación).
  const [detailId, setDetailId] = useState<string | null>(() => new URLSearchParams(window.location.search).get('id'));
  const [detailPanel, setDetailPanel] = useState<PresupuestoPanel | null>(null);
  const [enviandoWaIds, setEnviandoWaIds] = useState<Set<string>>(new Set());
  const [showCancelados, setShowCancelados] = useState(false);
  const [extendiendoIds, setExtendiendoIds] = useState<Set<string>>(new Set());

  async function extenderValidez(id: string, numero: string, dias: number) {
    setExtendiendoIds(s => new Set(s).add(id));
    try {
      await api.patch(`/operaciones/${id}/extender-validez`, { dias });
      toast.success(`Presupuesto ${numero}: validez extendida +${dias} días`);
      await load();
    } catch (e) {
      toastApiError(e, { fallback: 'No se pudo extender la validez' });
    } finally {
      setExtendiendoIds(s => { const n = new Set(s); n.delete(id); return n; });
    }
  }

  async function enviarMensajeWa(clienteId: string, mensaje: string) {
    setEnviandoWaIds(s => new Set(s).add(clienteId));
    try {
      await api.post(`/clientes/${clienteId}/enviar-mensaje-whatsapp`, { mensaje });
      toast.success('Mensaje enviado por WhatsApp');
    } catch (e) {
      toastApiError(e, { fallback: 'Error al enviar WhatsApp' });
    } finally {
      setEnviandoWaIds(s => { const n = new Set(s); n.delete(clienteId); return n; });
    }
  }

  function abrirDetalle(p: PresupuestoPanel) { setDetailId(p.id); setDetailPanel(p); }
  const [ordenOpen, setOrdenOpen] = useState(false);
  const ordenRef = useRef<HTMLDivElement>(null);
  const [filtroOpen, setFiltroOpen] = useState(false);
  const filtroRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const d = await api.get<VentasPanel>('/operaciones/ventas-panel');
      setData(d);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    api.get<{ resumen: ResumenRec }>('/operaciones/para-recuperar?resumen=1', { silent: true }).then(r => setResumenRec(r.resumen)).catch(() => {});
  }, []);

  // Recargar al volver al tab (cliente aprobó mientras estaba en otra pestaña)
  useEffect(() => {
    function handleVisibility() { if (document.visibilityState === 'visible') load(); }
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, [load]);

  // Recargar cuando NotificationBell detecta aprobación online nueva
  useEffect(() => {
    function handleAprobado(e: Event) {
      const detail = (e as CustomEvent).detail;
      const nuevas: Array<{ numero?: string }> = detail?.nuevas ?? [];
      load();
      if (nuevas.length > 0) {
        const nums = nuevas.map((n: { numero?: string }) => n.numero).filter(Boolean).join(', ');
        toast.success(`Aprobación online recibida${nums ? ` — Presupuesto ${nums}` : ''}`, {
          description: 'La lista se actualizó automáticamente',
          duration: 6000,
        });
      }
    }
    window.addEventListener('presupuesto:aprobado-online', handleAprobado);
    return () => window.removeEventListener('presupuesto:aprobado-online', handleAprobado);
  }, [load]);

  useEffect(() => {
    function handler(e: MouseEvent) {
      if (ordenRef.current && !ordenRef.current.contains(e.target as Node)) setOrdenOpen(false);
      if (filtroRef.current && !filtroRef.current.contains(e.target as Node)) setFiltroOpen(false);
    }
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  const presupuestos = useMemo(() => (data?.presupuestos ?? []).filter(p => p.estado !== 'cancelado'), [data]);
  const cancelados    = useMemo(() => (data?.presupuestos ?? []).filter(p => p.estado === 'cancelado'), [data]);

  const conteos = useMemo(() => {
    const seguimiento = presupuestos.filter(p => p.respuesta_cliente && !['aprobado','rechazado'].includes(p.estado)).length;
    const sinResp  = presupuestos.filter(p => p.estado === 'enviado' && p.dias_sin_respuesta > 3).length;
    const porVence = presupuestos.filter(p => ['presupuesto','enviado'].includes(p.estado) && p.dias_hasta_vencimiento !== null && (p.dias_hasta_vencimiento ?? -1) >= 0 && (p.dias_hasta_vencimiento ?? -1) <= 7).length;
    const vencidos = presupuestos.filter(p => ['presupuesto','enviado'].includes(p.estado) && (p.dias_vencido ?? 0) > 0).length;
    const aprobados = presupuestos.filter(p => p.estado === 'aprobado').length;
    const perdidos  = presupuestos.filter(p => p.estado === 'rechazado').length;
    return { todos: presupuestos.length, seguimiento, sinResp, porVence, vencidos, aprobados, perdidos };
  }, [presupuestos]);

  const filtrado = useMemo(() => {
    let result = presupuestos;
    if (tab === 'seguimiento') result = result.filter(p => p.respuesta_cliente && !['aprobado','rechazado'].includes(p.estado));
    else if (tab === 'sin_respuesta') result = result.filter(p => p.estado === 'enviado' && p.dias_sin_respuesta > 3);
    else if (tab === 'por_vencer') result = result.filter(p => ['presupuesto','enviado'].includes(p.estado) && p.dias_hasta_vencimiento !== null && (p.dias_hasta_vencimiento ?? -1) >= 0 && (p.dias_hasta_vencimiento ?? -1) <= 7);
    else if (tab === 'vencidos') result = result.filter(p => ['presupuesto','enviado'].includes(p.estado) && (p.dias_vencido ?? 0) > 0);
    else if (tab === 'aprobados') result = result.filter(p => p.estado === 'aprobado');
    else if (tab === 'perdidos') result = result.filter(p => p.estado === 'rechazado');

    if (busqueda.trim()) {
      const q = busqueda.toLowerCase();
      result = result.filter(p =>
        p.numero.toLowerCase().includes(q) ||
        nombreCliente(p.cliente).toLowerCase().includes(q)
      );
    }

    const PRIO_ORD: Record<string, number> = { alta: 0, media: 1, baja: 2 };
    if (orden === 'prioridad') result = [...result].sort((a, b) => PRIO_ORD[a.prioridad] - PRIO_ORD[b.prioridad]);
    else if (orden === 'monto') result = [...result].sort((a, b) => b.precio_total - a.precio_total);
    else if (orden === 'vencimiento') result = [...result].sort((a, b) => {
      const da = a.dias_hasta_vencimiento ?? 9999;
      const db = b.dias_hasta_vencimiento ?? 9999;
      return da - db;
    });
    else result = [...result].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());

    return result;
  }, [presupuestos, tab, busqueda, orden]);

  const totalPages = Math.max(1, Math.ceil(filtrado.length / PER_PAGE));
  const paginated  = filtrado.slice((page - 1) * PER_PAGE, page * PER_PAGE);

  useEffect(() => { setPage(1); }, [tab, busqueda, orden]);

  function onEstadoChange(id: string, estado: EstadoOperacion) {
    if (!data) return;
    setData({ ...data, presupuestos: data.presupuestos.map(p => p.id === id ? { ...p, estado } : p) });
  }

  const s = data?.stats;
  const seg = data?.seguimiento_sugerido ?? [];
  const prob = data?.prob_cierre ?? { alta: 0, media: 0, baja: 0 };
  const probTotal = prob.alta + prob.media + prob.baja;

  const TABS: { value: Tab; label: string; count: number; dot?: string }[] = [
    { value: 'todos',         label: 'Todos',         count: conteos.todos },
    { value: 'seguimiento',   label: 'Seguimiento',    count: conteos.seguimiento, dot: 'bg-sky-400' },
    { value: 'sin_respuesta', label: 'Sin respuesta',  count: conteos.sinResp,  dot: 'bg-amber-400' },
    { value: 'por_vencer',    label: 'Por vencer',     count: conteos.porVence, dot: 'bg-amber-500' },
    { value: 'vencidos',      label: 'Vencidos',       count: conteos.vencidos, dot: 'bg-red-500' },
    { value: 'aprobados',     label: 'Aprobados',      count: conteos.aprobados, dot: 'bg-emerald-500' },
    { value: 'perdidos',      label: 'Perdidos',       count: conteos.perdidos },
    { value: 'recuperar',     label: 'Para recuperar', count: resumenRec?.total.cantidad ?? 0, dot: 'bg-violet-500' },
  ];
  const tabActual = TABS.find(t => t.value === tab) ?? TABS[0];

  const exportarLista = () => {
    if (filtrado.length === 0) return;
    const filas: FilaPresupuestoCsv[] = filtrado.map(p => ({
      numero: p.numero,
      fechaCreacion: formatDate(p.created_at),
      cliente: nombreCliente(p.cliente),
      telefono: p.cliente.telefono,
      estado: p.aprobado_online_at ? 'Aprobado online' : estadoDoc(p.estado).label,
      total: p.precio_total,
      cobrado: Number(p.cobrado_total ?? 0),
      descuentos: Number(p.descuentos_total ?? 0),
      saldo: Number(p.saldo ?? p.precio_total),
      validezIso: p.fecha_validez,
      respuesta: p.respuesta_cliente ? (RESPUESTA_CLIENTE[p.respuesta_cliente]?.label ?? humanizar(p.respuesta_cliente)) : '',
      // Solo el canal: la antigüedad sale de otro dato (ultima_interaccion, que también cambia al crear un presupuesto).
      ultimoContacto: canalCfg(p.ultimo_contacto_canal)?.label ?? '',
      visto: p.link_visto_at ? formatDate(p.link_visto_at) : (p.link_enviado ? 'No' : ''),
    }));
    descargarCsv(`presupuestos-${tab}-${fechaDiaAR(new Date())}.csv`, csvPresupuestos(filas));
    toast.success(`${filas.length} presupuesto${filas.length === 1 ? '' : 's'} exportado${filas.length === 1 ? '' : 's'}`);
  };

  const ORDENES: { value: Orden; label: string }[] = [
    { value: 'prioridad',   label: 'Prioridad' },
    { value: 'monto',       label: 'Monto mayor' },
    { value: 'vencimiento', label: 'Vencimiento próximo' },
    { value: 'reciente',    label: 'Más reciente' },
  ];

  return (
    <div className="p-3 sm:p-4 lg:p-5 max-w-[1440px] mx-auto" data-section="presupuestos">
      <SectionHero
        section="presupuestos"
        icon={FileText}
        title="Presupuestos"
        sub="Gestión de cotizaciones"
        actions={<>
          <HelpButton topic="presupuestos" />
          <Link to="/presupuestos/visitas-tecnicas"
            className="flex items-center gap-2 bg-white border border-gray-200 hover:border-gray-400 hover:bg-gray-50 text-gray-700 px-4 py-2.5 rounded-xl text-sm font-semibold shadow-sm transition-all">
            <Ruler size={16} /> Visita de Relevamiento de Datos
          </Link>
          <Link to="/presupuestos/nuevo"
            className="flex items-center gap-2 bg-violet-600 hover:bg-violet-700 text-white px-4 py-2.5 rounded-xl text-sm font-semibold shadow-md transition-all">
            <Plus size={16} /> Nuevo presupuesto
          </Link>
        </>}
      />

      {s && (
        <div className="mb-5">
          <CompactStatsBar items={[
            { value: s.total_activos,             label: 'presupuestos activos',    color: '#a78bfa' },
            { value: formatCurrency(s.importe_total), label: 'importe total',       color: '#ffffff' },
            { value: s.sin_respuesta_count,        label: 'sin respuesta',           color: '#fbbf24' },
            { value: s.vencidos_count,             label: 'vencidos',                color: '#f87171' },
            { value: `${s.tasa_cierre_pct}%`,      label: 'tasa de cierre',          color: '#34d399' },
          ]} />
        </div>
      )}

      {/* Main area */}
      <div className="flex flex-col xl:flex-row gap-4 xl:items-start">
        {/* Left: table */}
        <div className="flex-1 min-w-0">
          {/* Filtro + ordenar — dos combos en una sola línea siempre (grid 50/50 en
              mobile, flex en desktop). Antes los 7 filtros eran botones en fila que
              envolvían hasta en 3 líneas a 375px; con esto la lista de abajo gana ese
              espacio de vuelta. */}
          <div className="grid grid-cols-2 sm:flex sm:items-center gap-2 mb-3">
            <div className="relative min-w-0" ref={filtroRef}>
              <button onClick={() => setFiltroOpen(o => !o)}
                className="w-full sm:w-auto flex items-center gap-1.5 px-3 py-1.5 bg-white border border-gray-200 rounded-lg text-xs text-gray-600 hover:border-gray-400 transition-all">
                {tabActual.dot && <span className={cn('w-1.5 h-1.5 rounded-full shrink-0', tabActual.dot)} />}
                <span className="font-semibold text-gray-800 truncate">{tabActual.label}</span>
                <span className="text-[10px] px-1.5 py-0.5 rounded-full font-bold bg-violet-100 text-violet-700 shrink-0">
                  {tabActual.count}
                </span>
                <ChevronLeft size={12} className={cn('transition-transform ml-auto shrink-0', filtroOpen ? 'rotate-90' : '-rotate-90')} />
              </button>
              {filtroOpen && (
                <div className="absolute left-0 top-full mt-1 w-56 bg-white border border-gray-200 rounded-xl shadow-lg z-20 py-1">
                  {TABS.map(t => (
                    <button key={t.value} onMouseDown={() => { setTab(t.value); setFiltroOpen(false); }}
                      className={cn(
                        'w-full flex items-center gap-1.5 text-left px-3 py-2 text-xs hover:bg-gray-50 transition-colors',
                        tab === t.value ? 'text-violet-600 font-semibold' : 'text-gray-700'
                      )}>
                      {t.dot && <span className={cn('w-1.5 h-1.5 rounded-full shrink-0', t.dot)} />}
                      <span className="truncate">{t.label}</span>
                      <span className={cn(
                        'ml-auto text-[10px] px-1.5 py-0.5 rounded-full font-bold shrink-0',
                        tab === t.value ? 'bg-violet-100 text-violet-700' : 'bg-gray-100 text-gray-600'
                      )}>{t.count}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className={cn('relative min-w-0 sm:ml-auto', tab === 'recuperar' && 'hidden')} ref={ordenRef}>
              <button onClick={() => setOrdenOpen(o => !o)}
                className="w-full sm:w-auto flex items-center gap-1.5 px-3 py-1.5 bg-white border border-gray-200 rounded-lg text-xs text-gray-600 hover:border-gray-400 transition-all">
                <span className="hidden sm:inline">Ordenar por</span>
                <span className="font-semibold text-gray-800 truncate">{ORDENES.find(o => o.value === orden)?.label}</span>
                <ChevronLeft size={12} className={cn('transition-transform ml-auto sm:ml-0 shrink-0', ordenOpen ? 'rotate-90' : '-rotate-90')} />
              </button>
              {ordenOpen && (
                <div className="absolute right-0 top-full mt-1 w-44 bg-white border border-gray-200 rounded-xl shadow-lg z-20 py-1">
                  {ORDENES.map(o => (
                    <button key={o.value} onMouseDown={() => { setOrden(o.value); setOrdenOpen(false); }}
                      className={cn(
                        'w-full text-left px-3 py-2 text-xs hover:bg-gray-50 transition-colors',
                        orden === o.value ? 'text-violet-600 font-semibold' : 'text-gray-700'
                      )}>
                      {o.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {tab === 'recuperar' ? (
            <ParaRecuperar segmentoInicial={segmentoInicial} onAbrir={id => { setDetailId(id); setDetailPanel(null); }} />
          ) : (<>
          {/* Search + actions */}
          <div className="flex items-center gap-2 mb-3">
            <div className="relative flex-1">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-600" />
              <input type="text" placeholder="Buscar por número, cliente o producto..."
                value={busqueda} onChange={e => setBusqueda(e.target.value)}
                className="w-full pl-9 pr-4 py-2 border border-gray-200 rounded-lg text-base sm:text-xs focus:outline-none focus:ring-2 focus:ring-violet-500 bg-white" />
            </div>
            <button onClick={exportarLista} disabled={filtrado.length === 0}
              aria-label="Exportar a Excel"
              title={filtrado.length === 0 ? 'No hay presupuestos para exportar' : 'Exportar a Excel la lista que estás viendo'}
              className="flex items-center justify-center gap-1.5 h-10 sm:h-9 px-3 bg-white border border-gray-200 rounded-lg text-xs text-gray-600 hover:border-gray-400 transition-all shrink-0 disabled:opacity-50 disabled:cursor-not-allowed">
              <Download size={14} /> <span className="hidden sm:inline">Exportar</span>
            </button>
          </div>

          {/* Table */}
          <div className="bg-white rounded-xl border border-gray-400 shadow-lg">
            {loading ? (
              <div className="p-3 space-y-1.5">
                {[...Array(6)].map((_, i) => (
                  <div key={i} className="rounded-xl border border-gray-200 px-3 py-3 animate-pulse grid grid-cols-1 sm:grid-cols-[70px_1fr_110px_80px_85px_80px] gap-3">
                    <div className="h-4 bg-gray-100 rounded" />
                    <div className="h-4 bg-gray-100 rounded" />
                    <div className="h-4 bg-gray-100 rounded" />
                    <div className="h-4 bg-gray-100 rounded" />
                    <div className="h-4 bg-gray-100 rounded" />
                    <div className="h-4 bg-gray-100 rounded" />
                  </div>
                ))}
              </div>
            ) : paginated.length === 0 ? (
              <div className="py-16 text-center">
                <FileText size={32} className="text-gray-200 mx-auto mb-3" />
                <p className="text-sm text-gray-600 mb-1">No hay presupuestos</p>
                <Link to="/presupuestos/nuevo" className="text-sm text-violet-600 hover:underline">Crear el primero</Link>
              </div>
            ) : (
              <div className="p-3 space-y-1.5">
                {/* Cabecera columnas — solo desktop; en mobile cada fila es autodescriptiva */}
                <div className={cn('hidden sm:grid gap-3 px-3 pb-1 text-[10px] font-semibold text-gray-600 uppercase tracking-wider', GRID)}>
                  <span>N°</span>
                  <span>Cliente</span>
                  <span>Estado y señales</span>
                  <span>Validez</span>
                  <span className="text-right">Importe</span>
                  <span></span>
                </div>

                {paginated.map(p => {
                  const vc     = fmtVencimiento(p);
                  const canal  = canalCfg(p.ultimo_contacto_canal);
                  const prio   = PRIO_CFG[p.prioridad];
                  const isAprobadoOnline = !!p.aprobado_online_at;
                  // Antes el fondo verde solo salía si la aprobación había sido online;
                  // una aprobada a mano quedaba blanca como cualquier otra.
                  const isAprobado = p.estado === 'aprobado';
                  const isRechazado = p.estado === 'rechazado';

                  // ── N1: el estado del documento. Uno solo, siempre. ────────────────
                  // Que la aprobación haya sido online es un matiz del estado, no otro
                  // estado: antes reemplazaba al badge y "Aprobado" desaparecía de la fila.
                  const doc = estadoDoc(p.estado);
                  const docLabel = isAprobadoOnline ? 'Aprobado online' : doc.label;

                  // ── N2: las señales, en orden fijo de lectura ──────────────────────
                  // 1) falta enviarlo  2) qué contestó el cliente  3) falta relevar
                  // 4) pedido al proveedor  5) la plata  6) vencimiento urgente
                  // 7) no abrió el link  8) prioridad (última: es un cálculo, no un hecho)
                  const senales: SenalCfg[] = [];

                  if (p.pendiente_envio) senales.push({
                    key: 'envio', label: '✉ Falta enviar',
                    cls: 'bg-orange-50 text-orange-700 border-orange-200',
                    title: 'Todavía no se le mandó la proforma al cliente',
                  });

                  const resp = p.respuesta_cliente ? RESPUESTA_CLIENTE[p.respuesta_cliente] : null;
                  if (resp) senales.push({ key: 'resp', label: resp.label, cls: resp.cls });

                  if (p.tiene_items_a_relevar) senales.push({
                    key: 'relev', label: '📐 Esperando relevamiento',
                    cls: 'bg-amber-50 text-amber-700 border-amber-200',
                    title: p.visita_pendiente_numero
                      ? `Falta relevar la Visita de Relevamiento de Datos ${p.visita_pendiente_numero}`
                      : 'Hay ítems pendientes de relevar',
                  });

                  if (p.tiene_pedido && p.pedido_estado !== 'cancelado') {
                    const parcial  = (p.items_en_pedido ?? 0) > 0 && (p.items_en_pedido ?? 0) < (p.items_total ?? 1);
                    const completo = (p.items_total ?? 0) > 0 && (p.items_en_pedido ?? 0) >= (p.items_total ?? 1);
                    senales.push({
                      key: 'pedido', Icon: ShoppingCart,
                      title: `Pedido al proveedor: ${p.pedido_estado}`,
                      label: p.pedido_estado === 'recibido' ? 'Pedido recibido'
                        : completo ? 'Env. total proveedor'
                        : parcial  ? 'Env. parcial proveedor'
                        : 'Pedido generado',
                      cls: p.pedido_estado === 'recibido' ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                        : completo ? 'bg-blue-50 text-blue-700 border-blue-200'
                        : parcial  ? 'bg-amber-50 text-amber-700 border-amber-200'
                        : 'bg-lime-50 text-lime-700 border-lime-200',
                    });
                  }

                  const cobro = p.estado === 'aprobado' && p.estado_cobro ? COBRO_CFG[p.estado_cobro] : null;
                  if (cobro) senales.push({
                    key: 'cobro', cls: cobro.cls, title: cobro.title,
                    label: p.estado_cobro === 'seña' ? `${cobro.label} ${formatCurrency(p.cobrado_total)}` : cobro.label,
                  });

                  if (vc?.nivel === 2) senales.push({ key: 'venc', label: vc.label, cls: vc.cls });

                  // El link enviado y sin abrir es lo más accionable de la fila; antes era
                  // gris y se perdía entre el resto.
                  const sinAbrir = p.link_enviado && !p.link_visto_at && ['presupuesto', 'enviado'].includes(p.estado);
                  if (sinAbrir) senales.push({
                    key: 'sinabrir', label: 'Sin abrir', Icon: EyeOff,
                    cls: 'bg-amber-50 text-amber-700 border-amber-200',
                    title: 'El link fue enviado pero el cliente todavía no lo abrió',
                  });

                  if (['presupuesto', 'enviado'].includes(p.estado)) senales.push({
                    key: 'prio', label: prio.label, cls: prio.badge,
                    Icon: p.prioridad === 'alta' ? Flame : p.prioridad === 'media' ? AlertTriangle : CheckCircle,
                  });

                  return (
                    <div key={p.id}
                      className={cn(
                        'rounded-xl border border-gray-200 border-l-4 shadow-sm cursor-pointer transition-all hover:shadow-md hover:border-gray-400 group',
                        borderColor(p),
                        // Aprobado/rechazado: franja lateral más gruesa y fondo con
                        // cuerpo real. Los tonos 50 al 50-60% de opacidad que había
                        // antes eran casi blancos en una pantalla de 1366x768.
                        (isAprobado || isRechazado) && 'border-l-[7px]',
                        isAprobado  && 'bg-emerald-100 border-emerald-300 hover:border-emerald-500',
                        isRechazado && !isAprobado && 'bg-red-100 border-red-300 hover:border-red-500',
                      )}
                      onClick={() => abrirDetalle(p)}>

                      {/* En mobile la grilla apila a una columna y se reordena con `order-*`:
                          primero quién es, después en qué estado está, después cuánto. */}
                      <div className={cn('grid grid-cols-1 gap-3 px-3 py-2.5 items-start', GRID)}>

                        {/* N° + rastro (N3) */}
                        <div className="order-4 sm:order-none">
                          <div className="flex items-center gap-1">
                            <span className="text-[11px] font-mono text-gray-600 group-hover:text-violet-500 transition-colors">{p.numero}</span>
                          </div>
                          <p data-nivel="3" className="text-[10px] text-gray-500 mt-0.5">{formatDate(p.created_at)}</p>
                          {p.tipo && p.tipo !== 'estandar' && (
                            <p data-nivel="3" className="text-[9px] text-gray-500 mt-0.5">{p.tipo === 'a_medida_proveedor' ? 'A medida' : 'Fab. propia'}</p>
                          )}
                          {(p.version_count ?? 0) > 0 && (
                            <span data-nivel="3" title={`Editado ${p.version_count} ${p.version_count === 1 ? 'vez' : 'veces'} desde que se creó — ver historial de versiones en el detalle`}
                              className={cn(N3_CLS, 'mt-0.5 cursor-default')}>
                              <Pen size={9} /> Editado{(p.version_count ?? 0) > 1 ? ` ×${p.version_count}` : ''}
                            </span>
                          )}
                        </div>

                        {/* Cliente: identidad arriba, rastro (N3) abajo */}
                        <div className="min-w-0 order-1 sm:order-none">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <div className={cn('w-6 h-6 rounded-full flex items-center justify-center text-[9px] font-bold shrink-0', avatarColor(p.cliente))}>
                              {initials(p.cliente)}
                            </div>
                            <span className="text-sm font-bold text-gray-900 truncate group-hover:text-violet-700 transition-colors">
                              {nombreCliente(p.cliente)}
                            </span>
                          </div>
                          <div className="flex items-center gap-x-1.5 gap-y-0.5 mt-1 ml-[30px] flex-wrap">
                            {p.cliente.telefono && <span data-nivel="3" className="text-[10px] text-gray-500">{p.cliente.telefono}</span>}
                            {/* Canal y "hace N días" salen del mismo dato (la última interacción),
                                así que se leen juntos en vez de en dos columnas distintas. */}
                            {canal ? (
                              <span data-nivel="3" className={N3_CLS}>
                                <canal.Icon size={10} className={canal.cls} />
                                {canal.label}
                                {p.dias_sin_respuesta !== undefined && ` · ${fmtDias(p.dias_sin_respuesta).toLowerCase()}`}
                              </span>
                            ) : p.dias_sin_respuesta !== undefined && (
                              <span data-nivel="3" className={N3_CLS}>
                                <Clock size={10} /> {fmtDias(p.dias_sin_respuesta)}
                              </span>
                            )}
                            {/* Que lo haya visto es rastro; lo accionable es su negativo
                                ("Sin abrir"), que sube a señal N2. */}
                            {p.link_visto_at && ['presupuesto', 'enviado'].includes(p.estado) && (
                              <span data-nivel="3" title={`El cliente abrió el link ${p.link_vistas && p.link_vistas > 1 ? `${p.link_vistas} veces` : ''} — última vez ${haceCuanto(p.link_visto_at)}`}
                                className={cn(N3_CLS, 'cursor-default')}>
                                <Eye size={10} /> Visto {haceCuanto(p.link_visto_at)}
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Estado (N1) + señales (N2) */}
                        <div className="flex flex-col items-start gap-1 order-2 sm:order-none">
                          <span data-nivel="1" className={cn(N1_CLS, doc.solid)}>
                            {isAprobadoOnline && <Check size={10} />}{docLabel}
                          </span>
                          {senales.length > 0 && (
                            <div className="flex flex-wrap gap-1">
                              {senales.map(s => <Senal key={s.key} label={s.label} cls={s.cls} Icon={s.Icon} title={s.title} />)}
                            </div>
                          )}
                        </div>

                        {/* Validez: fecha lejana, motivo de rechazo y el control de +días.
                            Lo urgente ya subió como señal N2 junto al estado. */}
                        <div className="order-5 sm:order-none">
                          {isRechazado && p.motivo_rechazo ? (
                            <span data-nivel="3" className="text-[10px] text-red-400 truncate block" title={p.motivo_rechazo}>{p.motivo_rechazo}</span>
                          ) : vc?.nivel === 3 ? (
                            <span data-nivel="3" className={cn('text-[11px]', vc.cls)}>{vc.label}</span>
                          ) : null}
                          {['presupuesto','enviado'].includes(p.estado) && (
                            <div className="flex gap-0.5 mt-1" onClick={e => e.stopPropagation()}>
                              {[7, 15].map(dias => (
                                <button key={dias}
                                  onClick={() => extenderValidez(p.id, p.numero, dias)}
                                  disabled={extendiendoIds.has(p.id)}
                                  title={`Extender validez ${dias} días`}
                                  className="flex-1 h-11 sm:h-auto text-[9px] font-bold px-1 py-0.5 rounded bg-sky-50 hover:bg-sky-100 disabled:opacity-50 text-sky-700 border border-sky-200">
                                  +{dias}d
                                </button>
                              ))}
                            </div>
                          )}
                        </div>

                        {/* Importe */}
                        <div className="text-left sm:text-right order-3 sm:order-none">
                          <p className="text-sm font-black text-gray-800 tabular-nums">{formatCurrency(p.precio_total)}</p>
                        </div>

                        {/* Acciones */}
                        <div className="flex items-center gap-1 justify-end order-6 sm:order-none" onClick={e => e.stopPropagation()}>
                          {p.cliente.telefono && (
                            <>
                              <button
                                onClick={() => enviarMensajeWa(p.cliente.id, `Hola ${p.cliente.nombre ?? ''}, te contactamos por el presupuesto ${p.numero}.`)}
                                disabled={enviandoWaIds.has(p.cliente.id)}
                                className="w-11 h-11 sm:w-7 sm:h-7 rounded-lg bg-green-50 hover:bg-green-100 disabled:opacity-60 flex items-center justify-center transition-colors" title="Enviar WhatsApp">
                                {enviandoWaIds.has(p.cliente.id)
                                  ? <span className="w-3 h-3 border-2 border-green-600 border-t-transparent rounded-full animate-spin inline-block" />
                                  : <MessageSquare size={13} className="text-green-600" />}
                              </button>
                              <a href={`tel:${p.cliente.telefono}`}
                                className="w-11 h-11 sm:w-7 sm:h-7 rounded-lg bg-blue-50 hover:bg-blue-100 flex items-center justify-center transition-colors"
                                title="Llamar">
                                <Phone size={13} className="text-blue-600" />
                              </a>
                            </>
                          )}
                          {p.cliente.email && (
                            <a href={`mailto:${p.cliente.email}`}
                              className="w-11 h-11 sm:w-7 sm:h-7 rounded-lg bg-violet-50 hover:bg-violet-100 flex items-center justify-center transition-colors"
                              title="Email">
                              <Mail size={13} className="text-violet-600" />
                            </a>
                          )}
                          <button onClick={() => abrirDetalle(p)}
                            className="w-11 h-11 sm:w-7 sm:h-7 rounded-lg bg-gray-50 hover:bg-gray-100 flex items-center justify-center transition-colors">
                            <MoreVertical size={13} className="text-gray-600" />
                          </button>
                        </div>

                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Pagination */}
            {!loading && filtrado.length > 0 && (
              <div className="flex items-center justify-between px-4 py-3 border-t border-gray-200 bg-gray-50">
                <span className="text-xs text-gray-600">
                  Mostrando {(page - 1) * PER_PAGE + 1} a {Math.min(page * PER_PAGE, filtrado.length)} de {filtrado.length} presupuestos
                </span>
                <div className="flex items-center gap-1">
                  <button onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page === 1}
                    className="p-1.5 rounded-lg hover:bg-gray-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors">
                    <ChevronLeft size={14} className="text-gray-600" />
                  </button>
                  {[...Array(Math.min(totalPages, 5))].map((_, i) => {
                    const n = i + 1;
                    return (
                      <button key={n} onClick={() => setPage(n)}
                        className={cn(
                          'w-7 h-7 rounded-lg text-xs font-medium transition-colors',
                          page === n ? 'bg-violet-600 text-white' : 'hover:bg-gray-100 text-gray-600'
                        )}>{n}</button>
                    );
                  })}
                  {totalPages > 5 && <span className="text-xs text-gray-600 px-1">...</span>}
                  <button onClick={() => setPage(p => Math.min(totalPages, p + 1))} disabled={page === totalPages}
                    className="p-1.5 rounded-lg hover:bg-gray-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors">
                    <ChevronRight size={14} className="text-gray-600" />
                  </button>
                </div>
              </div>
            )}
          </div>
        </>)}
        </div>

        {/* Right sidebar */}
        <div className="w-full xl:w-64 xl:shrink-0 space-y-4">
          {/* En riesgo total */}
          <div className="bg-white rounded-xl border border-gray-400 shadow-lg p-4">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-1.5 text-amber-600">
                <AlertTriangle size={14} />
                <span className="text-xs font-semibold">En riesgo total</span>
              </div>
            </div>
            <p className="text-2xl font-bold text-gray-900">{formatCurrency(s?.en_riesgo_total ?? 0)}</p>
            <p className="text-xs text-gray-600 mt-0.5 mb-3">En presupuestos sin cerrar</p>
            <button onClick={() => setTab('sin_respuesta')}
              className="w-full flex items-center justify-center gap-1.5 py-2 border border-amber-200 rounded-lg text-xs font-semibold text-amber-600 hover:bg-amber-50 transition-colors">
              Ver presupuestos en riesgo →
            </button>
          </div>

          {/* Seguimiento sugerido */}
          <div className="bg-white rounded-xl border border-gray-400 shadow-lg p-4">
            <div className="flex items-center justify-between mb-3">
              <span className="text-xs font-semibold text-gray-700">Seguimiento sugerido hoy</span>
            </div>
            {seg.length === 0 ? (
              <p className="text-xs text-gray-600 text-center py-4">Sin pendientes urgentes</p>
            ) : (
              <div className="space-y-3">
                {seg.map(p => (
                  <button key={p.id} onClick={() => abrirDetalle(p)}
                    className="w-full flex items-center gap-2.5 hover:bg-gray-50 rounded-lg p-1.5 transition-colors text-left">
                    <div className={cn('w-8 h-8 rounded-full flex items-center justify-center text-[10px] font-bold shrink-0', avatarColor(p.cliente))}>
                      {initials(p.cliente)}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold text-gray-800 truncate">{nombreCliente(p.cliente)}</p>
                      <p className="text-[10px] text-gray-600 truncate">{p.numero} · {formatCurrency(p.precio_total)}</p>
                      <p className="text-[10px] text-amber-500 font-medium">{fmtDias(p.dias_sin_respuesta)} sin respuesta</p>
                    </div>
                  </button>
                ))}
              </div>
            )}
            {seg.length > 0 && (
              <button onClick={() => setTab('sin_respuesta')}
                className="mt-3 w-full text-center text-xs text-violet-600 hover:underline font-medium">
                Ver todos ({conteos.sinResp}) →
              </button>
            )}
          </div>

          {/* Probabilidad de cierre */}
          <div className="bg-white rounded-xl border border-gray-400 shadow-lg p-4">
            <p className="text-xs font-semibold text-gray-700 mb-3">Probabilidad de cierre</p>
            <div className="flex items-center gap-3">
              <DonutChart segments={[
                { value: prob.alta,  color: '#10b981' },
                { value: prob.media, color: '#f59e0b' },
                { value: prob.baja,  color: '#ef4444' },
              ]} />
              <div className="space-y-1.5 flex-1">
                {[
                  { label: 'Alta',  val: prob.alta,  color: 'bg-emerald-500' },
                  { label: 'Media', val: prob.media, color: 'bg-amber-400' },
                  { label: 'Baja',  val: prob.baja,  color: 'bg-red-400' },
                ].map(row => (
                  <div key={row.label} className="flex items-center gap-2">
                    <span className={cn('w-2 h-2 rounded-full shrink-0', row.color)} />
                    <span className="text-xs text-gray-600 flex-1">{row.label}</span>
                    <span className="text-xs font-semibold text-gray-800">{row.val}</span>
                    <span className="text-[10px] text-gray-600">
                      ({probTotal > 0 ? Math.round(row.val / probTotal * 100) : 0}%)
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Acciones rápidas */}
          <div className="bg-white rounded-xl border border-gray-400 shadow-lg p-4">
            <p className="text-xs font-semibold text-gray-700 mb-3">Acciones rápidas</p>
            <div className="space-y-2">
              <button className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg hover:bg-gray-50 transition-colors text-left">
                <div className="w-7 h-7 rounded-lg bg-green-100 flex items-center justify-center shrink-0">
                  <MessageSquare size={13} className="text-green-600" />
                </div>
                <span className="text-xs text-gray-700 font-medium">WhatsApp masivo</span>
              </button>
              <button className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg hover:bg-gray-50 transition-colors text-left">
                <div className="w-7 h-7 rounded-lg bg-violet-100 flex items-center justify-center shrink-0">
                  <Mail size={13} className="text-violet-600" />
                </div>
                <span className="text-xs text-gray-700 font-medium">Enviar recordatorios</span>
              </button>
              <button className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg hover:bg-gray-50 transition-colors text-left">
                <div className="w-7 h-7 rounded-lg bg-blue-100 flex items-center justify-center shrink-0">
                  <FileText size={13} className="text-blue-600" />
                </div>
                <span className="text-xs text-gray-700 font-medium">Reporte de seguimiento</span>
              </button>
              <button
                type="button"
                onClick={() => setShowCancelados(v => !v)}
                className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg hover:bg-gray-50 transition-colors text-left"
              >
                <div className="w-7 h-7 rounded-lg bg-red-100 flex items-center justify-center shrink-0">
                  <XCircle size={13} className="text-red-600" />
                </div>
                <span className="text-xs text-gray-700 font-medium flex-1">Presupuestos anulados</span>
                {cancelados.length > 0 && (
                  <span className="text-[10px] font-extrabold bg-red-400 text-white rounded-full min-w-[18px] h-[18px] flex items-center justify-center px-1">
                    {cancelados.length}
                  </span>
                )}
                <ChevronRight size={12} className={cn('text-gray-600 transition-transform', showCancelados && 'rotate-90')} />
              </button>
            </div>
          </div>

          {/* Panel presupuestos cancelados */}
          {showCancelados && (
            <div className="bg-white rounded-xl border border-red-200 shadow-lg p-4">
              <p className="text-xs font-bold text-red-600 uppercase tracking-wider mb-2">
                Anulados
              </p>
              {cancelados.length === 0 ? (
                <p className="text-xs text-gray-600 text-center py-4">Sin presupuestos anulados</p>
              ) : (
                <div className="space-y-1.5">
                  {cancelados.map(p => (
                    <div
                      key={p.id}
                      onClick={() => abrirDetalle(p)}
                      className="rounded-lg border border-red-100 bg-red-50 px-2.5 py-2 cursor-pointer hover:shadow-sm transition-all"
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[10px] font-mono text-gray-600">{p.numero}</span>
                        <span className="text-[10px] font-bold text-gray-800 tabular-nums">{formatCurrency(p.precio_total)}</span>
                      </div>
                      <p className="text-xs font-semibold text-gray-800 truncate mt-0.5">{nombreCliente(p.cliente)}</p>
                      {p.anulacion_motivo && (
                        <p className="text-[10px] text-red-600 truncate" title={p.anulacion_detalle ?? undefined}>
                          {MOTIVOS_ANULACION.find(m => m.valor === p.anulacion_motivo)?.label}{p.anulacion_detalle ? ` — ${p.anulacion_detalle}` : ''}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {detailId && (
        <PresupuestoModal
          id={detailId}
          onClose={() => { setDetailId(null); setDetailPanel(null); }}
          onEstadoChange={onEstadoChange}
          onRefresh={load}
          itemsEnPedido={detailPanel?.items_en_pedido}
          itemsTotal={detailPanel?.items_total}
        />
      )}
    </div>
  );
}
