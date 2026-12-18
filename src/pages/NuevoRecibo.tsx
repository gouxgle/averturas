import { calcularBonificacion, rotuloBonificacion, type TipoBonificacion } from '@/lib/bonificacion';
import { useState, useEffect, useRef } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { HelpButton } from '@/components/HelpButton';
import {
  ArrowLeft, Save, Receipt, Users, Calendar, CreditCard, AlertTriangle,
  RefreshCw, Check, X, Package, Gift, ImagePlus, Trash2, Plus,
} from 'lucide-react';
import { api } from '@/lib/api';
import { formatDate, formatCurrency, cn, fechaDiaAR } from '@/lib/utils';
import { toast } from 'sonner';
import { toastApiError, CAMPO_LABELS } from '@/lib/apiError';
import { MontoInput } from '@/components/MontoInput';
import { PDFDialog } from '@/components/PDFDialog';
import { SectionCard } from '@/components/SectionCard';
import { useAuth } from '@/hooks/useAuth';
import { FORMAS_PAGO, FORMA_PAGO_SALDO_FAVOR } from '@/lib/formasPago';

// ── Conceptos predefinidos ────────────────────────────────────
const CONCEPTOS_PREDEFINIDOS = [
  'Seña / Anticipo',
  'Pago parcial',
  'Cancelación de saldo',
  'Pago a cuenta',
  'Pago de instalación',
  'Pago de materiales',
  'Mano de obra',
  'Medición y presupuesto',
  'Garantía / Servicio técnico',
];

// ── Tipos ─────────────────────────────────────────────────────
interface Cliente {
  id: string;
  tipo_persona: 'fisica' | 'juridica';
  nombre: string | null;
  apellido: string | null;
  razon_social: string | null;
  telefono: string | null;
}

interface Operacion {
  id: string;
  numero: string;
  estado: string;
  precio_total: number;
  cobrado_total: number;
  devuelto_a_saldo?: number;
  saldo: number;
  forma_pago: string | null;
  cliente: { nombre: string | null; apellido: string | null };
}

interface PresupuestoDetalle {
  id: string;
  numero: string;
  cliente_id: string;
  proveedor_id: string | null;
  devuelto_a_saldo?: number;
  cliente: {
    id: string;
    nombre: string | null;
    apellido: string | null;
    razon_social: string | null;
    tipo_persona: 'fisica' | 'juridica';
    telefono: string | null;
  };
  forma_pago: string | null;
  forma_envio: string | null;
  costo_envio: number;
  precio_total: number;
  items: Array<{
    descripcion: string;
    producto_id: string | null;
    precio_unitario: number;
    precio_instalacion: number;
    incluye_instalacion: boolean;
    cantidad: number;
    /** unitario + instalación, × cantidad — lo calcula GET /operaciones/:id */
    precio_total: number;
  }>;
  formas_pago_alternativas?: Array<{ id: string; nombre: string; descuento_pct: number }>;
  /** Bonificación acordada en el presupuesto y la parte que recibos anteriores ya tomaron. */
  bonificacion_tipo?: TipoBonificacion | null;
  bonificacion_valor?: number | string | null;
  bonificacion_motivo?: string | null;
  bonificacion_monto?: number | string | null;
  bonificacion_tomada?: number | string | null;
}

interface ReciboItemPayload {
  descripcion: string;
  producto_id: string | null;
  cantidad?: number;
  monto: number;
}

// ── Helpers ───────────────────────────────────────────────────
function nombreCliente(c: Cliente) {
  if (c.tipo_persona === 'juridica') return c.razon_social ?? '—';
  return [c.apellido, c.nombre].filter(Boolean).join(', ') || '—';
}

