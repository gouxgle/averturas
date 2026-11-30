import { useState, useEffect } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft, Plus, Trash2, Save, Truck, Package,
  MapPin, Hash, RefreshCw, Search, X as XIcon,
  CheckSquare, Square, Download, ChevronDown, CalendarClock, PenLine, AlertTriangle
} from 'lucide-react';
import { textoFaltante, type FaltanteStock } from '@/lib/stockFaltante';
import { api } from '@/lib/api';
import { cn, fechaDiaAR } from '@/lib/utils';
import { toast } from 'sonner';
import { toastApiError, CAMPO_LABELS } from '@/lib/apiError';
import { MontoInput } from '@/components/MontoInput';
import { PDFDialog } from '@/components/PDFDialog';
import { ModalProgramarEntrega } from '@/components/remitos/ModalProgramarEntrega';
import { EntregaEnSitio, type DatosEntrega } from '@/components/remitos/EntregaEnSitio';
import { BadgeProveedor } from '@/components/BadgeProveedor';
import { scrollContenidoArriba } from '@/lib/scroll';

// ── Tipos ─────────────────────────────────────────────────────
interface Operacion {
  id: string;
  numero: string;
  estado: string;
  precio_total: number;
  cobrado_total?: number;
}

interface OpItem {
  id: string;
  producto_id: string | null;
  descripcion: string;
  cantidad: number;
  precio_unitario: number;
  medida_ancho: number | null;
  medida_alto: number | null;
  covered_by?: { pedido_id: string; pedido_numero: string } | null;
  /** Cuánto de este ítem ya salió en OTROS remitos no cancelados — para no
   *  volver a ofrecer la cantidad completa en una segunda entrega parcial. */
  cantidad_entregada?: number;
}

interface Cliente {
  id: string;
  nombre: string | null;
  apellido: string | null;
  razon_social: string | null;
  tipo_persona: string;
  telefono: string | null;
  direccion: string | null;
  localidad: string | null;
}

interface ListoParaEnviar {
  id: string;
  numero: string;
  precio_total: number;
  cobrado_total: number;
  pedidos_recibidos: number;
  cliente: Cliente;
}

interface Producto {
  id: string;
  nombre: string;
  codigo: string | null;
  tipo: string;
  precio_base: number | null;
  stock_actual?: number;
  proveedor?: { id: string; nombre: string; color: string | null } | null;
}

interface RemitoItem {
  producto_id: string;
  /** Ítem del presupuesto que este renglón entrega. Sin esto el sistema no puede
   *  saber qué se entregó y qué queda pendiente en una entrega parcial. */
  operacion_item_id?: string | null;
  descripcion: string;
  cantidad: number;
  precio_unitario: string;
  estado_producto: 'nuevo' | 'bueno' | 'con_detalles';
  notas_item: string;
}

interface RemitoDetalle {
  id: string;
  numero: string;
  estado: string;
  cliente_id: string;
  operacion_id: string | null;
  medio_envio: string;
  transportista: string | null;
  nro_seguimiento: string | null;
  direccion_entrega: string | null;
  fecha_emision: string;
  fecha_entrega_est: string | null;
  hora_entrega_est: string | null;
  notas: string | null;
  items: (RemitoItem & { id: string; producto: Producto | null })[];
  cliente: Cliente;
}

// ── Constantes ────────────────────────────────────────────────
const MEDIOS_ENVIO = [
  { value: 'retiro_local',    label: 'Retiro en local',    icon: '🏪' },
  { value: 'encomienda',      label: 'Encomienda',         icon: '📦' },
  { value: 'flete_propio',    label: 'Flete propio',       icon: '🚚' },
  { value: 'flete_tercero',   label: 'Flete tercerizado',  icon: '🚛' },
  { value: 'correo_argentino',label: 'Correo Argentino',   icon: '✉️' },
  { value: 'otro',            label: 'Otro',               icon: '📋' },
] as const;

const ESTADOS_PRODUCTO = [
  { value: 'nuevo',        label: 'Nuevo',        color: 'text-emerald-600 bg-emerald-50 border-emerald-200' },
  { value: 'bueno',        label: 'Bueno',        color: 'text-blue-600 bg-blue-50 border-blue-200' },
  { value: 'con_detalles', label: 'C/ detalles',  color: 'text-amber-600 bg-amber-50 border-amber-200' },
] as const;

function emptyItem(): RemitoItem {
  return { producto_id: '', operacion_item_id: null, descripcion: '', cantidad: 1, precio_unitario: '', estado_producto: 'nuevo', notas_item: '' };
}

function clienteLabel(c: Cliente) {
  return c.tipo_persona === 'juridica'
    ? c.razon_social ?? ''
    : `${c.apellido ?? ''} ${c.nombre ?? ''}`.trim();
}