// ── Página ────────────────────────────────────────────────────
export function NuevoRecibo() {
  const navigate = useNavigate();
  const { id }   = useParams<{ id: string }>();
  const isEdit   = Boolean(id);
  const [searchParams] = useSearchParams();

  // ── Form state ────────────────────────────────────────────
  const urlMonto   = searchParams.get('monto');
  const urlConcepto = searchParams.get('concepto');

  const [clienteId,   setClienteId]   = useState(searchParams.get('cliente_id') ?? '');
  const [clienteSel,  setClienteSel]  = useState<Cliente | null>(null);
  const [operacionId, setOperacionId] = useState(searchParams.get('operacion_id') ?? '');
  const [fecha,       setFecha]       = useState(fechaDiaAR(new Date()));
  const [formaPago,   setFormaPago]   = useState('Contado');
  // Saldo a favor del cliente (devoluciones): se puede usar como medio de pago
  const [saldoFavor,  setSaldoFavor]   = useState(0);
  const [formaPagoAlternativaId, setFormaPagoAlternativaId] = useState('');
  const [referencia,  setReferencia]  = useState('');
  // Pago combinado: vacío = un solo medio (el modo por defecto, sin cambios). Se llena
  // recién cuando el usuario elige dividir el cobro entre varios medios.
  const [pagos, setPagos] = useState<{ forma_pago: string; monto: string; referencia: string }[]>([]);
  // Formas de pago cargadas en Configuración (cheques a 30/60/90 días, etc.), que se
  // suman a las fijas de FORMAS_PAGO.
  const [formasCatalogo, setFormasCatalogo] = useState<string[]>([]);
  const [concepto,   setConcepto]    = useState(urlConcepto ?? (urlMonto ? 'Pago parcial' : ''));
  // El concepto se arma solo con el número del presupuesto (igual que la venta rápida
  // de mostrador), pero deja de tocarse apenas el usuario escribe el suyo o viene uno
  // por URL (ej. "Cancelación de saldo" desde el botón "Cobrar saldo" de Recibos).
  const [conceptoManual, setConceptoManual] = useState(Boolean(urlConcepto));
  const [notas,       setNotas]       = useState('');
  // Varios comprobantes: con medios combinados hay una captura por cada pago.
  const [comprobantes,       setComprobantes]       = useState<string[]>([]);
  const [uploadingComprobante, setUploadingComprobante] = useState(false);

  // "Pago total" toma saldo automático; "parcial" pide monto manual
  // Sin preselección a propósito (2026-09-17): con "total" marcado por defecto, el
  // operador cargaba todo, se olvidaba de elegir "parcial" y el recibo salía por el
  // saldo completo — y después costaba encontrar el error. Ahora hay que elegir.
  const [tipoPago,     setTipoPago]     = useState<'total' | 'parcial' | null>(urlMonto ? 'parcial' : null);
  const [montoParcial, setMontoParcial] = useState(urlMonto ?? '');

  // ── Bonificación ──────────────────────────────────────────
  const [bonPct,    setBonPct]    = useState(0);      // preset: 0.05, 0.10…
  const [bonCustom, setBonCustom] = useState('');     // texto "%"
  // Bonificación acordada en el presupuesto: llega precargada y se puede cambiar o quitar
  const [bpActiva, setBpActiva] = useState(false);
  const [bpTipo,   setBpTipo]   = useState<TipoBonificacion>('porcentaje');
  const [bpValor,  setBpValor]  = useState('');

  // ── Compromiso de saldo ───────────────────────────────────
  const [crearCompromiso, setCrearCompromiso] = useState(true);
  const [compromisoFecha, setCompromisoFecha] = useState('');
  const [compromisoTipo,  setCompromisoTipo]  = useState('cuota');

  // ── Data ──────────────────────────────────────────────────
  const [clientes,           setClientes]           = useState<Cliente[]>([]);
  const [operaciones,        setOperaciones]        = useState<Operacion[]>([]);
  const [cobradoOp,          setCobradoOp]          = useState(0);
  const { user } = useAuth();
  const [descuentosOp,       setDescuentosOp]       = useState(0);
  const [operacionSel,       setOperacionSel]       = useState<Operacion | null>(null);
  const [presupuestoDetalle, setPresupuestoDetalle] = useState<PresupuestoDetalle | null>(null);
  const [tienePedido,        setTienePedido]        = useState(false);
  // Ítems ya guardados (modo edición). Sin esto, guardar una edición los borraba:
  // PUT /recibos/:id hace DELETE + re-INSERT de recibo_items con lo que llega.
  const [itemsExistentes, setItemsExistentes] = useState<ReciboItemPayload[]>([]);
  // Descuento con que se emitió (modo edición): no se edita acá y el servidor lo conserva.
  const [descuentoOriginal, setDescuentoOriginal] = useState(0);

  // ── UI ────────────────────────────────────────────────────
  const [saving,        setSaving]        = useState(false);
  const [savedId,       setSavedId]       = useState<string | null>(null);
  const [searchCliente, setSearchCliente] = useState('');
  const [showClientes,  setShowClientes]  = useState(false);
  const clienteRef = useRef<HTMLInputElement>(null);
  const comprobanteInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    api.get<{ nombre: string }[]>('/catalogo/formas-pago')
      .then(rows => setFormasCatalogo(rows.map(r => r.nombre)))
      .catch(() => {});
  }, []);

  // ── Carga inicial / edit ──────────────────────────────────
  useEffect(() => {
    const urlClienteId = searchParams.get('cliente_id');
    if (!isEdit && urlClienteId) {
      api.get<Cliente>(`/clientes/${urlClienteId}`).then(setClienteSel).catch(() => {});
    }
    if (isEdit && id) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      api.get<any>(`/recibos/${id}`).then(data => {
        setClienteId(data.cliente_id);
        setClienteSel(data.cliente);
        setOperacionId(data.operacion_id ?? '');
        // La API devuelve la fecha como timestamp ISO ("2026-09-15T03:00:00.000Z") y
        // <input type="date"> solo acepta YYYY-MM-DD: sin el recorte el campo quedaba
        // vacío al editar cualquier recibo.
        setFecha(String(data.fecha).slice(0, 10));
        setFormaPago(data.forma_pago);
        setReferencia(data.referencia_pago ?? '');
        setPagos((data.pagos ?? []).map((p: { forma_pago: string; monto: number; referencia: string | null }) => ({
          forma_pago: p.forma_pago,
          monto:      String(p.monto),
          referencia: p.referencia ?? '',
        })));
        setConcepto(data.concepto ?? '');
        setNotas(data.notas ?? '');
        setComprobantes(Array.isArray(data.comprobantes) && data.comprobantes.length ? data.comprobantes : (data.comprobante_url ? [data.comprobante_url] : []));
        setTipoPago('parcial');
        setMontoParcial(String(data.monto_total));
        setDescuentoOriginal(Number(data.monto_descuento ?? 0));
        setConceptoManual(true);
        setItemsExistentes((data.items ?? []).map((it: {
          descripcion: string; producto_id: string | null; cantidad: number | null; monto: number;
        }) => ({
          descripcion: it.descripcion,
          producto_id: it.producto_id ?? null,
          cantidad:    it.cantidad && it.cantidad > 0 ? it.cantidad : undefined,
          monto:       Number(it.monto),
        })));
      });
    }
  }, [id, isEdit]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Búsqueda de clientes ──────────────────────────────────
  useEffect(() => {
    if (!searchCliente.trim()) { setClientes([]); return; }
    const t = setTimeout(() => {
      api.get<Cliente[]>(`/clientes?search=${encodeURIComponent(searchCliente)}&limit=10`)
        .then(setClientes).catch(() => setClientes([]));
    }, 250);
    return () => clearTimeout(t);
  }, [searchCliente]);

  // ── Saldo a favor del cliente (por devoluciones) ──────────
  useEffect(() => {
    if (!clienteId) { setSaldoFavor(0); return; }
    api.get<{ saldo: number }>(`/clientes/${clienteId}/saldo-favor`)
      .then(r => setSaldoFavor(Number(r.saldo) || 0))
      .catch(() => setSaldoFavor(0));
  }, [clienteId]);

  // ── Al cambiar cliente → presupuestos aprobados ───────────
  useEffect(() => {
    if (!clienteId) {
      setOperaciones([]); setOperacionId(''); setOperacionSel(null);
      setPresupuestoDetalle(null);
      return;
    }
    api.get<Operacion[]>(`/operaciones?cliente_id=${clienteId}&estado=aprobado`)
      // Con saldo real (ya descuenta bonificaciones y devoluciones). La que ya está elegida se conserva:
      // al editar un recibo su operación puede estar saldada.
      .then(ops => setOperaciones(ops.filter(o => Number(o.saldo) > 0.01 || o.id === operacionId)))
      .catch(() => setOperaciones([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clienteId]);

  // ── Al cambiar operación → detalle + cobrado ──────────────
  useEffect(() => {
    if (!operacionId) {
      setOperacionSel(null); setCobradoOp(0); setDescuentosOp(0); setPresupuestoDetalle(null);
      resetBonificacion();
      return;
    }
    const op = operaciones.find(o => o.id === operacionId) ?? null;
    setOperacionSel(op);
    resetBonificacion();

    api.get<PresupuestoDetalle>(`/operaciones/${operacionId}`)
      .then(detail => {
        setPresupuestoDetalle(detail);
        // Al editar, el presupuesto del recibo puede no estar en la lista (entregado, saldado): igual se muestra.
        if (!op) setOperacionSel(detail as unknown as Operacion);
        const tiene = !!detail.bonificacion_tipo && Number(detail.bonificacion_valor) > 0;
        setBpActiva(tiene);
        setBpTipo(detail.bonificacion_tipo ?? 'porcentaje');
        setBpValor(tiene ? String(Number(detail.bonificacion_valor)) : '');
        // Auto-set client when arriving from "Cobrar saldo" (URL param, no client selected yet)
        if (!clienteId && detail.cliente_id) {
          setClienteId(detail.cliente_id);
          setClienteSel(detail.cliente as Cliente);
        }
      })
      .catch(() => setPresupuestoDetalle(null));

    api.get<{ id: string; estado: string }[]>(`/pedidos?operacion_id=${operacionId}`)
      .then(data => setTienePedido(data.some(p => p.estado !== 'cancelado')))
      .catch(() => setTienePedido(false));

    api.get<{ id: string; monto_total: number; monto_descuento?: number; estado: string }[]>(`/recibos?operacion_id=${operacionId}`)
      .then(data => {
        const emitidos = data.filter(r => r.estado === 'emitido');
        // Al editar, lo que cobró este mismo recibo no cuenta: es justo lo que se está corrigiendo. Si contara, el
        // saldo daría 0 y cualquier importe parecería "de más", con lo que el aviso dejaba de servir (OP-00143).
        setCobradoOp(emitidos.filter(r => r.id !== id).reduce((s, r) => s + Number(r.monto_total), 0));
        setDescuentosOp(emitidos.reduce((s, r) => s + Number(r.monto_descuento ?? 0), 0));
      })
      .catch(() => { setCobradoOp(0); setDescuentosOp(0); });
  }, [operacionId, operaciones]); // eslint-disable-line react-hooks/exhaustive-deps


  // ── Reset parcial cuando cambia a pago total ──────────────
  useEffect(() => {
    if (tipoPago === 'total') setMontoParcial('');
  }, [tipoPago]);

  // ── Cálculo del total de presupuesto ──────────────────────
  const totalPresupuesto = Number(operacionSel?.precio_total ?? 0);
  // Descuentos ya otorgados en recibos previos no son deuda — restarlos del saldo
  // Lo que las devoluciones aplicaron a la deuda tampoco hay que cobrarlo (viene de operacion_cobranza)
  const devueltoOp = Number(presupuestoDetalle?.devuelto_a_saldo ?? 0);
  // La bonificación acordada en el presupuesto que ningún recibo tomó todavía ya no es deuda (igual que operacion_cobranza)
  const bonifPendienteOp = Math.max(Number(presupuestoDetalle?.bonificacion_monto ?? 0) - Number(presupuestoDetalle?.bonificacion_tomada ?? 0), 0);
  const saldoOp = Math.max(0, totalPresupuesto - cobradoOp - descuentosOp - devueltoOp - bonifPendienteOp);

  // ── Breakdown bonificación ────────────────────────────────
  // Descuentos disponibles en cualquier forma de pago (típicamente Contado, excepcionalmente otros)
  const aplicaBonificacion = !isEdit && !!presupuestoDetalle;
  // El servidor rechaza (403) un descuento manual (sin forma de pago del presupuesto) si no lo aplica un administrador.
  const descuentoManualBloqueado = user?.rol !== 'admin' && !formaPagoAlternativaId;

  // Presupuesto con "Varias formas de pago" → obliga a elegir cuál de las ofrecidas se usó
  // (Al editar no se vuelve a elegir: la forma de pago ya está y se puede corregir en su selector.)
  const alternativasOfrecidas = !isEdit && presupuestoDetalle?.forma_pago === 'Varias formas de pago'
    ? (presupuestoDetalle.formas_pago_alternativas ?? [])
    : [];

  const montoProductos = presupuestoDetalle
    ? presupuestoDetalle.items.reduce(
        (s, it) => s + Number(it.precio_unitario) * Number(it.cantidad), 0)
    : 0;
  const montoInstalacion = presupuestoDetalle
    ? presupuestoDetalle.items.reduce(
        (s, it) => s + (it.incluye_instalacion ? Number(it.precio_instalacion) * Number(it.cantidad) : 0), 0)
    : 0;
  const pctActual = bonPct > 0 ? bonPct
    : bonCustom ? parseFloat(bonCustom) / 100 : 0;
  // Descuento de la operación = bonificación del presupuesto + % de la forma de pago (sobre lo ya bonificado).
  // Este recibo aplica lo que todavía falta: el objetivo menos lo que recibos anteriores ya descontaron,
  // así un segundo recibo no vuelve a descontar.
  const bpValorNum = parseFloat(bpValor.replace(',', '.')) || 0;
  const bpMonto    = bpActiva ? calcularBonificacion(montoProductos, bpTipo, bpValorNum) : 0;
  const descAlt    = Math.round((montoProductos - bpMonto) * pctActual * 100) / 100;
  const descuentoObjetivo = bpMonto + descAlt;
  const descuentoMonto = aplicaBonificacion ? Math.max(Math.round((descuentoObjetivo - descuentosOp) * 100) / 100, 0) : 0;
  const bonifTomada = Number(presupuestoDetalle?.bonificacion_tomada ?? 0);
  const bpEste = aplicaBonificacion ? Math.min(Math.max(bpMonto - bonifTomada, 0), descuentoMonto) : 0;
  const pctEfectivo = montoProductos > 0 ? descuentoMonto / montoProductos : 0;
  const totalConBonif  = montoProductos - descuentoObjetivo + montoInstalacion;
  // ¿Cambió quien cobra la bonificación del presupuesto?
  const bpOriginalTipo  = presupuestoDetalle?.bonificacion_tipo ?? null;
  const bpOriginalValor = Number(presupuestoDetalle?.bonificacion_valor ?? 0);
  const bpCambiada = aplicaBonificacion && !!presupuestoDetalle &&
    (bpActiva ? (bpOriginalTipo !== bpTipo || Math.abs(bpOriginalValor - bpValorNum) > 0.001) : bpOriginalTipo !== null);

  // ── Saldo efectivo (aplica el descuento de este recibo) ──
  const saldoEfectivo = aplicaBonificacion
    ? Math.max(0, totalPresupuesto - cobradoOp - descuentosOp - descuentoMonto - devueltoOp)
    : saldoOp;

  // ── Pago combinado ────────────────────────────────────────
  // Se considera combinado recién con 2 medios: con uno solo el recibo se guarda como
  // siempre (forma_pago + referencia_pago), sin tocar el camino por defecto.
  const combinado   = pagos.length > 1;
  // Opciones de los selects: las fijas + las del catálogo + las que ya trae el recibo
  // al editar (una forma desactivada después en Configuración no se pierde del select).
  const opcionesFormaPago = [...new Set(
    [...FORMAS_PAGO, ...formasCatalogo, ...(saldoFavor > 0.009 ? [FORMA_PAGO_SALDO_FAVOR] : []), formaPago, ...pagos.map(p => p.forma_pago)].filter(Boolean)
  )];
  const esCheque = (f: string) => /cheque/i.test(f);
  const sumaPagos   = pagos.reduce((a, p) => a + (parseFloat(p.monto) || 0), 0);

  // ── Monto final del recibo ────────────────────────────────
  // Pago parcial + varios medios: el total ES la suma de los renglones. Antes salía
  // del campo "Monto a cobrar", un input aparte que nada obligaba a completar — el
  // usuario cargaba $500.000 + $300.000 en los medios y el total mostraba $0 (bug
  // real en prod, OP-00134). En pago total el objetivo sigue siendo el saldo, y los
  // medios tienen que cerrar contra él.
  const montoFinal = tipoPago === 'total'
    ? saldoEfectivo
    : tipoPago === 'parcial'
      ? (combinado ? sumaPagos : (parseFloat(montoParcial) || 0))
      : 0;

  const esParcial = tipoPago === 'parcial';
  const saldoTrasRecibo = Math.max(0, saldoEfectivo - montoFinal);
  const esCuotas = formaPago === 'Tarjeta de crédito 3 cuotas sin interés';

  // Solo hay "resto por asignar" cuando el total viene de afuera (pago total). En
  // parcial combinado la suma de los medios define el total, así que siempre cierra.
  const restantePagos = tipoPago === 'total'
    ? Math.round((montoFinal - sumaPagos) * 100) / 100
    : 0;

  function dividirPago() {
    // El primer medio conserva la forma de pago ya elegida. El importe arranca
    // VACÍO en pago total: antes se precargaba con el saldo completo y, apenas se
    // escribía el segundo monto, la suma se pasaba y saltaba "Te pasaste por $X"
    // sin que el operador hubiera hecho nada mal. En parcial se conserva el monto
    // que ya estaba (ahí la suma define el total, no hay contra qué pasarse).
    setPagos([
      { forma_pago: formaPago || FORMAS_PAGO[0], monto: tipoPago === 'parcial' && montoFinal > 0 ? String(montoFinal) : '', referencia },
      { forma_pago: '', monto: '', referencia: '' },
    ]);
  }

  // Si los medios cerraban exacto contra el saldo y el saldo cambia (típico: se
  // aplica la bonificación DESPUÉS de cargar los medios, porque esa sección viene
  // más abajo), se ajusta el último medio por la diferencia en vez de dejar un
  // "Te pasaste por $X" que el operador no provocó.
  const montoFinalPrevio = useRef(montoFinal);
  useEffect(() => {
    const prev = montoFinalPrevio.current;
    montoFinalPrevio.current = montoFinal;
    if (tipoPago !== 'total' || !combinado || prev === montoFinal) return;
    const suma = pagos.reduce((a, p) => a + (parseFloat(p.monto) || 0), 0);
    if (Math.abs(suma - prev) > 0.01) return;            // no cerraba antes: no tocar
    const i = pagos.length - 1;
    const nuevo = Math.round(((parseFloat(pagos[i].monto) || 0) + (montoFinal - prev)) * 100) / 100;
    if (nuevo <= 0) return;                               // no forzar un medio en cero o negativo
    setPagos(ps => ps.map((p, idx) => idx === i ? { ...p, monto: String(nuevo) } : p));
    toast.info(`Se ajustó el medio ${i + 1} a ${formatCurrency(nuevo)} para que los medios sigan cerrando contra el nuevo saldo`);
  }, [montoFinal]); // eslint-disable-line react-hooks/exhaustive-deps

  function setPago(i: number, campo: 'forma_pago' | 'monto' | 'referencia', valor: string) {
    setPagos(prev => prev.map((p, idx) => idx === i ? { ...p, [campo]: valor } : p));
  }

  function agregarPago() {
    setPagos(prev => [...prev, { forma_pago: '', monto: '', referencia: '' }]);
  }

  function quitarPago(i: number) {
    setPagos(prev => {
      const next = prev.filter((_, idx) => idx !== i);
      // Al bajar a un solo medio se vuelve al modo simple, conservando lo elegido.
      if (next.length <= 1) {
        if (next[0]) { setFormaPago(next[0].forma_pago || formaPago); setReferencia(next[0].referencia); }
        return [];
      }
      return next;
    });
  }

  /** Completa el medio indicado con lo que falta para llegar al total del recibo. */
  function completarConRestante(i: number) {
    // Deja el renglón i en lo que falta para cerrar (sube o BAJA el monto: si los
    // demás ya superan el total, avisa en vez de poner un negativo).
    const otros = pagos.reduce((a, p, idx) => idx === i ? a : a + (parseFloat(p.monto) || 0), 0);
    const falta = Math.round((montoFinal - otros) * 100) / 100;
    if (falta > 0) setPago(i, 'monto', String(falta));
    else toast.error(`Los otros medios ya suman ${formatCurrency(otros)}, más que el saldo (${formatCurrency(montoFinal)}). Bajá alguno de esos.`);
  }

  // Atajos de vencimiento para el compromiso — se cuentan desde la fecha del recibo,
  // no desde hoy (se puede estar cargando un cobro de días atrás).
  function fechaEnDias(dias: number): string {
    const d = new Date(fecha + 'T12:00:00');
    d.setDate(d.getDate() + dias);
    return d.toISOString().slice(0, 10);
  }
  // Un parcial que igual cancela todo el saldo no deja nada que comprometer.
  const hayQueComprometer = saldoTrasRecibo > 0.01;
  const diasHastaCompromiso = compromisoFecha
    ? Math.round(
        (new Date(compromisoFecha + 'T12:00:00').getTime() - new Date(fecha + 'T12:00:00').getTime()) / 86400000,
      )
    : null;

  // ── Concepto e ítems tomados del presupuesto ──────────────
  // Mismo criterio que la venta rápida de mostrador: el recibo dice a qué presupuesto
  // corresponde y qué incluye, sin que haya que escribirlo a mano.
  //
  // El concepto describe lo que el pago HACE, no qué botón se apretó: "Pago total"
  // solo cuando este recibo cubre el presupuesto entero y no hubo cobros previos. Si
  // ya se cobró algo antes y este pago cierra el saldo, es la cancelación de un saldo
  // — decirle "Pago total" al segundo de dos pagos era engañoso en el comprobante.
  const cancelaSaldo   = montoFinal > 0 && saldoTrasRecibo < 0.01;
  const huboCobrosPrevios = cobradoOp > 0.01;
  // "Pago total" solo si es el modo elegido Y no hubo cobros previos. Con "Pago
  // parcial" seleccionado el concepto arranca SIEMPRE con "Pago parcial", aunque el
  // monto tipeado alcance a cubrir el saldo — si no, escribir el importe completo
  // hacía que el concepto se contradijera con el modo elegido.
  // "PRO-" y no "OP-": es el número que el cliente ve en la proforma. Usar el
  // interno acá era justo la confusión que el recibo ahora evita repitiendo.
  const proformaNumeroSel = operacionSel ? operacionSel.numero.replace(/^OP-/, 'PRO-') : '';
  // Sugerencia de concepto. Sigue al tipo de pago: mientras no se eligió, no se
  // sugiere nada (antes caía en un texto que no correspondía). En parcial con saldo
  // dice explícitamente que es parcial, cuánto queda y, si se registra compromiso,
  // cuándo se comprometió a cancelarlo — así el comprobante lo deja por escrito.
  const compromisoEnConcepto = !isEdit && esParcial && hayQueComprometer && crearCompromiso && compromisoFecha
    ? ` · compromiso de pago: ${formatCurrency(saldoTrasRecibo)} el ${formatDate(compromisoFecha + 'T12:00:00')}${({ cheque: ' (cheque diferido)', efectivo_futuro: ' (efectivo diferido)', transferencia: ' (transferencia diferida)' } as Record<string, string>)[compromisoTipo] ?? ''}`
    : '';
  const conceptoSugerido = operacionSel && tipoPago
    ? (tipoPago === 'total' && !huboCobrosPrevios
        ? `Pago total presupuesto N° ${proformaNumeroSel}`
        : cancelaSaldo
          ? `Cancelación total de saldo presupuesto N° ${proformaNumeroSel}`
          : `Pago parcial correspondiente al presupuesto N° ${proformaNumeroSel} — saldo pendiente ${formatCurrency(saldoTrasRecibo)}${compromisoEnConcepto}`)
    : '';

  useEffect(() => {
    if (isEdit || conceptoManual || !conceptoSugerido) return;
    setConcepto(conceptoSugerido);
  }, [conceptoSugerido, conceptoManual, isEdit]);

  // Cambiar entre total y parcial invalida cualquier concepto escrito antes (un
  // "Pago total" tipeado o autocompletado por el navegador no puede quedar sobre
  // un recibo parcial). Se vuelve a la sugerencia; si el operador quiere otro
  // texto, lo edita después de elegir el tipo.
  const tipoPagoPrevio = useRef(tipoPago);
  useEffect(() => {
    if (tipoPagoPrevio.current !== tipoPago) {
      tipoPagoPrevio.current = tipoPago;
      if (!isEdit && !urlConcepto) setConceptoManual(false);
    }
  }, [tipoPago, isEdit, urlConcepto]);

  // Contradicción entre lo que dice el concepto y el tipo de recibo — se avisa
  // debajo del campo y se frena el guardado.
  const conceptoContradice = (() => {
    const c = concepto.toLowerCase();
    if (!tipoPago || !c.trim()) return null;
    if (tipoPago === 'parcial' && !cancelaSaldo && /pago total|cancelaci[oó]n total/.test(c)) {
      return 'El concepto dice "pago total" pero este recibo es un pago parcial.';
    }
    if (tipoPago === 'total' && /parcial|se[ñn]a|a cuenta|anticipo/.test(c)) {
      return 'El concepto dice "parcial / seña" pero este recibo cancela el total.';
    }
    return null;
  })();

  // Ítems del presupuesto, para que el recibo detalle qué se está cobrando. Suman
  // exactamente `operaciones.precio_total` (el trigger recalcular_totales_operacion
  // no incluye el envío, así que no hay que sumarlo acá).
  const itemsDelPresupuesto = (presupuestoDetalle?.items ?? []).map(it => ({
    descripcion: (it.descripcion || 'Ítem del presupuesto').slice(0, 500),
    producto_id: it.producto_id ?? null,
    cantidad:    Number.isInteger(it.cantidad) && it.cantidad > 0 ? it.cantidad : undefined,
    monto:       Math.round(Number(it.precio_total) * 100) / 100,
  }));

  // ── Helpers bonificación ──────────────────────────────────
  // 12.67 se muestra como "12.67", 10 como "10" — antes el pie redondeaba a entero
  // ("13%") y el desglose a un decimal ("12.7%"): tres cifras distintas para el
  // mismo porcentaje en la misma pantalla.
  function fmtPct(p: number): string {
    return String(Math.round(p * 10000) / 100);
  }

  function resetBonificacion() {
    setBonPct(0);
    setBonCustom('');
  }

  function calcTotalConDesc(pct: number): number {
    if (!presupuestoDetalle) return saldoOp;
    const alt   = Math.round((montoProductos - bpMonto) * pct * 100) / 100;
    const nuevo = Math.max(Math.round((bpMonto + alt - descuentosOp) * 100) / 100, 0);
    return Math.max(0, totalPresupuesto - cobradoOp - descuentosOp - nuevo - devueltoOp);
  }

  // Al llegar el detalle de una operación con varias alternativas ofrecidas, no
  // preseleccionar ninguna — obliga a elegir antes de poder calcular/guardar.
  useEffect(() => {
    if (!isEdit && presupuestoDetalle?.forma_pago === 'Varias formas de pago' && (presupuestoDetalle.formas_pago_alternativas?.length ?? 0) > 0) {
      setFormaPago('');
      setFormaPagoAlternativaId('');
      resetBonificacion();
    }
  }, [presupuestoDetalle]);

  function elegirAlternativa(alt: { id: string; nombre: string; descuento_pct: number }) {
    setFormaPago(alt.nombre);
    setFormaPagoAlternativaId(alt.id);
    aplicarPreset(Number(alt.descuento_pct) / 100);
  }

  function aplicarPreset(pct: number) {
    setBonPct(pct);
    setBonCustom('');
    // Si está en parcial, actualizar sugerido
    if (tipoPago === 'parcial') {
      setMontoParcial(String(Math.round(calcTotalConDesc(pct) * 100) / 100));
    }
  }

  function aplicarCustom(val: string) {
    setBonCustom(val);
    setBonPct(0);
    const pct = parseFloat(val) / 100;
    if (!isNaN(pct) && pct > 0 && pct <= 0.5 && tipoPago === 'parcial') {
      setMontoParcial(String(Math.round(calcTotalConDesc(pct) * 100) / 100));
    }
  }

  // ── Comprobante de pago (pegar / arrastrar / seleccionar) ──
  async function subirComprobante(file: File) {
    if (!file.type.startsWith('image/')) { toast.error('Solo se aceptan imágenes'); return; }
    setUploadingComprobante(true);
    try {
      const token = sessionStorage.getItem('aberturas_token');
      const fd = new FormData();
      fd.append('comprobante', file);
      const res = await fetch('/api/recibos/upload-comprobante', {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: fd,
      });
      if (!res.ok) throw new Error('Error al subir comprobante');
      const { url } = await res.json();
      setComprobantes(prev => [...prev, url]);
      toast.success('Comprobante adjuntado');
    } catch {
      toast.error('No se pudo subir el comprobante');
    } finally {
      setUploadingComprobante(false);
    }
  }

  function handlePasteComprobante(e: React.ClipboardEvent) {
    const item = Array.from(e.clipboardData.items).find(i => i.type.startsWith('image/'));
    if (!item) return;
    const file = item.getAsFile();
    if (file) { e.preventDefault(); subirComprobante(file); }
  }

  async function handleDropComprobante(e: React.DragEvent) {
    e.preventDefault();
    // Se pueden soltar varias capturas de una: se suben en orden.
    for (const file of Array.from(e.dataTransfer.files).filter(f => f.type.startsWith('image/'))) {
      await subirComprobante(file);
    }
  }

  // ── Guardar ───────────────────────────────────────────────
  async function handleSave() {
    if (!clienteId)                { toast.error('Seleccioná un cliente'); return; }
    if (!operacionId)              { toast.error('Seleccioná el presupuesto'); return; }
    if (!combinado && !formaPago)  { toast.error('Seleccioná forma de pago'); return; }
    if (combinado) {
      if (pagos.some(p => !p.forma_pago)) {
        toast.error('Elegí la forma de pago de cada medio');
        return;
      }
      if (pagos.some(p => !(parseFloat(p.monto) > 0))) {
        toast.error('Cargá el monto de cada medio de pago');
        return;
      }
      if (Math.abs(restantePagos) > 0.01) {
        toast.error(restantePagos > 0
          ? `Falta asignar ${formatCurrency(restantePagos)} entre los medios de pago`
          : `Los medios de pago se pasan por ${formatCurrency(Math.abs(restantePagos))} del total del recibo`);
        return;
      }
    }
    // Saldo a favor: no puede gastarse más de lo que el cliente tiene (el servidor lo vuelve a validar)
    const usaSaldoFavor = combinado
      ? pagos.filter(p => p.forma_pago === FORMA_PAGO_SALDO_FAVOR).reduce((a, p) => a + (parseFloat(p.monto) || 0), 0)
      : (formaPago === FORMA_PAGO_SALDO_FAVOR ? montoFinal : 0);
    if (usaSaldoFavor > saldoFavor + 0.01) {
      toast.error(`El cliente tiene ${formatCurrency(saldoFavor)} a favor y el recibo usa ${formatCurrency(usaSaldoFavor)}. ` +
        'Elegí pago parcial o combiná el saldo a favor con otro medio.');
      return;
    }
    if (alternativasOfrecidas.length > 0 && !formaPagoAlternativaId) {
      toast.error('Elegí cuál de las formas de pago ofrecidas usó el cliente');
      return;
    }
    if (!tipoPago) {
      toast.error('Elegí si es PAGO TOTAL o PAGO PARCIAL antes de crear el recibo');
      document.getElementById('tipo-pago')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    if (montoFinal <= 0)           { toast.error('El monto debe ser mayor a 0'); return; }
    if (conceptoContradice) {
      toast.error(`${conceptoContradice} Corregilo o usá el sugerido.`);
      document.getElementById('concepto-recibo')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    if (esParcial && hayQueComprometer && crearCompromiso && !compromisoFecha) {
      toast.error('Ingresá la fecha estimada de cancelación del saldo');
      return;
    }

    // Campos de descuento — monto_lista - monto_descuento = monto_total (cobrado)
    const descMonto  = Math.round(descuentoMonto * 100) / 100;
    // % exacto cuando es solo el de la forma de pago; si entra la bonificación del presupuesto, el efectivo
    const descPct    = descMonto <= 0 ? 0
      : (bpEste <= 0 && pctActual > 0 ? Math.round(pctActual * 10000) / 100 : Math.round(pctEfectivo * 10000) / 100);
    const listaTotal = Math.round((montoFinal + descMonto) * 100) / 100;

    const payload: Record<string, unknown> = {
      cliente_id:      clienteId,
      operacion_id:    operacionId || null,
      remito_id:       null,
      fecha,
      forma_pago:      combinado ? (pagos[0]?.forma_pago || formaPago) : formaPago,
      referencia_pago: combinado ? null : (referencia || null),
      // Solo se manda con 2 o más: el backend ignora un array de un elemento y guarda
      // el recibo como simple.
      pagos:           combinado
        ? pagos.map(p => ({
            forma_pago: p.forma_pago,
            monto:      Math.round((parseFloat(p.monto) || 0) * 100) / 100,
            referencia: p.referencia || null,
          }))
        : undefined,
      concepto:        concepto   || null,
      notas:           notas      || null,
      monto_total:     montoFinal,
      // En alta, el detalle de lo que se cobra sale del presupuesto vinculado; en
      // edición se reenvían los que ya tenía (el PUT los reemplaza por completo).
      items:           isEdit ? itemsExistentes : itemsDelPresupuesto,
      descuento_pct:   descPct,
      monto_lista:     listaTotal,
      monto_descuento: descMonto,
      comprobantes,
      comprobante_url: comprobantes[0] || null,
      forma_pago_alternativa_id: formaPagoAlternativaId || null,
    };
    if (!isEdit && bpEste > 0) payload.bonificacion_presupuesto_monto = bpEste;
    if (!isEdit && bpCambiada) {
      payload.bonificacion_presupuesto = bpActiva && bpValorNum > 0
        ? { tipo: bpTipo, valor: bpValorNum, motivo: presupuestoDetalle?.bonificacion_motivo ?? null }
        : { tipo: null, valor: null };
    }

    if (!isEdit && esParcial && hayQueComprometer && crearCompromiso && compromisoFecha) {
      payload.compromiso = {
        monto:             Math.round(saldoTrasRecibo * 100) / 100,
        fecha_vencimiento: compromisoFecha,
        tipo:              compromisoTipo,
        descripcion:       `Saldo pendiente — ${operacionSel?.numero ?? ''}${descuentoMonto > 0 ? ` (bonif. ${String(Math.round(pctEfectivo * 10000) / 100)}%)` : ''}`,
      };
    }

    setSaving(true);
    try {
      if (isEdit && id) {
        await api.put(`/recibos/${id}`, payload);
        toast.success('Recibo actualizado');
        navigate('/recibos');
      } else {
        const rec = await api.post<{ id: string; reserva?: { reservado: number; sin_stock: { nombre: string; faltan: number }[] } | null }>('/recibos', payload);
        // Con el pago la venta queda señada y se reserva el stock; si no alcanza, avisar qué hay que pedir.
        if (rec.reserva?.sin_stock.length) {
          toast.warning(`Sin stock para reservar: ${rec.reserva.sin_stock.map(f => `${f.faltan} × ${f.nombre}`).join(', ')}. Hay que pedirlo al proveedor.`, { duration: 10000 });
        } else if (rec.reserva && rec.reserva.reservado > 0) {
          toast.info(`Stock reservado para esta venta: ${rec.reserva.reservado} unidad${rec.reserva.reservado === 1 ? '' : 'es'}`);
        }
        toast.success(payload.compromiso ? 'Recibo creado y compromiso registrado' : 'Recibo creado');
        setSavedId(rec.id);
      }
    } catch (e) {
      toastApiError(e, { fallback: 'Error al guardar', labelCampo: campo => CAMPO_LABELS[campo] ?? campo });
    } finally {
      setSaving(false);
    }
  }

  const inputCls = 'w-full px-3 py-2 border border-gray-200 rounded-lg text-base sm:text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500 bg-white';
  const labelCls = 'block text-[11px] font-semibold text-gray-600 uppercase tracking-wider mb-1.5';

  return (
    <div className="p-4 sm:p-6 max-w-3xl mx-auto space-y-4">

      {/* ── Header ───────────────────────────────────────── */}
      <div className="flex flex-wrap items-center gap-3">
        <button onClick={() => navigate('/recibos')} className="p-1.5 hover:bg-gray-100 rounded-lg shrink-0">
          <ArrowLeft size={17} className="text-gray-600" />
        </button>
        <div className="w-8 h-8 rounded-lg bg-emerald-100 flex items-center justify-center shrink-0">
          <Receipt size={16} className="text-emerald-600" />
        </div>
        <h1 className="text-base font-bold text-gray-900 flex-1 min-w-0">
          {isEdit ? 'Editar recibo' : 'Nuevo recibo'}
        </h1>
        <div className="flex flex-wrap items-center gap-2">
          <HelpButton topic="recibos" />
          <button onClick={() => navigate('/recibos')}
            className="px-3.5 py-2 border border-gray-200 rounded-lg text-sm text-gray-600 hover:bg-gray-50">
            Cancelar
          </button>
          <button onClick={handleSave} disabled={saving}
            className="flex items-center gap-1.5 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white rounded-lg text-sm font-medium shadow-md">
            {saving ? <RefreshCw size={14} className="animate-spin" /> : <Save size={14} />}
            {saving ? 'Guardando...' : isEdit ? 'Guardar cambios' : 'Crear recibo'}
          </button>
        </div>
      </div>

      {/* ── 1. Cliente ───────────────────────────────────── */}
      <SectionCard title="Cliente *" icon={Users}>
        {clienteSel ? (
          <div className="flex items-center justify-between p-3 bg-emerald-50 rounded-xl border border-emerald-200">
            <div>
              <p className="text-sm font-semibold text-emerald-800">{nombreCliente(clienteSel)}</p>
              {clienteSel.telefono && <p className="text-xs text-emerald-600">{clienteSel.telefono}</p>}
            </div>
            {!isEdit && (
              <button
                onClick={() => {
                  setClienteSel(null); setClienteId(''); setSearchCliente('');
                  setOperaciones([]); setOperacionId(''); setOperacionSel(null);
                  setPresupuestoDetalle(null);
                }}
                className="p-1 hover:bg-emerald-100 rounded-lg text-emerald-600">
                <X size={14} />
              </button>
            )}
          </div>
        ) : (
          <div className="relative">
            <input
              ref={clienteRef}
              value={searchCliente}
              onChange={e => setSearchCliente(e.target.value)}
              onFocus={() => setShowClientes(true)}
              onBlur={() => setTimeout(() => setShowClientes(false), 150)}
              placeholder="Buscar cliente por nombre o apellido..."
              className={inputCls}
            />
            {showClientes && clientes.length > 0 && (
              <div className="absolute z-30 top-full left-0 right-0 mt-1 bg-white border border-gray-200 rounded-xl shadow-lg max-h-60 overflow-y-auto">
                {clientes.map(c => (
                  <button key={c.id} type="button"
                    onMouseDown={() => { setClienteId(c.id); setClienteSel(c); setSearchCliente(''); setShowClientes(false); }}
                    className="w-full text-left px-3 py-2.5 hover:bg-gray-50 border-b border-gray-200 last:border-0">
                    <p className="text-sm font-medium text-gray-800">{nombreCliente(c)}</p>
                    {c.telefono && <p className="text-xs text-gray-600">{c.telefono}</p>}
                  </button>
                ))}
              </div>
            )}
            {showClientes && searchCliente.length > 1 && clientes.length === 0 && (
              <div className="absolute z-30 top-full left-0 right-0 mt-1 bg-white border border-gray-200 rounded-xl shadow-lg p-3 text-center text-xs text-gray-600">
                Sin resultados
              </div>
            )}
          </div>
        )}
      </SectionCard>

      {/* ── 2. Presupuesto aprobado ──────────────────────── */}
      {clienteId && (
        <SectionCard title="Presupuesto aprobado *" icon={Receipt}>
          {operaciones.length === 0 && !operacionId ? (
            <p className="text-xs text-gray-600 italic">
              Este cliente no tiene presupuestos aprobados.
            </p>
          ) : (
            <>
              <select
                value={operacionId}
                onChange={e => setOperacionId(e.target.value)}
                disabled={isEdit && descuentoOriginal > 0}
                className={inputCls}
              >
                <option value="">— Seleccioná el presupuesto —</option>
                {operacionSel && !operaciones.some(op => op.id === operacionSel.id) && (
                  <option value={operacionSel.id}>
                    {operacionSel.numero} — {formatCurrency(Number(operacionSel.precio_total))}
                  </option>
                )}
                {operaciones.map(op => (
                  <option key={op.id} value={op.id}>
                    {op.numero} — {formatCurrency(Number(op.precio_total))}
                    {op.forma_pago ? ` · ${op.forma_pago}` : ''}
                  </option>
                ))}
              </select>

              {isEdit && descuentoOriginal > 0 && (
                <p className="mt-2 text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                  Este recibo se emitió con {formatCurrency(descuentoOriginal)} de bonificación y se conserva al guardar.
                  Para cambiarla o pasarlo a otro presupuesto, anulalo y emití otro.
                </p>
              )}

              {operacionSel && (<>
                <div className={cn('mt-3 grid grid-cols-1 gap-2', descuentosOp > 0 ? 'sm:grid-cols-2 md:grid-cols-4' : 'sm:grid-cols-3')}>
                  <div className="bg-gray-50 rounded-xl p-3 text-center">
                    <p className="text-[10px] text-gray-600 uppercase tracking-wide mb-1">Total presupuesto</p>
                    <p className="text-sm font-bold text-gray-800">{formatCurrency(totalPresupuesto)}</p>
                  </div>
                  <div className="bg-emerald-50 rounded-xl p-3 text-center">
                    <p className="text-[10px] text-gray-600 uppercase tracking-wide mb-1">{isEdit ? 'Otros recibos' : 'Ya cobrado'}</p>
                    <p className="text-sm font-bold text-emerald-700">{formatCurrency(cobradoOp)}</p>
                  </div>
                  {/* Sin este dato la cuenta parecía no cerrar: total − cobrado ≠ saldo, porque
                      la bonificación otorgada en recibos anteriores tampoco es deuda. */}
                  {descuentosOp > 0 && (
                    <div className="bg-violet-50 rounded-xl p-3 text-center">
                      <p className="text-[10px] text-gray-600 uppercase tracking-wide mb-1">Bonificado</p>
                      <p className="text-sm font-bold text-violet-700">{formatCurrency(descuentosOp)}</p>
                    </div>
                  )}
                  <div className={cn('rounded-xl p-3 text-center', saldoOp <= 0 ? 'bg-gray-100' : 'bg-amber-50')}>
                    <p className="text-[10px] text-gray-600 uppercase tracking-wide mb-1">Saldo pendiente</p>
                    <p className={cn('text-sm font-bold', saldoOp <= 0 ? 'text-gray-600' : 'text-amber-700')}>
                      {formatCurrency(saldoOp)}
                    </p>
                  </div>
                </div>
                {descuentosOp > 0 && (
                  <p className="text-[11px] text-gray-600 mt-2">
                    {formatCurrency(totalPresupuesto)} − {formatCurrency(cobradoOp)} cobrados − {formatCurrency(descuentosOp)} bonificados
                    {devueltoOp > 0 && <> − {formatCurrency(devueltoOp)} devueltos</>}
                    = <strong>{formatCurrency(saldoOp)}</strong>{saldoOp <= 0 ? ' · la operación ya está totalmente cancelada.' : '.'}
                  </p>
                )}
                {descuentosOp === 0 && devueltoOp > 0 && (
                  <p className="text-[11px] text-violet-600 mt-2">
                    Ya se descontaron {formatCurrency(devueltoOp)} por devoluciones de esta operación.
                  </p>
                )}
                {saldoOp <= 0 && descuentosOp === 0 && cobradoOp > 0 && (
                  <p className="text-[11px] text-gray-600 mt-2">La operación ya está totalmente cancelada.</p>
                )}
              </>)}
            </>
          )}
        </SectionCard>
      )}

      {/* ── 3. Fecha y forma de pago ─────────────────────── */}
      {operacionId && (
        <SectionCard title="Fecha y forma de pago" icon={Calendar}>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Fecha *</label>
              <input type="date" value={fecha} onChange={e => setFecha(e.target.value)} className={inputCls} />
            </div>
            {alternativasOfrecidas.length === 0 && !combinado && (
              <div>
                <label className={labelCls}>Forma de pago *</label>
                <select value={formaPago} onChange={e => setFormaPago(e.target.value)} className={inputCls}>
                  {opcionesFormaPago.map(f => <option key={f} value={f}>{f}</option>)}
                </select>
              </div>
            )}
          </div>

          {saldoFavor > 0.009 && !isEdit && (
            <div className="mt-3 flex items-start gap-2 p-3 rounded-xl bg-violet-50 border border-violet-200 text-xs text-violet-800" data-testid="aviso-saldo-favor">
              <span className="font-bold shrink-0">A favor</span>
              <span className="flex-1">
                Este cliente tiene <b>{formatCurrency(saldoFavor)}</b> de saldo a favor por devoluciones. Elegí
                «{FORMA_PAGO_SALDO_FAVOR}» como forma de pago{!combinado ? ' (o combinalo con otro medio si no alcanza)' : ''}.
                No cuenta como dinero en caja.
              </span>
              {!combinado && formaPago !== FORMA_PAGO_SALDO_FAVOR && (
                <button type="button" onClick={() => setFormaPago(FORMA_PAGO_SALDO_FAVOR)}
                  className="shrink-0 h-9 px-3 rounded-lg bg-violet-600 hover:bg-violet-700 text-white font-semibold">Usar</button>
              )}
            </div>
          )}

          {alternativasOfrecidas.length > 0 && (
            <div className="mt-3">
              <label className={labelCls}>Forma de pago * — elegí la que usó el cliente</label>
              <div className="space-y-1.5 mt-1">
                {alternativasOfrecidas.map(alt => (
                  <label key={alt.id} className={cn(
                    'flex items-center gap-2 px-3 py-2 rounded-lg border cursor-pointer',
                    formaPagoAlternativaId === alt.id ? 'border-violet-400 bg-violet-50' : 'border-gray-200 hover:border-gray-400'
                  )}>
                    <input type="radio" name="forma_pago_alternativa" checked={formaPagoAlternativaId === alt.id}
                      onChange={() => elegirAlternativa(alt)}
                      className="text-violet-600 focus:ring-violet-400" />
                    <span className="text-sm text-gray-700 flex-1">{alt.nombre}</span>
                    {Number(alt.descuento_pct) > 0 && (
                      <span className="text-xs font-semibold text-emerald-600">{alt.descuento_pct}% desc.</span>
                    )}
                  </label>
                ))}
              </div>
            </div>
          )}
          {!combinado && (formaPago === 'Transferencia' || esCheque(formaPago)) && (
            <div className="mt-3">
              <label className={labelCls}>{esCheque(formaPago) ? 'N° de cheque / banco' : 'N° de transferencia / CBU'}</label>
              <input value={referencia} onChange={e => setReferencia(e.target.value)}
                placeholder="Referencia del pago" className={inputCls} />
            </div>
          )}

          {/* ── Pago combinado ──────────────────────────────── */}
          {!combinado ? (
            <button type="button" onClick={dividirPago}
              className="mt-3 text-xs font-semibold text-blue-600 hover:text-blue-700 hover:underline flex items-center gap-1">
              <Plus size={13} /> Dividir en varios medios de pago
            </button>
          ) : (
            <div className="mt-4 border border-gray-200 rounded-xl p-3 bg-gray-50/60">
              <div className="flex items-center justify-between mb-2">
                <label className={cn(labelCls, 'mb-0')}>Medios de pago *</label>
                <button type="button" onClick={() => setPagos([])}
                  className="text-[11px] text-gray-600 hover:text-gray-800 hover:underline">
                  Volver a un solo medio
                </button>
              </div>

              <div className="space-y-2">
                {pagos.map((p, i) => (
                  <div key={i} className="bg-white border border-gray-200 rounded-lg p-2.5">
                    <div className="flex items-start gap-2">
                      <span className="text-[11px] font-bold text-gray-600 w-4 shrink-0 mt-2.5">{i + 1}</span>
                      <div className="flex-1 min-w-0 grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <select value={p.forma_pago} onChange={e => setPago(i, 'forma_pago', e.target.value)}
                          className={inputCls}>
                          <option value="">Elegí el medio…</option>
                          {opcionesFormaPago.map(f => <option key={f} value={f}>{f}</option>)}
                        </select>
                        <div className="flex items-center gap-1.5">
                          <div className="flex-1 min-w-0">
                            <MontoInput value={p.monto} onChange={v => setPago(i, 'monto', v)}
                              className={inputCls} placeholder="Monto" />
                          </div>
                          {Math.abs(restantePagos) > 0.01 && (
                            <button type="button" onClick={() => completarConRestante(i)}
                              title="Asignarle lo que falta para llegar al total"
                              className="px-2 py-2 text-[11px] font-semibold text-blue-600 hover:bg-blue-50 rounded-lg shrink-0">
                              Resto
                            </button>
                          )}
                        </div>
                      </div>
                      {pagos.length > 2 && (
                        <button type="button" onClick={() => quitarPago(i)} title="Quitar este medio"
                          className="p-1.5 text-red-500 hover:bg-red-50 rounded-lg shrink-0 mt-1">
                          <Trash2 size={14} />
                        </button>
                      )}
                    </div>
                    {(p.forma_pago === 'Transferencia' || esCheque(p.forma_pago)) && (
                      <input value={p.referencia} onChange={e => setPago(i, 'referencia', e.target.value)}
                        placeholder={esCheque(p.forma_pago) ? 'N° de cheque / banco (opcional)' : 'N° de transferencia / CBU (opcional)'}
                        className={cn(inputCls, 'mt-2 text-xs')} />
                    )}
                  </div>
                ))}
              </div>

              <button type="button" onClick={agregarPago}
                className="mt-2 text-xs font-semibold text-blue-600 hover:text-blue-700 hover:underline flex items-center gap-1">
                <Plus size={13} /> Agregar otro medio
              </button>

              {/* Suma de los medios. Qué se muestra depende del tipo de pago:
                  - total: los medios tienen que cerrar contra el saldo → se compara.
                  - parcial: la suma ES el monto del recibo, no hay contra qué comparar —
                    mostrar "total / cubren el total" era circular y confundía.
                  - sin elegir: no hay total definido todavía. */}
              <div className="mt-3 pt-2.5 border-t border-gray-200 space-y-1">
                <div className="flex items-center justify-between text-sm">
                  <span className="text-gray-600">Suma de los medios</span>
                  <span className="font-bold text-gray-800 tabular-nums">{formatCurrency(sumaPagos)}</span>
                </div>
                {tipoPago === 'total' && (
                  <>
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-gray-600">Saldo a cancelar (pago total)</span>
                      <span className="font-bold text-gray-800 tabular-nums">{formatCurrency(montoFinal)}</span>
                    </div>
                    {Math.abs(restantePagos) > 0.01 && (
                      <div className={cn(
                        'text-xs font-semibold rounded-lg px-2.5 py-1.5 mt-1',
                        restantePagos > 0 ? 'bg-amber-50 text-amber-700' : 'bg-red-50 text-red-700'
                      )}>
                        <div className="flex items-center justify-between">
                          <span>{restantePagos > 0 ? 'Falta asignar' : 'Los medios se pasan por'}</span>
                          <span className="tabular-nums">{formatCurrency(Math.abs(restantePagos))}</span>
                        </div>
                        <div className="font-normal mt-0.5 opacity-90">
                          Suman {formatCurrency(sumaPagos)} y el saldo a cancelar es {formatCurrency(montoFinal)}.
                          {restantePagos < 0 && ' Bajá alguno de los montos, o usá el botón «Resto» del renglón que quieras ajustar.'}
                        </div>
                      </div>
                    )}
                    {Math.abs(restantePagos) <= 0.01 && sumaPagos > 0 && (
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-700 bg-emerald-50 rounded-lg px-2.5 py-1.5 mt-1">
                        <Check size={13} /> Los medios cubren el saldo completo
                      </div>
                    )}
                  </>
                )}
                {tipoPago === 'parcial' && sumaPagos > 0 && (
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-amber-700 bg-amber-50 rounded-lg px-2.5 py-1.5 mt-1">
                    Pago parcial: el recibo se emite por {formatCurrency(sumaPagos)} y queda saldo de {formatCurrency(saldoTrasRecibo)}
                  </div>
                )}
                {!tipoPago && (
                  <div className="text-xs font-semibold text-gray-600 bg-gray-100 rounded-lg px-2.5 py-1.5 mt-1">
                    Elegí abajo si es pago total o parcial para saber si esta suma cierra.
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Comprobantes de pago — uno por cada transferencia / captura. Con medios
              combinados suele haber más de uno. */}
          <div className="mt-3">
            <label className={labelCls}>
              Comprobantes de pago
              {comprobantes.length > 0 && <span className="ml-1.5 text-gray-500 normal-case tracking-normal">({comprobantes.length})</span>}
            </label>
            {comprobantes.length > 0 && (
              <div className="flex flex-wrap gap-2 mb-2">
                {comprobantes.map((url, i) => (
                  <div key={url + i} className="relative group w-20 h-20 rounded-xl border border-gray-200 overflow-hidden bg-gray-50 shrink-0">
                    <a href={url} target="_blank" rel="noopener noreferrer" title="Ver completo">
                      <img src={url} alt={`Comprobante ${i + 1}`} className="w-full h-full object-cover" />
                    </a>
                    <span className="absolute top-1 left-1 text-[9px] px-1 py-0.5 bg-black/60 text-white rounded font-semibold leading-none">{i + 1}</span>
                    <button type="button" onClick={() => setComprobantes(prev => prev.filter((_, j) => j !== i))}
                      title="Quitar este comprobante"
                      className="absolute top-1 right-1 p-1 bg-red-500 hover:bg-red-600 text-white rounded-full opacity-0 group-hover:opacity-100 transition-opacity">
                      <X size={10} />
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div
              tabIndex={0}
              onPaste={handlePasteComprobante}
              onDrop={handleDropComprobante}
              onDragOver={e => e.preventDefault()}
              onClick={() => comprobanteInputRef.current?.click()}
              className={cn(
                'flex flex-col items-center justify-center gap-1.5 border-2 border-dashed border-gray-200 rounded-xl cursor-pointer hover:border-emerald-300 hover:bg-emerald-50/30 transition-colors focus:outline-none focus:ring-2 focus:ring-emerald-300',
                comprobantes.length > 0 ? 'py-2.5' : 'py-4',
              )}
            >
              {uploadingComprobante ? (
                <RefreshCw size={18} className="text-gray-600 animate-spin" />
              ) : (
                <ImagePlus size={18} className="text-gray-600" />
              )}
              <p className="text-xs text-gray-600 text-center">
                {comprobantes.length > 0
                  ? 'Agregar otro comprobante — pegá (Ctrl+V), arrastrá o hacé click'
                  : 'Hacé click y pegá (Ctrl+V) la captura de WhatsApp, o arrastrala acá'}
              </p>
              <input
                ref={comprobanteInputRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={async e => { for (const f of Array.from(e.target.files ?? [])) await subirComprobante(f); e.target.value = ''; }}
              />
            </div>
          </div>
        </SectionCard>
      )}

      {/* ── 3b. Bonificación acordada en el presupuesto ─── */}
      {aplicaBonificacion && (!!presupuestoDetalle?.bonificacion_tipo) && (
        <SectionCard
          title="Bonificación del presupuesto"
          icon={Gift}
          accent="bg-emerald-50 border-emerald-100 text-emerald-700"
        >
          <div className="space-y-3" data-testid="bonificacion-recibo">
            <p className="text-xs text-gray-600">
              Acordada en {presupuestoDetalle?.numero.replace(/^OP-/, 'PRO-')}
              {presupuestoDetalle?.bonificacion_motivo ? ` — ${presupuestoDetalle.bonificacion_motivo}` : ''}.
              Se calcula sobre el precio de lista de los productos y queda impresa en el recibo.
            </p>
            <label className="flex items-center gap-2 min-h-[44px] cursor-pointer">
              <input type="checkbox" checked={bpActiva} onChange={e => setBpActiva(e.target.checked)}
                className="w-5 h-5 rounded border-gray-400 text-emerald-600 focus:ring-emerald-400" />
              <span className="text-sm font-semibold text-gray-800">Aplicar la bonificación</span>
            </label>
            {bpActiva && (
              <div className="flex items-center gap-2">
                <div className="flex rounded-lg border border-gray-200 overflow-hidden shrink-0">
                  {(['porcentaje', 'monto'] as const).map(t => (
                    <button key={t} type="button" onClick={() => setBpTipo(t)}
                      aria-label={t === 'porcentaje' ? 'Porcentaje' : 'Monto fijo'}
                      className={cn('h-11 w-11 text-sm font-bold',
                        bpTipo === t ? 'bg-emerald-600 text-white' : 'bg-white text-gray-600')}>
                      {t === 'porcentaje' ? '%' : '$'}
                    </button>
                  ))}
                </div>
                <input type="number" inputMode="decimal" min={0} step="any" value={bpValor}
                  onChange={e => setBpValor(e.target.value)} aria-label="Valor de la bonificación"
                  className="flex-1 min-w-0 h-11 px-3 border border-gray-200 rounded-lg text-base focus:outline-none focus:ring-2 focus:ring-emerald-400" />
              </div>
            )}
            {bpCambiada && (
              <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                {bpActiva
                  ? <>Distinta a la del presupuesto ({rotuloBonificacion(bpOriginalTipo, bpOriginalValor)}). Al guardar el recibo, el presupuesto queda con esta bonificación.</>
                  : <>Se quita la bonificación del presupuesto ({rotuloBonificacion(bpOriginalTipo, bpOriginalValor)}). Al guardar el recibo, el presupuesto queda sin bonificación.</>}
              </p>
            )}
            {bonifTomada > 0.009 && (
              <p className="text-[11px] text-gray-500">Ya aplicada en recibos anteriores: {formatCurrency(bonifTomada)}.</p>
            )}
            {bpMonto > 0 && (
              <div className="bg-emerald-50 border border-emerald-100 rounded-xl p-3.5 space-y-1.5 text-xs">
                <div className="flex justify-between text-gray-600"><span>Productos (precio de lista)</span><span className="font-medium">{formatCurrency(montoProductos)}</span></div>
                <div className="flex justify-between text-emerald-700 font-semibold">
                  <span>Bonificación {rotuloBonificacion(bpTipo, bpValorNum)}</span><span>− {formatCurrency(bpMonto)}</span>
                </div>
                <div className="flex justify-between text-sm font-bold text-emerald-800 pt-1.5 border-t border-emerald-200">
                  <span>Saldo a cobrar</span><span>{formatCurrency(saldoEfectivo)}</span>
                </div>
              </div>
            )}
          </div>
        </SectionCard>
      )}

      {/* ── 4. Descuento (típicamente pago contado) ──────── */}
      {aplicaBonificacion && (
        <SectionCard
          title="Descuento"
          icon={Gift}
          accent="bg-violet-50 border-violet-100 text-violet-700"
        >
          <div className="space-y-3">
            <p className="text-xs text-gray-600">
              {alternativasOfrecidas.length > 0
                ? 'Descuento de la alternativa elegida — se puede ajustar puntualmente si hace falta.'
                : formaPago === 'Contado'
                ? 'Descuento sobre precio de productos. No aplica sobre instalación ni envío.'
                : <span className="text-amber-600">Descuento habitual es solo contado. Confirmar si aplica en esta forma de pago.</span>
              }
            </p>

            {descuentoManualBloqueado && (
              <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2" data-testid="descuento-solo-admin">
                Solo un administrador puede aplicar descuentos que no sean de una forma de pago del presupuesto.
              </p>
            )}
            <div className={cn('flex items-center gap-2 flex-wrap', descuentoManualBloqueado && 'hidden')}>
              <span className="text-xs text-gray-600 font-semibold">Descuento:</span>
              {alternativasOfrecidas.length === 0 && [5, 7, 10, 15].map(pct => (
                <button key={pct}
                  onClick={() => aplicarPreset(pct / 100)}
                  className={cn(
                    'px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all',
                    bonPct === pct / 100
                      ? 'border-violet-500 bg-violet-600 text-white'
                      : 'border-gray-200 text-gray-600 hover:border-violet-400 hover:text-violet-700',
                  )}>
                  {pct}%
                </button>
              ))}
              <div className="relative">
                <input
                  type="number" min="1" max="50" step="0.5"
                  value={bonCustom}
                  onChange={e => aplicarCustom(e.target.value)}
                  placeholder="Otro %"
                  className={cn(
                    'w-24 pl-3 pr-7 py-1.5 border rounded-lg text-base sm:text-xs focus:ring-2 focus:ring-violet-500 focus:outline-none',
                    bonCustom ? 'border-violet-400 bg-violet-50' : 'border-gray-200',
                  )}
                />
                <span className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-gray-600 pointer-events-none">%</span>
              </div>
              {(bonPct > 0 || bonCustom) && (
                <button onClick={resetBonificacion}
                  className="text-xs text-red-400 hover:text-red-600 font-medium">
                  × Quitar
                </button>
              )}
            </div>

            {descAlt > 0 && (
              <div className="bg-violet-50 border border-violet-100 rounded-xl p-3.5 space-y-2">
                <div className="flex justify-between text-xs text-gray-600">
                  <span>Productos</span>
                  <span className="font-medium">{formatCurrency(montoProductos)}</span>
                </div>
                <div className="flex justify-between text-xs text-emerald-600 font-semibold">
                  <span>Descuento {fmtPct(pctActual)}%{bpMonto > 0 ? ' (sobre lo ya bonificado)' : ''}</span>
                  <span>− {formatCurrency(descAlt)}</span>
                </div>
                {montoInstalacion > 0 && (
                  <div className="flex justify-between text-xs text-gray-600">
                    <span>Instalación (sin descuento)</span>
                    <span className="font-medium">{formatCurrency(montoInstalacion)}</span>
                  </div>
                )}
                {/* Si hay pagos previos, mostrar el subtotal y la deducción para que cuadren los números */}
                {cobradoOp > 0 ? (
                  <>
                    <div className="flex justify-between text-xs text-violet-600 pt-1.5 border-t border-violet-200">
                      <span>Subtotal operación c/bonif.</span>
                      <span className="font-semibold">{formatCurrency(totalConBonif)}</span>
                    </div>
                    <div className="flex justify-between text-xs text-gray-600">
                      <span>Ya cobrado anteriormente</span>
                      <span>− {formatCurrency(cobradoOp)}</span>
                    </div>
                    <div className="flex justify-between text-sm font-bold text-violet-700 pt-1.5 border-t border-violet-200">
                      <span>Saldo a cobrar en este recibo</span>
                      <span>{formatCurrency(saldoEfectivo)}</span>
                    </div>
                  </>
                ) : (
                  <div className="flex justify-between text-sm font-bold text-violet-700 pt-1.5 border-t border-violet-200">
                    <span>Total con bonificación</span>
                    <span>{formatCurrency(totalConBonif)}</span>
                  </div>
                )}
              </div>
            )}
          </div>
        </SectionCard>
      )}

      {/* ── 5. Monto a cobrar ────────────────────────────── */}
      {operacionId && (
        <SectionCard title="Monto a cobrar" icon={CreditCard}>
          <div className="space-y-4">

            {!tipoPago && (
              <div id="tipo-pago" className="flex items-start gap-2.5 rounded-xl border-2 border-amber-400 bg-amber-50 px-4 py-3 animate-pulse">
                <AlertTriangle size={18} className="text-amber-600 shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-bold text-amber-800">¿Es un pago total o parcial?</p>
                  <p className="text-xs text-amber-700 mt-0.5">
                    Elegí una opción. <strong>Total</strong> cancela todo el saldo ({formatCurrency(saldoEfectivo)});
                    <strong> parcial</strong> es una seña o pago a cuenta y te pide el monto.
                  </p>
                </div>
              </div>
            )}

            {/* Radio: Pago total / Pago parcial */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                onClick={() => setTipoPago('total')}
                className={cn(
                  'relative flex flex-col items-center gap-1.5 p-4 rounded-xl border-2 transition-all text-center',
                  tipoPago === 'total'
                    ? 'border-emerald-500 bg-emerald-50 ring-2 ring-emerald-200'
                    : !tipoPago ? 'border-amber-300 border-dashed hover:border-emerald-400' : 'border-gray-200 hover:border-emerald-300',
                )}
              >
                {tipoPago === 'total' && (
                  <span className="absolute top-2 right-2 w-4 h-4 rounded-full bg-emerald-500 flex items-center justify-center">
                    <Check size={10} className="text-white" />
                  </span>
                )}
                <span className={cn('text-sm font-bold', tipoPago === 'total' ? 'text-emerald-700' : 'text-gray-600')}>
                  Pago total
                </span>
                <span className={cn('text-lg font-bold', tipoPago === 'total' ? 'text-emerald-800' : 'text-gray-700')}>
                  {formatCurrency(saldoEfectivo)}
                </span>
                <span className="text-[11px] text-gray-600">Cancela todo el saldo — no queda deuda</span>
                {descuentoMonto > 0 && (
                  <span className="text-[10px] text-violet-600 font-medium">
                    incl. {fmtPct(pctEfectivo)}% desc.
                  </span>
                )}
              </button>

              <button
                onClick={() => setTipoPago('parcial')}
                className={cn(
                  'relative flex flex-col items-center gap-1.5 p-4 rounded-xl border-2 transition-all text-center',
                  tipoPago === 'parcial'
                    ? 'border-amber-400 bg-amber-50 ring-2 ring-amber-200'
                    : !tipoPago ? 'border-amber-300 border-dashed hover:border-amber-400' : 'border-gray-200 hover:border-amber-300',
                )}
              >
                {tipoPago === 'parcial' && (
                  <span className="absolute top-2 right-2 w-4 h-4 rounded-full bg-amber-500 flex items-center justify-center">
                    <Check size={10} className="text-white" />
                  </span>
                )}
                <span className={cn('text-sm font-bold', tipoPago === 'parcial' ? 'text-amber-700' : 'text-gray-600')}>
                  Pago parcial
                </span>
                <span className={cn('text-lg font-bold', tipoPago === 'parcial' ? 'text-amber-800' : 'text-gray-700')}>
                  Seña / a cuenta
                </span>
                <span className="text-[11px] text-gray-600">Vos indicás el monto — queda saldo pendiente</span>
              </button>
            </div>

            {/* Input monto parcial */}
            {tipoPago === 'parcial' && (
              <div>
                <label className={labelCls}>Monto a cobrar *</label>
                {combinado ? (
                  // Con varios medios el monto es la suma de los renglones de arriba:
                  // un input aparte acá era una segunda fuente de verdad que podía
                  // quedar en cero mientras los medios tenían plata cargada.
                  <div className={cn(inputCls, 'pl-3 font-mono text-base font-semibold bg-gray-50 flex items-center justify-between')}>
                    <span>{formatCurrency(montoFinal)}</span>
                    <span className="text-[11px] font-sans font-normal text-gray-600">suma de los medios de pago</span>
                  </div>
                ) : (
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-gray-600 font-medium">$</span>
                    <MontoInput
                      value={montoParcial}
                      onChange={setMontoParcial}
                      placeholder="0,00"
                      className={cn(inputCls, 'pl-7 font-mono text-base font-semibold')}
                    />
                  </div>
                )}
                {montoFinal > saldoEfectivo + 0.01 && (
                  <p className="text-xs text-amber-600 mt-1.5">
                    El monto supera el saldo ({formatCurrency(saldoEfectivo)}). Verificá si es seña anticipada.
                  </p>
                )}
                {/* Cuenta completa del saldo, calculada sola: de dónde sale y qué
                    queda. Antes solo se veía el resultado en una línea gris chica. */}
                {montoFinal > 0 && (
                  <div className="mt-3 rounded-xl border border-gray-200 bg-gray-50 p-3 space-y-1.5">
                    <div className="flex justify-between text-xs text-gray-600">
                      <span>Total del presupuesto</span>
                      <span className="tabular-nums">{formatCurrency(totalPresupuesto)}</span>
                    </div>
                    {cobradoOp > 0 && (
                      <div className="flex justify-between text-xs text-gray-600">
                        <span>Ya cobrado antes de este recibo</span>
                        <span className="tabular-nums">− {formatCurrency(cobradoOp)}</span>
                      </div>
                    )}
                    {descuentosOp > 0 && (
                      <div className="flex justify-between text-xs text-gray-600">
                        <span>Bonificaciones otorgadas</span>
                        <span className="tabular-nums">− {formatCurrency(descuentosOp)}</span>
                      </div>
                    )}
                    <div className="flex justify-between text-xs text-gray-700 font-medium">
                      <span>Este pago</span>
                      <span className="tabular-nums">− {formatCurrency(montoFinal)}</span>
                    </div>
                    <div className={cn(
                      'flex justify-between items-baseline pt-1.5 border-t',
                      saldoTrasRecibo > 0.01 ? 'border-amber-200' : 'border-emerald-200',
                    )}>
                      <span className={cn(
                        'text-xs font-bold uppercase tracking-wide',
                        saldoTrasRecibo > 0.01 ? 'text-amber-700' : 'text-emerald-700',
                      )}>
                        {saldoTrasRecibo > 0.01 ? 'Saldo pendiente' : 'Saldo cancelado'}
                      </span>
                      <span className={cn(
                        'text-lg font-black tabular-nums',
                        saldoTrasRecibo > 0.01 ? 'text-amber-700' : 'text-emerald-700',
                      )}>
                        {formatCurrency(saldoTrasRecibo)}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </SectionCard>
      )}

      {/* ── 6. Compromiso de saldo (solo pago parcial) ───── */}
      {!isEdit && esParcial && operacionSel && montoFinal > 0 && hayQueComprometer && (
        <SectionCard title="Compromiso de pago del saldo" icon={Calendar}>
          <div className="space-y-3">
            <div className="p-3 bg-amber-50 rounded-xl border border-amber-100 text-xs text-amber-800">
              <p className="font-semibold mb-0.5">Pago parcial</p>
              <p>
                Saldo a comprometer:{' '}
                <strong className="text-amber-700">{formatCurrency(saldoTrasRecibo)}</strong>
              </p>
            </div>

            <label className="flex items-center gap-2.5 cursor-pointer">
              <input type="checkbox"
                checked={crearCompromiso}
                onChange={e => setCrearCompromiso(e.target.checked)}
                className="w-4 h-4 text-emerald-600 rounded border-gray-400 focus:ring-emerald-500"
              />
              <span className="text-sm text-gray-700">Registrar compromiso de cancelación del saldo</span>
            </label>

            {crearCompromiso && (
              <div className="space-y-3">
                {/* La fecha es el dato que hay que acordar con el cliente en el
                    mostrador, así que va destacada y no como un input más. */}
                <div className={cn(
                  'rounded-xl border-2 p-3',
                  compromisoFecha ? 'border-amber-300 bg-amber-50/60' : 'border-red-300 bg-red-50/60',
                )}>
                  <label className="text-[11px] font-bold uppercase tracking-wide text-gray-700 flex items-center gap-1.5 mb-2">
                    <Calendar size={13} /> ¿Cuándo cancela el saldo? *
                  </label>
                  <input type="date"
                    value={compromisoFecha}
                    onChange={e => setCompromisoFecha(e.target.value)}
                    min={fecha}
                    className="w-full px-3 py-2.5 border border-gray-300 rounded-lg text-base font-semibold bg-white focus:outline-none focus:ring-2 focus:ring-amber-400"
                  />
                  <div className="flex flex-wrap gap-1.5 mt-2">
                    {[7, 15, 30, 60].map(d => (
                      <button key={d} type="button" onClick={() => setCompromisoFecha(fechaEnDias(d))}
                        className={cn(
                          'px-2.5 h-8 rounded-lg text-xs font-semibold border transition-colors',
                          compromisoFecha === fechaEnDias(d)
                            ? 'bg-amber-500 text-white border-amber-500'
                            : 'bg-white text-gray-600 border-gray-200 hover:border-amber-300',
                        )}>
                        {d} días
                      </button>
                    ))}
                  </div>
                  {compromisoFecha ? (
                    <p className="text-sm text-amber-900 mt-2.5 leading-snug">
                      Se compromete a pagar{' '}
                      <strong className="font-black">{formatCurrency(saldoTrasRecibo)}</strong>
                      {' '}el{' '}
                      <strong className="font-black">
                        {new Date(compromisoFecha + 'T12:00:00').toLocaleDateString('es-AR', {
                          weekday: 'long', day: '2-digit', month: 'long', year: 'numeric',
                        })}
                      </strong>
                      {diasHastaCompromiso !== null && diasHastaCompromiso >= 0 && (
                        <span className="text-amber-700"> (en {diasHastaCompromiso} día{diasHastaCompromiso !== 1 ? 's' : ''})</span>
                      )}
                    </p>
                  ) : (
                    <p className="text-xs text-red-600 font-medium mt-2">
                      Falta la fecha — sin esto no se puede guardar el recibo.
                    </p>
                  )}
                </div>

                <div>
                  <label className={labelCls}>Tipo</label>
                  <select value={compromisoTipo} onChange={e => setCompromisoTipo(e.target.value)} className={inputCls}>
                    <option value="cuota">Cuota / Saldo</option>
                    <option value="cheque">Cheque diferido</option>
                    <option value="efectivo_futuro">Efectivo diferido</option>
                    <option value="transferencia">Transferencia diferida</option>
                  </select>
                </div>
              </div>
            )}
          </div>
        </SectionCard>
      )}

      {/* ── 7. Concepto y observaciones ──────────────────── */}
      {operacionId && (
        <SectionCard title="Concepto y observaciones" icon={Package}>
          <div className="space-y-3">
            <div>
              <label className={labelCls}>Concepto</label>
              <input
                id="concepto-recibo"
                list="conceptos-list"
                autoComplete="off"
                value={concepto}
                onChange={e => { setConcepto(e.target.value); setConceptoManual(true); }}
                placeholder={tipoPago ? 'Seleccioná o escribí el concepto...' : 'Se completa solo al elegir pago total o parcial'}
                className={cn(inputCls, conceptoContradice && 'border-red-400 ring-2 ring-red-100')}
              />
              <datalist id="conceptos-list">
                {CONCEPTOS_PREDEFINIDOS
                  // Solo las opciones coherentes con el tipo de recibo.
                  .filter(c => tipoPago !== 'total' || !/parcial|seña|a cuenta/i.test(c))
                  .map(c => <option key={c} value={c} />)}
              </datalist>
              {conceptoContradice && (
                <div className="mt-1.5 flex items-start gap-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-2.5 py-1.5">
                  <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                  <span className="flex-1">{conceptoContradice}</span>
                  {conceptoSugerido && (
                    <button type="button" onClick={() => { setConcepto(conceptoSugerido); setConceptoManual(false); }}
                      className="shrink-0 font-bold underline hover:no-underline">
                      Usar el sugerido
                    </button>
                  )}
                </div>
              )}
              {!conceptoContradice && conceptoManual && conceptoSugerido && concepto !== conceptoSugerido && !isEdit && (
                <button type="button" onClick={() => { setConcepto(conceptoSugerido); setConceptoManual(false); }}
                  className="mt-1 text-[11px] text-blue-600 hover:underline">
                  Usar el concepto sugerido: "{conceptoSugerido}"
                </button>
              )}
            </div>
            <div>
              <label className={labelCls}>Notas internas</label>
              <textarea value={notas} onChange={e => setNotas(e.target.value)}
                rows={2} placeholder="Observaciones privadas..."
                className={cn(inputCls, 'resize-none')} />
            </div>
          </div>
        </SectionCard>
      )}

      {/* ── 8. Resumen final ──────────────────────────────── */}
      {operacionId && (
        <div className="bg-white rounded-xl border border-gray-400 shadow-lg p-5">
          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
            <div className="flex-1 min-w-0">
              <p className="text-xs text-gray-600 uppercase tracking-wide font-semibold mb-1">Total del recibo</p>
              <p className={cn('text-3xl font-bold', montoFinal > 0 ? 'text-gray-900' : 'text-gray-600')}>
                {montoFinal > 0
                  ? `$ ${montoFinal.toLocaleString('es-AR', { minimumFractionDigits: 2 })}`
                  : '$ —'
                }
              </p>
              {/* Qué tipo de recibo se va a emitir, dicho con todas las letras al lado del
                  botón de crear — es la última oportunidad de notar un "total" por error. */}
              {!tipoPago ? (
                <p className="mt-1.5 inline-flex items-center gap-1.5 text-xs font-bold text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1">
                  <AlertTriangle size={13} /> Falta elegir pago total o parcial
                </p>
              ) : tipoPago === 'total' ? (
                <p className="mt-1.5 inline-flex items-center gap-1.5 text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-2.5 py-1">
                  <Check size={13} /> PAGO TOTAL — cancela todo el saldo
                </p>
              ) : montoFinal > 0 && saldoTrasRecibo <= 0.01 ? (
                <p className="mt-1.5 inline-flex items-center gap-1.5 text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-2.5 py-1">
                  <Check size={13} /> Este pago cancela el saldo
                </p>
              ) : (
                <p className="mt-1.5 inline-flex items-center gap-1.5 text-xs font-bold text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1">
                  PAGO PARCIAL — queda saldo pendiente de {formatCurrency(saldoTrasRecibo)}
                </p>
              )}

              {/* Cuotas info */}
              {esCuotas && montoFinal > 0 && (
                <div className="mt-2 inline-flex items-center gap-1.5 bg-violet-50 border border-violet-100 rounded-lg px-3 py-1.5">
                  <span className="text-xs text-violet-700 font-semibold">
                    3 cuotas sin interés de {formatCurrency(montoFinal / 3)}
                  </span>
                </div>
              )}

              {/* Bonificación info */}
              {descuentoMonto > 0 && aplicaBonificacion && montoFinal > 0 && (
                <p className="text-xs text-violet-600 mt-1.5 font-medium">
                  Bonificación {fmtPct(pctEfectivo)}% aplicada
                  {` · ahorro ${formatCurrency(descuentoMonto)}`}
                </p>
              )}

              {/* Saldo tras recibo */}
              {tipoPago === 'parcial' && montoFinal > 0 && (
                <p className="text-xs text-gray-600 mt-1">
                  Saldo pendiente:{' '}
                  <span className={cn('font-semibold', saldoTrasRecibo <= 0 ? 'text-emerald-600' : 'text-amber-600')}>
                    {formatCurrency(saldoTrasRecibo)}
                  </span>
                </p>
              )}
            </div>

            <div className="flex flex-col-reverse sm:flex-col gap-2 shrink-0">
              <button onClick={() => navigate('/recibos')}
                className="px-4 py-2.5 border border-gray-200 rounded-lg text-sm text-gray-600 hover:bg-gray-50">
                Cancelar
              </button>
              <button onClick={handleSave} disabled={saving}
                className="flex items-center gap-2 px-6 py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white rounded-lg text-sm font-semibold shadow-md">
                {saving ? <RefreshCw size={15} className="animate-spin" /> : <Save size={15} />}
                {saving ? 'Guardando...' : isEdit ? 'Guardar cambios' : 'Crear recibo'}
              </button>
            </div>
          </div>
        </div>
      )}

      {savedId && (
        <PDFDialog
          title="Recibo creado"
          subtitle="¿Querés generar el PDF ahora?"
          pdfUrl={`/imprimir/recibo/${savedId}`}
          onClose={() => { setSavedId(null); navigate('/recibos'); }}
          onNavigate={() => navigate('/recibos')}
          navigateLabel="Ir a recibos"
          entityEndpoint={`/recibos/${savedId}`}
          adjuntaPdf
          clienteNombre={presupuestoDetalle ? (
            presupuestoDetalle.cliente.tipo_persona === 'juridica'
              ? presupuestoDetalle.cliente.razon_social ?? undefined
              : [presupuestoDetalle.cliente.apellido, presupuestoDetalle.cliente.nombre].filter(Boolean).join(' ') || undefined
          ) : undefined}
          clienteTelefono={presupuestoDetalle?.cliente.telefono ?? undefined}
          pedidoProveedorUrl={operacionId && !tienePedido ? `/compras/nueva-solicitud?operacion_id=${operacionId}` : undefined}
        />
      )}
    </div>
  );
}