// ── Componente ────────────────────────────────────────────────
export function NuevoRemito() {
  const { user } = useAuth();
  const esAdmin = user?.rol === 'admin'; // cargar ingreso = POST /stock/ajustar (solo admin)
  const navigate     = useNavigate();
  const { id }       = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const isEdit       = Boolean(id);
  // Al editar: cuánto de cada ítem del presupuesto tiene este mismo remito. No cuenta como "ya está en otro remito".
  const [propioPorItem, setPropioPorItem] = useState<Map<string, number>>(new Map());
  // La operación de este remito, aunque no figure en la lista (ya cubierta por este mismo remito).
  const [opActual, setOpActual] = useState<Operacion | null>(null);
  const cubiertoEnOtros = (it: OpItem) => Math.max(0, (it.cantidad_entregada ?? 0) - (propioPorItem.get(it.id) ?? 0));

  const [saving, setSaving]         = useState(false);
  const [savedId, setSavedId]       = useState<string | null>(null);
  const [clientes, setClientes]     = useState<Cliente[]>([]);
  const [productos, setProductos]   = useState<Producto[]>([]);
  const [operaciones, setOperaciones] = useState<Operacion[]>([]);
  const [opItems, setOpItems]       = useState<OpItem[]>([]);
  const [selectedOp, setSelectedOp] = useState<Set<number>>(new Set());
  const [loadingOp, setLoadingOp]   = useState(false);
  const [saldoPendiente, setSaldoPendiente] = useState<number | null>(null);
  const [pedidosSinRecibir, setPedidosSinRecibir] = useState<Array<{ numero: string; proveedor: { nombre: string }; estado: string }>>([]);
  const [listosParaEnviar, setListosParaEnviar] = useState<ListoParaEnviar[]>([]);
  const [showListos, setShowListos] = useState(true);

  // Campos
  const [clienteId, setClienteId]         = useState(searchParams.get('cliente_id') ?? '');
  const [clienteSearch, setClienteSearch] = useState('');
  const [showClienteList, setShowClienteList] = useState(false);
  const [operacionId, setOperacionId]     = useState(searchParams.get('operacion_id') ?? '');
  const [medioEnvio, setMedioEnvio]       = useState<string>('retiro_local');
  const [transportista, setTransportista] = useState('');
  const [nroSeguimiento, setNroSeguimiento] = useState('');
  const [direccionEntrega, setDireccionEntrega] = useState('');
  const [fechaEmision, setFechaEmision]   = useState(fechaDiaAR(new Date()));
  const [fechaEntregaEst, setFechaEntregaEst] = useState('');
  const [horaEntregaEst, setHoraEntregaEst] = useState('');
  const [notas, setNotas]                 = useState('');
  const [showProgramar, setShowProgramar] = useState(false);
  const [entregaNueva, setEntregaNueva]   = useState(false);
  const [savedEntregado, setSavedEntregado] = useState(false);
  const [items, setItems]                 = useState<RemitoItem[]>([emptyItem()]);
  // búsqueda de producto por posición de ítem
  const [prodSearch, setProdSearch]       = useState<string[]>(['']);
  const [prodOpen, setProdOpen]           = useState<boolean[]>([false]);

  const clienteSeleccionado = clientes.find(c => c.id === clienteId);
  const clientesFiltrados = clientes.filter(c => {
    const q = clienteSearch.toLowerCase().trim();
    if (!q) return true;
    const words = q.split(/\s+/);
    const haystack = [c.nombre, c.apellido, c.razon_social, c.telefono]
      .filter(Boolean).join(' ').toLowerCase();
    return words.every(w => haystack.includes(w));
  });

  useEffect(() => {
    api.get<Cliente[]>('/clientes').then(setClientes).catch(() => {});
    api.get<Producto[]>('/catalogo/productos').then(setProductos).catch(() => {});
    if (!isEdit) {
      api.get<ListoParaEnviar[]>('/remitos/listos-para-enviar').then(setListosParaEnviar).catch(() => {});
    }
  }, [isEdit]);

  // operacion_id fijo desde URL (navegando desde Pedidos)
  const operacionFromUrl = searchParams.get('operacion_id') ?? '';

  // Al cambiar cliente → cargar sus operaciones aprobadas/en producción/listas
  useEffect(() => {
    if (!clienteId) {
      setOperaciones([]);
      // No limpiar operacionId si vino pre-cargado por URL (desde Pedidos)
      if (!operacionFromUrl) setOperacionId('');
      setOpItems([]); setSelectedOp(new Set());
      return;
    }
    api.get<Operacion[]>(
      `/operaciones?cliente_id=${clienteId}&estados=aprobado,en_produccion,listo,instalado&sin_remito=1`
    ).then(setOperaciones).catch(() => setOperaciones([]));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clienteId]);

  // Al cambiar operación → cargar sus ítems + verificar saldo + pedidos pendientes
  useEffect(() => {
    if (!operacionId) {
      setOpItems([]); setSelectedOp(new Set());
      setSaldoPendiente(null); setPedidosSinRecibir([]);
      return;
    }
    setLoadingOp(true);
    Promise.all([
      api.get<{ id: string; numero: string; estado: string; items: OpItem[]; precio_total: number; cobrado_total: number; total_descuentos: number; saldo?: number; forma_envio?: string }>(`/operaciones/${operacionId}`),
      api.get<Array<{ id: string; numero: string; estado: string; proveedor: { nombre: string } }>>(`/pedidos?operacion_id=${operacionId}`),
    ]).then(([op, peds]) => {
      const itemsOp = op.items ?? [];
      setOpItems(itemsOp);
      setOpActual({ id: op.id, numero: op.numero, estado: op.estado, precio_total: op.precio_total });
      // No preseleccionar lo que ya salió en otro remito — si no, la segunda
      // entrega parcial vuelve a ofrecer la cantidad completa por defecto.
      setSelectedOp(new Set(
        itemsOp.flatMap((it, i) => cubiertoEnOtros(it) < it.cantidad ? [i] : [])
      ));
      // `saldo` viene de la vista operacion_cobranza y ya descuenta lo devuelto
      const saldo = op.saldo != null ? Number(op.saldo) : Number(op.precio_total) - Number(op.cobrado_total ?? 0) - Number(op.total_descuentos ?? 0);
      setSaldoPendiente(saldo > 0.01 ? saldo : null);
      const sinRecibir = peds.filter(p => p.estado !== 'cancelado' && p.estado !== 'recibido');
      setPedidosSinRecibir(sinRecibir);
      // Auto-set medio_envio según forma_envio del presupuesto (solo al crear, no editar)
      if (!isEdit && op.forma_envio) {
        const map: Record<string, string> = {
          retiro_local:     'retiro_local',
          envio_bonificado: 'flete_propio',
          envio_destino:    'flete_propio',
          envio_empresa:    'flete_tercero',
        };
        setMedioEnvio(map[op.forma_envio] ?? 'retiro_local');
      }
    }).catch(() => { setOpItems([]); setSaldoPendiente(null); setPedidosSinRecibir([]); })
      .finally(() => setLoadingOp(false));
  }, [operacionId]);

  // Cargar datos en modo edición
  useEffect(() => {
    if (!isEdit || !id) return;
    api.get<RemitoDetalle>(`/remitos/${id}`).then(r => {
      // Los links llegan acá en cualquier estado, pero solo el borrador se edita: mejor avisar antes de cargar
      // todo que rechazarlo recién al guardar. En la lista se lo ve y se entrega.
      if (r.estado !== 'borrador') {
        toast.info(`El remito ${r.numero} ya no está en borrador: no se puede editar`);
        navigate(`/remitos?q=${encodeURIComponent(r.numero)}`, { replace: true });
        return;
      }
      const propio = new Map<string, number>();
      r.items.forEach(it => {
        if (it.operacion_item_id) propio.set(it.operacion_item_id, (propio.get(it.operacion_item_id) ?? 0) + it.cantidad);
      });
      setPropioPorItem(propio);
      setClienteId(r.cliente_id);
      setClienteSearch('');
      setOperacionId(r.operacion_id ?? '');
      setMedioEnvio(r.medio_envio);
      setTransportista(r.transportista ?? '');
      setNroSeguimiento(r.nro_seguimiento ?? '');
      setDireccionEntrega(r.direccion_entrega ?? '');
      setFechaEmision(r.fecha_emision.split('T')[0]);
      setFechaEntregaEst(r.fecha_entrega_est?.split('T')[0] ?? '');
      setHoraEntregaEst(r.hora_entrega_est?.slice(0, 5) ?? '');
      setNotas(r.notas ?? '');
      const mappedItems = r.items.map(it => ({
        producto_id:     it.producto_id,
        operacion_item_id: it.operacion_item_id ?? null,
        descripcion:     it.descripcion,
        cantidad:        it.cantidad,
        precio_unitario: it.precio_unitario != null ? String(it.precio_unitario) : '',
        estado_producto: it.estado_producto,
        notas_item:      it.notas_item ?? '',
      }));
      setItems(mappedItems);
      setProdSearch(r.items.map(it => it.producto?.nombre ?? ''));
      setProdOpen(r.items.map(() => false));
    }).catch(() => { toast.error('Error al cargar remito'); navigate('/remitos'); });
  }, [id, isEdit, navigate]);

  function importarItemsOp() {
    const seleccionados = opItems.filter((_, i) => selectedOp.has(i));
    if (!seleccionados.length) { toast.error('Seleccioná al menos un ítem'); return; }
    const nuevos: RemitoItem[] = seleccionados.map(it => {
      const med = it.medida_ancho && it.medida_alto
        ? ` (${it.medida_ancho}×${it.medida_alto}m)` : '';
      // Si ya salió parte en otro remito, importar solo lo que falta — si no,
      // una segunda entrega parcial vuelve a ofrecer la cantidad completa y el
      // backend termina rechazándolo por sobre-entrega.
      const pendiente = Math.max(1, it.cantidad - cubiertoEnOtros(it));
      return {
        // Se conservan las dos referencias del ítem original: el producto (sin él
        // la emisión no descuenta stock) y el ítem del presupuesto (sin él no se
        // puede calcular lo que queda pendiente de entregar).
        producto_id:    it.producto_id ?? '',
        operacion_item_id: it.id,
        descripcion:    it.descripcion + med,
        cantidad:       pendiente,
        precio_unitario: String(it.precio_unitario || ''),
        estado_producto: 'nuevo',
        notas_item:     '',
      };
    });
    setItems(nuevos);
    setProdSearch(nuevos.map(() => ''));
    setProdOpen(nuevos.map(() => false));
    toast.success(`${nuevos.length} ítem${nuevos.length > 1 ? 's' : ''} importado${nuevos.length > 1 ? 's' : ''}`);
  }

  function updateItem(i: number, field: keyof RemitoItem, value: unknown) {
    setItems(prev => prev.map((item, idx) => idx === i ? { ...item, [field]: value } : item));
  }

  function seleccionarProducto(i: number, productoId: string) {
    if (!productoId) {
      setItems(prev => prev.map((item, idx) => idx !== i ? item : { ...item, producto_id: '' }));
      return;
    }
    const p = productos.find(x => x.id === productoId);
    setItems(prev => prev.map((item, idx) => idx !== i ? item : {
      ...item,
      producto_id:     productoId,
      descripcion:     item.descripcion || p?.nombre || '',
      precio_unitario: item.precio_unitario || String(p?.precio_base ?? ''),
    }));
  }

  function addItem() {
    setItems(prev => [...prev, emptyItem()]);
    setProdSearch(prev => [...prev, '']);
    setProdOpen(prev => [...prev, false]);
  }
  function removeItem(i: number) {
    setItems(prev => prev.filter((_, idx) => idx !== i));
    setProdSearch(prev => prev.filter((_, idx) => idx !== i));
    setProdOpen(prev => prev.filter((_, idx) => idx !== i));
  }
  function setProdSearchAt(i: number, v: string) {
    setProdSearch(prev => prev.map((s, idx) => idx === i ? v : s));
  }
  function setProdOpenAt(i: number, v: boolean) {
    setProdOpen(prev => prev.map((s, idx) => idx === i ? v : s));
  }

  const precioTotal = items.reduce((s, it) => {
    const p = parseFloat(it.precio_unitario) || 0;
    return s + p * it.cantidad;
  }, 0);

  const itemsValidos = items.filter(it => it.descripcion.trim());

  function validar() {
    if (!clienteId) { toast.error('Seleccioná un cliente'); return false; }
    if (!medioEnvio) { toast.error('Seleccioná medio de envío'); return false; }
    if (!itemsValidos.length) { toast.error('Agregá al menos un ítem'); return false; }
    return true;
  }

  function armarBody() {
    return {
        cliente_id:       clienteId,
        operacion_id:     operacionId  || null,
        medio_envio:      medioEnvio,
        transportista:    transportista    || null,
        nro_seguimiento:  nroSeguimiento  || null,
        direccion_entrega:direccionEntrega || null,
        fecha_emision:    fechaEmision,
        fecha_entrega_est:fechaEntregaEst || null,
        notas:            notas            || null,
        items: itemsValidos.map(it => ({
          ...it,
          precio_unitario: it.precio_unitario ? parseFloat(it.precio_unitario) : null,
        })),
      };
  }

  function errorAlGuardar(e: unknown) {
    toastApiError(e, {
      fallback: 'Error al guardar',
      labelCampo: campo => CAMPO_LABELS[campo] ?? campo,
      labelItem: idx => {
        const it = itemsValidos[idx];
        return `Ítem ${idx + 1}${it?.descripcion ? ` (${it.descripcion})` : ''}`;
      },
    });
  }

  // "Crear y entregar ahora" (en el lugar): el remito se crea, emite y entrega en una
  // sola llamada — si algo falla (stock, validación) no queda nada creado.
  async function crearYEntregar(entrega: DatosEntrega) {
    try {
      const nuevo = await api.post<{ id: string }>('/remitos', { ...armarBody(), entrega });
      toast.success(entrega.firma_url ? 'Remito creado, entregado y firmado' : 'Remito creado y entregado sin firma');
      setEntregaNueva(false);
      setSavedEntregado(true);
      setSavedId(nuevo.id);
    } catch (e) {
      // Queda abierto con la firma ya tomada: se corrige (p. ej. stock) y se reintenta.
      errorAlGuardar(e);
    }
  }

  async function handleSave() {
    if (!validar()) return;

    setSaving(true);
    try {
      const body = armarBody();

      if (isEdit) {
        await api.put(`/remitos/${id}`, body);
        toast.success('Remito actualizado');
      } else {
        const nuevo = await api.post<{ id: string }>('/remitos', body);
        toast.success('Remito creado');
        setSavedId(nuevo.id);
        return;
      }
      navigate('/remitos');
    } catch (e) {
      errorAlGuardar(e);
    } finally {
      setSaving(false);
    }
  }

  // ── Stock: avisar al armar el remito, no recién al entregar en la casa del cliente ──
  // Mismo cálculo que la emisión (POST /remitos/verificar-stock). Se sugiere cargar el ingreso; si no se
  // carga, al entregar se puede "Entregar igual" y queda un recordatorio para revisar el stock.
  const [faltantes, setFaltantes] = useState<FaltanteStock[]>([]);
  const [verifStock, setVerifStock] = useState(0);
  const [cargandoIngreso, setCargandoIngreso] = useState<string | null>(null);
  const renglonesConProducto = items.filter(it => it.producto_id).map(it => ({ producto_id: it.producto_id, cantidad: it.cantidad || 1 }));
  const claveStock = JSON.stringify([operacionId, renglonesConProducto]);
  useEffect(() => {
    if (!renglonesConProducto.length) { setFaltantes([]); return; }
    const t = setTimeout(() => {
      api.post<{ faltantes: FaltanteStock[] }>('/remitos/verificar-stock', { operacion_id: operacionId || null, items: renglonesConProducto })
        .then(r => setFaltantes(r.faltantes)).catch(() => setFaltantes([]));
    }, 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [claveStock, verifStock]);

  async function cargarIngreso(f: FaltanteStock) {
    setCargandoIngreso(f.producto_id);
    try {
      const cliente = clienteSeleccionado ? clienteLabel(clienteSeleccionado) : 'un cliente';
      await api.post('/stock/ajustar', {
        producto_id: f.producto_id,
        cantidad: f.pedido - f.disponible,
        motivo: 'Ingreso cargado al armar un remito',
        notas: `Faltaba stock registrado para el remito de ${cliente}`,
      });
      toast.success(`Stock cargado: ${f.nombre}`);
      setVerifStock(n => n + 1);
    } catch (e) {
      toastApiError(e, { fallback: 'No se pudo cargar el ingreso' });
    } finally {
      setCargandoIngreso(null);
    }
  }

  const necesitaTransportista = ['encomienda','flete_propio','flete_tercero','correo_argentino'].includes(medioEnvio);

  function seleccionarListoParaEnviar(listo: ListoParaEnviar) {
    setClienteId(listo.cliente.id);
    setClienteSearch('');
    setOperacionId(listo.id);
    if (!direccionEntrega) {
      const dir = [listo.cliente.direccion, listo.cliente.localidad].filter(Boolean).join(', ');
      if (dir) setDireccionEntrega(dir);
    }
    setShowListos(false);
    scrollContenidoArriba('smooth');
  }

  return (
    <div className="p-3 pb-24 sm:p-4 lg:p-6 max-w-4xl mx-auto" data-section="remitos">
      {/* Header */}
      <div className="flex items-center gap-3 mb-6">
        <button onClick={() => navigate('/remitos')}
          className="p-2 hover:bg-gray-100 rounded-xl text-gray-600">
          <ArrowLeft size={18} />
        </button>
        <div className="flex items-center gap-3 flex-1">
          <div className="w-10 h-10 rounded-xl bg-teal-100 flex items-center justify-center">
            <Truck size={20} className="text-teal-600" />
          </div>
          <div>
            <h1 className="text-xl font-bold text-gray-900">
              {isEdit ? 'Editar remito' : 'Nuevo remito'}
            </h1>
            <p className="text-sm text-gray-600">Solo borradores editables</p>
          </div>
        </div>
        <button onClick={handleSave} disabled={saving}
          className="hidden sm:flex items-center gap-2 px-5 py-2.5 bg-teal-600 hover:bg-teal-700 text-white rounded-xl text-sm font-semibold disabled:opacity-60">
          {saving ? <RefreshCw size={14} className="animate-spin" /> : <Save size={14} />}
          {isEdit ? 'Guardar cambios' : 'Crear remito'}
        </button>
      </div>

      {/* Listos para enviar */}
      {!isEdit && listosParaEnviar.length > 0 && (
        <div className="mb-5 bg-emerald-50 border border-emerald-200 rounded-2xl overflow-hidden">
          <button
            type="button"
            onClick={() => setShowListos(v => !v)}
            className="w-full flex items-center justify-between px-5 py-3 text-left"
          >
            <div className="flex items-center gap-2">
              <span className="w-5 h-5 rounded-full bg-emerald-500 flex items-center justify-center text-white text-[10px] font-bold">
                {listosParaEnviar.length}
              </span>
              <span className="text-sm font-semibold text-emerald-800">
                Operaciones listas para enviar
              </span>
              <span className="text-xs text-emerald-600">— pago completo + mercadería recibida</span>
            </div>
            <ChevronDown size={16} className={cn('text-emerald-600 transition-transform', showListos && 'rotate-180')} />
          </button>
          {showListos && (
            <div className="border-t border-emerald-200">
              {listosParaEnviar.map(listo => (
                <button
                  key={listo.id}
                  type="button"
                  onClick={() => seleccionarListoParaEnviar(listo)}
                  className="w-full flex items-center gap-4 px-5 py-3 hover:bg-emerald-100 transition-colors border-b border-emerald-100 last:border-0 text-left"
                >
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-emerald-800">{listo.numero}</span>
                      <span className="text-xs text-gray-600">—</span>
                      <span className="text-sm text-gray-800 font-medium truncate">
                        {listo.cliente.tipo_persona === 'juridica'
                          ? listo.cliente.razon_social
                          : `${listo.cliente.apellido ?? ''} ${listo.cliente.nombre ?? ''}`.trim()}
                      </span>
                    </div>
                    <div className="flex items-center gap-3 mt-0.5">
                      <span className="text-xs text-gray-600">
                        $ {Number(listo.precio_total).toLocaleString('es-AR', { minimumFractionDigits: 0 })}
                      </span>
                      <span className="text-[10px] bg-emerald-100 text-emerald-700 px-1.5 py-0.5 rounded font-medium">
                        {listo.pedidos_recibidos} pedido{listo.pedidos_recibidos !== 1 ? 's' : ''} recibido{listo.pedidos_recibidos !== 1 ? 's' : ''}
                      </span>
                    </div>
                  </div>
                  <span className="text-xs text-emerald-600 font-medium shrink-0">Usar →</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">

        {/* Columna izquierda — datos principales */}
        <div className="lg:col-span-2 space-y-5">

          {/* Cliente */}
          <div className="bg-white rounded-2xl border border-gray-400 shadow-lg p-5">
            <h2 className="text-sm font-semibold text-gray-700 mb-4 flex items-center gap-2">
              <span className="w-6 h-6 rounded-lg bg-teal-100 flex items-center justify-center text-xs font-bold text-teal-600">1</span>
              Cliente
            </h2>

            {clienteSeleccionado ? (
              <div className="flex items-center gap-3 p-3 bg-teal-50 rounded-xl border border-teal-200">
                <div className="w-9 h-9 rounded-lg bg-teal-600 flex items-center justify-center text-white font-bold text-sm">
                  {clienteLabel(clienteSeleccionado).charAt(0).toUpperCase()}
                </div>
                <div className="flex-1">
                  <p className="font-semibold text-gray-900 text-sm">{clienteLabel(clienteSeleccionado)}</p>
                  {clienteSeleccionado.telefono && (
                    <p className="text-xs text-gray-600">{clienteSeleccionado.telefono}</p>
                  )}
                </div>
                <button onClick={() => { setClienteId(''); setClienteSearch(''); }}
                  className="text-xs text-teal-600 hover:underline">Cambiar</button>
              </div>
            ) : (
              <div className="relative">
                <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-600" />
                <input
                  value={clienteSearch}
                  onChange={e => { setClienteSearch(e.target.value); setShowClienteList(true); }}
                  onFocus={() => setShowClienteList(true)}
                  onBlur={() => setTimeout(() => setShowClienteList(false), 150)}
                  placeholder="Buscar cliente..."
                  className="w-full pl-9 pr-3 py-2.5 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-teal-500"
                />
                {showClienteList && clientesFiltrados.length > 0 && (
                  <div className="absolute z-20 w-full mt-1 bg-white rounded-xl border border-gray-200 shadow-lg max-h-48 overflow-y-auto">
                    {clientesFiltrados.slice(0, 8).map(cl => (
                      <button key={cl.id} onMouseDown={() => {
                        setClienteId(cl.id);
                        setShowClienteList(false);
                        setClienteSearch('');
                        // Auto-fill dirección si el campo está vacío
                        if (!direccionEntrega) {
                          const dir = [cl.direccion, cl.localidad].filter(Boolean).join(', ');
                          if (dir) setDireccionEntrega(dir);
                        }
                      }}
                        className="w-full text-left px-4 py-2.5 hover:bg-gray-50 text-sm border-b border-gray-200 last:border-0">
                        <span className="font-medium">{clienteLabel(cl)}</span>
                        {cl.telefono && <span className="text-gray-600 ml-2 text-xs">{cl.telefono}</span>}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Presupuesto vinculado */}
          {(clienteId || operacionFromUrl) && (
            <div className="bg-white rounded-2xl border border-gray-400 shadow-lg p-5">
              <h2 className="text-sm font-semibold text-gray-700 mb-3 flex items-center gap-2">
                <span className="w-6 h-6 rounded-lg bg-teal-100 flex items-center justify-center text-xs font-bold text-teal-600">2</span>
                Presupuesto vinculado
              </h2>

              {operaciones.length === 0 && !operacionFromUrl && !operacionId ? (
                <p className="text-xs text-gray-600 italic">No hay presupuestos aprobados para este cliente</p>
              ) : (
                <>
                  {/* Cuando viene de Pedidos: operación fija — no dropdown */}
                  {operacionFromUrl ? (() => {
                    const opFija = operaciones.find(o => o.id === operacionFromUrl);
                    return (
                      <div className="flex items-center gap-3 px-3 py-2.5 bg-teal-50 border border-teal-200 rounded-xl mb-3">
                        <span className="text-teal-500 text-lg">🔗</span>
                        <div className="flex-1 min-w-0">
                          {opFija ? (
                            <>
                              <p className="text-sm font-bold text-teal-800">{opFija.numero}</p>
                              <p className="text-xs text-teal-600">
                                {opFija.estado} · ${Number(opFija.precio_total).toLocaleString('es-AR')}
                              </p>
                            </>
                          ) : (
                            <p className="text-sm text-teal-700 font-medium">Operación pre-seleccionada desde pedido</p>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => { window.history.pushState({}, '', '/remitos/nuevo'); setOperacionId(''); }}
                          className="text-[10px] text-teal-500 hover:text-teal-700 underline shrink-0"
                        >
                          Cambiar
                        </button>
                      </div>
                    );
                  })() : (
                  <select
                    value={operacionId}
                    onChange={e => setOperacionId(e.target.value)}
                    className="w-full px-3 py-2 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-teal-500 mb-3"
                  >
                    <option value="">— Sin vincular —</option>
                    {opActual && !operaciones.some(op => op.id === opActual.id) && (
                      <option value={opActual.id}>
                        {opActual.numero} · {opActual.estado} · ${Number(opActual.precio_total).toLocaleString('es-AR')}
                      </option>
                    )}
                    {operaciones.map(op => (
                      <option key={op.id} value={op.id}>
                        {op.numero} · {op.estado} · ${Number(op.precio_total).toLocaleString('es-AR')}
                      </option>
                    ))}
                  </select>
                  )}

                  {/* Aviso: pedidos no recibidos */}
                  {pedidosSinRecibir.length > 0 && (
                    <div className="flex items-start gap-2 p-3 bg-orange-50 border border-orange-200 rounded-xl mb-3 text-xs text-orange-800">
                      <span className="text-orange-500 mt-0.5 shrink-0">⚠</span>
                      <span>
                        {pedidosSinRecibir.length === 1
                          ? <>El pedido <strong>{pedidosSinRecibir[0].numero}</strong> ({pedidosSinRecibir[0].proveedor.nombre}) aún no fue marcado como recibido.</>
                          : <>{pedidosSinRecibir.length} pedidos al proveedor aún no fueron marcados como recibidos: {pedidosSinRecibir.map(p => p.numero).join(', ')}.</>
                        }
                        {' '}Se recomienda confirmar la recepción antes de emitir el remito. Podés continuar de todas formas.
                      </span>
                    </div>
                  )}

                  {/* Aviso: ítems sin pedido activo */}
                  {opItems.some(oi => !oi.covered_by) && pedidosSinRecibir.length === 0 && operacionId && !loadingOp && (
                    <div className="flex items-start gap-2 p-3 bg-blue-50 border border-blue-200 rounded-xl mb-3 text-xs text-blue-800">
                      <span className="text-blue-500 mt-0.5 shrink-0">ℹ</span>
                      <span>
                        {opItems.filter(oi => !oi.covered_by).length} ítem{opItems.filter(oi => !oi.covered_by).length > 1 ? 's' : ''} sin pedido activo asignado.
                        {' '}Podés emitir el remito de todas formas, pero se recomienda que todos los ítems tengan pedido confirmado.
                      </span>
                    </div>
                  )}

                  {/* Aviso saldo pendiente */}
                  {saldoPendiente !== null && (
                    <div className="flex items-start gap-2 p-3 bg-amber-50 border border-amber-200 rounded-xl mb-3 text-xs text-amber-800">
                      <span className="text-amber-500 mt-0.5">⚠</span>
                      <span>
                        Esta operación tiene <strong>saldo pendiente de ${saldoPendiente.toLocaleString('es-AR', { minimumFractionDigits: 0 })}</strong>.
                        Se recomienda cancelar el saldo antes de emitir el remito.
                        Podés continuar de todas formas.
                      </span>
                    </div>
                  )}

                  {/* Ítems del presupuesto seleccionado */}
                  {operacionId && (
                    loadingOp ? (
                      <div className="flex items-center gap-2 text-xs text-gray-600 py-3">
                        <RefreshCw size={12} className="animate-spin" /> Cargando ítems...
                      </div>
                    ) : opItems.length > 0 ? (() => {
                      const seleccionables = opItems.flatMap((it, i) =>
                        (it.cantidad - cubiertoEnOtros(it)) > 0 ? [i] : []);
                      return (
                      <div className="border border-gray-200 rounded-xl overflow-hidden">
                        {/* Header con seleccionar todos */}
                        <div className="flex items-center justify-between px-3 py-2 bg-gray-50 border-b border-gray-200">
                          <button
                            type="button"
                            onClick={() => {
                              if (selectedOp.size === seleccionables.length) {
                                setSelectedOp(new Set());
                              } else {
                                setSelectedOp(new Set(seleccionables));
                              }
                            }}
                            className="flex items-center gap-1.5 text-xs text-gray-600 hover:text-teal-600 font-medium"
                          >
                            {selectedOp.size === seleccionables.length
                              ? <CheckSquare size={13} className="text-teal-500" />
                              : <Square size={13} />
                            }
                            {selectedOp.size === seleccionables.length ? 'Deseleccionar todo' : 'Seleccionar todo'}
                          </button>
                          <span className="text-[10px] text-gray-600">{selectedOp.size} de {seleccionables.length} seleccionados</span>
                        </div>

                        {/* Lista de ítems */}
                        {opItems.map((it, i) => {
                          const entregado = cubiertoEnOtros(it);
                          const pendiente = it.cantidad - entregado;
                          const agotado = pendiente <= 0;
                          return (
                            <div
                              key={i}
                              onClick={() => {
                                if (agotado) return;
                                setSelectedOp(prev => {
                                  const next = new Set(prev);
                                  next.has(i) ? next.delete(i) : next.add(i);
                                  return next;
                                });
                              }}
                              className={`flex items-center gap-3 px-3 py-2.5 border-b border-gray-200 last:border-0 transition-colors ${
                                agotado ? 'opacity-50 cursor-not-allowed'
                                  : `cursor-pointer ${selectedOp.has(i) ? 'bg-teal-50/60' : 'hover:bg-gray-50'}`
                              }`}
                            >
                              {agotado
                                ? <CheckSquare size={14} className="text-gray-600 shrink-0" />
                                : selectedOp.has(i)
                                  ? <CheckSquare size={14} className="text-teal-500 shrink-0" />
                                  : <Square size={14} className="text-gray-600 shrink-0" />
                              }
                              <div className="flex-1 min-w-0">
                                <p className="text-xs font-medium text-gray-800 truncate">{it.descripcion}</p>
                                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                  {it.medida_ancho && it.medida_alto && (
                                    <p className="text-[10px] text-gray-600">{it.medida_ancho}×{it.medida_alto}m</p>
                                  )}
                                  {agotado ? (
                                    <span className="text-[10px] font-semibold text-emerald-600">Ya entregado ({entregado} de {it.cantidad})</span>
                                  ) : entregado > 0 ? (
                                    <span className="text-[10px] font-semibold text-amber-600">Entregado {entregado} de {it.cantidad} — pendiente {pendiente}</span>
                                  ) : null}
                                </div>
                              </div>
                              <div className="text-right shrink-0">
                                <p className="text-xs font-semibold text-gray-700">×{agotado ? it.cantidad : pendiente}</p>
                                {it.precio_unitario > 0 && (
                                  <p className="text-[10px] text-gray-600">${Number(it.precio_unitario).toLocaleString('es-AR')}</p>
                                )}
                              </div>
                            </div>
                          );
                        })}

                        {/* Botón importar */}
                        <div className="px-3 py-2.5 bg-gray-50 border-t border-gray-200 flex items-center justify-between">
                          <p className="text-[10px] text-gray-600">
                            {selectedOp.size === seleccionables.length ? 'Entrega total de lo pendiente' : `Entrega parcial (${selectedOp.size} ítem${selectedOp.size !== 1 ? 's' : ''})`}
                          </p>
                          <button
                            type="button"
                            onClick={importarItemsOp}
                            disabled={selectedOp.size === 0}
                            className="flex items-center gap-1.5 px-3 py-1.5 bg-teal-600 hover:bg-teal-700 disabled:opacity-40 text-white rounded-lg text-xs font-semibold"
                          >
                            <Download size={11} /> Importar ítems
                          </button>
                        </div>
                      </div>
                      );
                    })() : (
                      <p className="text-xs text-gray-600 italic">El presupuesto no tiene ítems</p>
                    )
                  )}
                </>
              )}
            </div>
          )}

          {/* Aviso de stock: antes de salir, no en la puerta del cliente */}
          {faltantes.length > 0 && (
            <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4" data-testid="aviso-sin-stock">
              <p className="flex items-center gap-2 text-sm font-semibold text-amber-900">
                <AlertTriangle size={16} className="shrink-0" /> Hay productos sin stock registrado
              </p>
              <p className="text-xs text-amber-800 mt-1">
                Si la mercadería está, cargá el ingreso ahora así la entrega no se traba. Si no, al entregar vas a poder
                hacerlo igual y quedará un recordatorio para revisar el stock.
              </p>
              <ul className="mt-3 space-y-2">
                {faltantes.map(f => (
                  <li key={f.producto_id}
                    className="flex flex-col sm:flex-row sm:items-center gap-2 bg-white rounded-xl border border-amber-200 px-3 py-2">
                    <span className="text-sm text-gray-800 flex-1 min-w-0">{textoFaltante(f)}</span>
                    {esAdmin && <button type="button" onClick={() => cargarIngreso(f)} disabled={cargandoIngreso === f.producto_id}
                      className="shrink-0 inline-flex items-center justify-center gap-1.5 h-9 px-3 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold disabled:opacity-60">
                      {cargandoIngreso === f.producto_id ? <RefreshCw size={12} className="animate-spin" /> : <Plus size={12} />}
                      Cargar ingreso de {f.pedido - f.disponible}
                    </button>}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Ítems */}
          <div className="bg-white rounded-2xl border border-gray-400 shadow-lg p-5">
            <h2 className="text-sm font-semibold text-gray-700 mb-4 flex items-center gap-2">
              <span className="w-6 h-6 rounded-lg bg-teal-100 flex items-center justify-center text-xs font-bold text-teal-600">
                {clienteId ? '3' : '2'}
              </span>
              Ítems del remito
            </h2>

            <div className="space-y-3">
              {items.map((item, i) => (
                <div key={i} className="p-3 bg-gray-100 rounded-xl border border-gray-400">
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 mb-2">
                    {/* Selector producto con búsqueda */}
                    <div className="sm:col-span-5">
                      <label className="block text-[10px] font-medium text-gray-600 mb-1">Producto</label>
                      {item.producto_id ? (
                        <div className="flex items-center gap-1 px-2 py-1.5 bg-teal-50 border border-teal-200 rounded-lg">
                          <span className="text-xs text-teal-800 flex-1 truncate">
                            {productos.find(p => p.id === item.producto_id)?.nombre ?? '—'}
                          </span>
                          <button
                            type="button"
                            onClick={() => { seleccionarProducto(i, ''); setProdSearchAt(i, ''); }}
                            className="text-teal-400 hover:text-teal-600 flex-shrink-0">
                            <XIcon size={10} />
                          </button>
                        </div>
                      ) : (
                        <div className="relative">
                          <Search size={10} className="absolute left-2 top-1/2 -translate-y-1/2 text-gray-600" />
                          <input
                            value={prodSearch[i] ?? ''}
                            onChange={e => { setProdSearchAt(i, e.target.value); setProdOpenAt(i, true); }}
                            onFocus={() => setProdOpenAt(i, true)}
                            onBlur={() => setTimeout(() => setProdOpenAt(i, false), 150)}
                            placeholder="Buscar producto..."
                            className="w-full pl-6 pr-2 py-1.5 border border-gray-200 rounded-lg text-base sm:text-xs focus:outline-none focus:ring-2 focus:ring-teal-500"
                          />
                          {prodOpen[i] && (
                            <div className="absolute z-30 left-0 right-0 mt-0.5 bg-white rounded-xl border border-gray-200 shadow-lg max-h-44 overflow-y-auto">
                              {productos
                                .filter(p => {
                                  const q = (prodSearch[i] ?? '').toLowerCase();
                                  return !q || p.nombre.toLowerCase().includes(q) || (p.codigo ?? '').toLowerCase().includes(q);
                                })
                                .slice(0, 10)
                                .map(p => (
                                  <button
                                    key={p.id}
                                    type="button"
                                    onMouseDown={() => {
                                      seleccionarProducto(i, p.id);
                                      setProdSearchAt(i, p.nombre);
                                      setProdOpenAt(i, false);
                                    }}
                                    className="w-full text-left px-3 py-2 hover:bg-gray-50 text-xs border-b border-gray-200 last:border-0">
                                    <span className="font-medium text-gray-800">{p.nombre}</span>
                                    {p.codigo && <span className="text-gray-600 ml-1.5">{p.codigo}</span>}
                                    <span className="text-gray-600 ml-1.5 capitalize">{p.tipo.replace('_', ' ')}</span>
                                    <BadgeProveedor proveedor={p.proveedor} size="xs" className="ml-1.5 align-middle" />
                                  </button>
                                ))}
                              {productos.filter(p => {
                                const q = (prodSearch[i] ?? '').toLowerCase();
                                return !q || p.nombre.toLowerCase().includes(q) || (p.codigo ?? '').toLowerCase().includes(q);
                              }).length === 0 && (
                                <p className="px-3 py-2 text-xs text-gray-600">Sin resultados</p>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Descripción */}
                    <div className="sm:col-span-7">
                      <label className="block text-[10px] font-medium text-gray-600 mb-1">Descripción *</label>
                      <input
                        value={item.descripcion}
                        onChange={e => updateItem(i, 'descripcion', e.target.value)}
                        placeholder="Descripción del ítem"
                        className="w-full border border-gray-200 rounded-lg px-2 py-1.5 text-base sm:text-xs focus:outline-none focus:ring-2 focus:ring-teal-500"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-12 gap-2 items-end">
                    {/* Cantidad */}
                    <div className="sm:col-span-2">
                      <label className="block text-[10px] font-medium text-gray-600 mb-1">Cant.</label>
                      <input type="number" min="1"
                        value={item.cantidad}
                        onChange={e => updateItem(i, 'cantidad', parseInt(e.target.value) || 1)}
                        className="w-full border border-gray-200 rounded-lg px-2 py-1.5 text-base sm:text-xs focus:outline-none focus:ring-2 focus:ring-teal-500 text-center"
                      />
                    </div>

                    {/* Precio */}
                    <div className="sm:col-span-3">
                      <label className="block text-[10px] font-medium text-gray-600 mb-1">Precio unit.</label>
                      <MontoInput
                        value={item.precio_unitario}
                        onChange={v => updateItem(i, 'precio_unitario', v)}
                        placeholder="0,00"
                        className="w-full border border-gray-200 rounded-lg px-2 py-1.5 text-base sm:text-xs focus:outline-none focus:ring-2 focus:ring-teal-500"
                      />
                    </div>

                    {/* Estado producto */}
                    <div className="col-span-2 sm:col-span-4">
                      <label className="block text-[10px] font-medium text-gray-600 mb-1">Estado</label>
                      <div className="flex gap-1">
                        {ESTADOS_PRODUCTO.map(ep => (
                          <button key={ep.value}
                            onClick={() => updateItem(i, 'estado_producto', ep.value)}
                            className={`flex-1 py-1 rounded-lg text-[10px] font-medium border transition-all ${
                              item.estado_producto === ep.value ? ep.color : 'border-gray-200 text-gray-600 hover:border-gray-400'
                            }`}>
                            {ep.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Notas item */}
                    <div className="sm:col-span-2">
                      <label className="block text-[10px] font-medium text-gray-600 mb-1">Notas</label>
                      <input
                        value={item.notas_item}
                        onChange={e => updateItem(i, 'notas_item', e.target.value)}
                        placeholder="—"
                        className="w-full border border-gray-200 rounded-lg px-2 py-1.5 text-base sm:text-xs focus:outline-none focus:ring-2 focus:ring-teal-500"
                      />
                    </div>

                    {/* Eliminar */}
                    <div className="col-span-1 flex justify-end">
                      <button onClick={() => removeItem(i)} disabled={items.length === 1}
                        className="p-1.5 hover:bg-red-50 text-red-400 rounded-lg disabled:opacity-30">
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <button onClick={addItem}
              className="mt-3 flex items-center gap-1.5 text-sm text-teal-600 hover:text-teal-700 font-medium">
              <Plus size={14} /> Agregar ítem
            </button>

            {precioTotal > 0 && (
              <div className="mt-3 pt-3 border-t border-gray-200 flex justify-end">
                <div className="text-right">
                  <p className="text-xs text-gray-600">Total estimado</p>
                  <p className="text-lg font-bold text-gray-900">
                    $ {precioTotal.toLocaleString('es-AR', { minimumFractionDigits: 2 })}
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Columna derecha — logística */}
        <div className="space-y-4">

          {/* Medio de envío */}
          <div className="bg-white rounded-2xl border border-gray-400 shadow-lg p-5">
            <h2 className="text-sm font-semibold text-gray-700 mb-3 flex items-center gap-2">
              <Truck size={14} className="text-teal-500" /> Envío
            </h2>
            <div className="space-y-1.5">
              {MEDIOS_ENVIO.map(m => (
                <button key={m.value} onClick={() => setMedioEnvio(m.value)}
                  className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-sm border transition-all ${
                    medioEnvio === m.value
                      ? 'bg-teal-50 border-teal-300 text-teal-800 font-medium'
                      : 'border-gray-200 text-gray-600 hover:border-gray-200 hover:bg-gray-50'
                  }`}>
                  <span className="text-base">{m.icon}</span>
                  {m.label}
                </button>
              ))}
            </div>

            {necesitaTransportista && (
              <div className="mt-3 space-y-2">
                <div>
                  <label className="block text-xs font-medium text-gray-600 mb-1">Transportista</label>
                  <input value={transportista} onChange={e => setTransportista(e.target.value)}
                    placeholder="Nombre empresa"
                    className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-500" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-600 mb-1 flex items-center gap-1">
                    <Hash size={11} /> N° seguimiento
                  </label>
                  <input value={nroSeguimiento} onChange={e => setNroSeguimiento(e.target.value)}
                    placeholder="Tracking code"
                    className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-500" />
                </div>
              </div>
            )}
          </div>

          {/* Fechas y dirección */}
          <div className="bg-white rounded-2xl border border-gray-400 shadow-lg p-5 space-y-3">
            <h2 className="text-sm font-semibold text-gray-700 flex items-center gap-2">
              <Package size={14} className="text-teal-500" /> Detalles
            </h2>

            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">Fecha de emisión</label>
              <input type="date" value={fechaEmision} onChange={e => setFechaEmision(e.target.value)}
                className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-500" />
            </div>

            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">Entrega estimada</label>
              <input type="date" value={fechaEntregaEst} onChange={e => setFechaEntregaEst(e.target.value)}
                className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-500" />
              {isEdit && id && (
                <button type="button" onClick={() => setShowProgramar(true)}
                  className="mt-1.5 flex items-center gap-1 text-xs font-semibold text-blue-600 hover:text-blue-700">
                  <CalendarClock size={12} />
                  {horaEntregaEst ? `Programada a las ${horaEntregaEst}hs — reprogramar` : 'Programar horario y recordatorios'}
                </button>
              )}
            </div>

            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1 flex items-center gap-1">
                <MapPin size={11} /> Dirección de entrega
              </label>
              <textarea value={direccionEntrega} onChange={e => setDireccionEntrega(e.target.value)}
                rows={2} placeholder="Dirección completa"
                className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-500 resize-none" />
            </div>

            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">Notas internas</label>
              <textarea value={notas} onChange={e => setNotas(e.target.value)}
                rows={2} placeholder="Observaciones del remito"
                className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-teal-500 resize-none" />
            </div>
          </div>
        </div>
      </div>

      {/* Botones al pie — en el celular quedan fijos abajo (se usa en el lugar de la entrega) */}
      {/* fixed y no sticky: <main> es overflow-auto sin alto fijo y sticky no se pega.
          pl-16: el buzón de comentarios flota abajo a la izquierda. */}
      <div className="fixed sm:static inset-x-0 bottom-0 z-40 sm:z-auto mt-5 pl-16 pr-3 pt-3 sm:p-0 bg-white/95 sm:bg-transparent border-t border-gray-200 sm:border-0 shadow-[0_-4px_12px_rgba(0,0,0,0.08)] sm:shadow-none flex gap-2 sm:justify-end pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:pb-0">
        {!isEdit && (
          <button onClick={() => { if (validar()) setEntregaNueva(true); }} disabled={saving}
            data-testid="btn-crear-entregar"
            className="flex-1 sm:flex-none h-12 sm:h-auto flex items-center justify-center gap-2 px-4 sm:px-6 sm:py-3 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-sm font-bold disabled:opacity-60 shadow-md">
            <PenLine size={15} className="shrink-0" />
            <span className="sm:hidden">Entregar ahora</span>
            <span className="hidden sm:inline">Crear y entregar ahora</span>
          </button>
        )}
        <button onClick={handleSave} disabled={saving}
          className="flex-1 sm:flex-none h-12 sm:h-auto flex items-center justify-center gap-2 px-4 sm:px-6 sm:py-3 bg-teal-600 hover:bg-teal-700 text-white rounded-xl text-sm font-semibold disabled:opacity-60 shadow-md">
          {saving ? <RefreshCw size={14} className="animate-spin" /> : <Save size={14} />}
          {isEdit ? 'Guardar cambios' : 'Crear remito'}
        </button>
      </div>

      {entregaNueva && (
        <EntregaEnSitio
          resumen={{
            cliente: clienteSeleccionado ? clienteLabel(clienteSeleccionado) : '',
            direccion: direccionEntrega || null,
            items: itemsValidos.map(it => ({ descripcion: it.descripcion, cantidad: Number(it.cantidad) || 1 })),
          }}
          nombreSugerido={clienteSeleccionado && clienteSeleccionado.tipo_persona !== 'juridica'
            ? [clienteSeleccionado.nombre, clienteSeleccionado.apellido].filter(Boolean).join(' ') : ''}
          onConfirmar={crearYEntregar}
          onClose={() => setEntregaNueva(false)}
        />
      )}

      {savedId && (
        <PDFDialog
          title={savedEntregado ? 'Remito entregado' : 'Remito creado'}
          subtitle={savedEntregado ? 'Podés enviarle al cliente el remito firmado.' : '¿Querés generar el PDF ahora?'}
          pdfUrl={`/imprimir/remito/${savedId}`}
          onClose={() => { setSavedId(null); navigate('/remitos'); }}
          onNavigate={() => navigate('/remitos')}
          navigateLabel="Ir a remitos"
          entityEndpoint={`/remitos/${savedId}`}
          clienteNombre={clienteSeleccionado ? clienteLabel(clienteSeleccionado) : undefined}
          clienteTelefono={clienteSeleccionado?.telefono ?? undefined}
        />
      )}

      {showProgramar && id && (
        <ModalProgramarEntrega
          remito={{ id, fecha_entrega_est: fechaEntregaEst || null, hora_entrega_est: horaEntregaEst || null, direccion_entrega: direccionEntrega || null, notas: notas || null }}
          onClose={() => setShowProgramar(false)}
          onSuccess={(r) => {
            setFechaEntregaEst(r.fecha_entrega_est?.slice(0, 10) ?? '');
            setHoraEntregaEst(r.hora_entrega_est?.slice(0, 5) ?? '');
            setDireccionEntrega(r.direccion_entrega ?? '');
            setNotas(r.notas ?? '');
          }}
        />
      )}
    </div>
  );
}
