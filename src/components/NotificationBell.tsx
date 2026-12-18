import { useState, useEffect, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { Bell, CheckCircle2, AlertTriangle, Target, X, Truck, XCircle, CalendarClock, Banknote, Undo2, Frown, CreditCard, ShieldAlert } from 'lucide-react';
import { api } from '@/lib/api';
import { useAuth } from '@/hooks/useAuth';
import { formatCurrency } from '@/lib/utils';
import { toast } from 'sonner';
import { AccionesEntrega } from '@/components/remitos/AccionesEntrega';

interface Notif {
  tipo: 'presupuesto' | 'remito' | 'oportunidad' | 'entrega_dia_antes' | 'entrega_hora_antes' | 'compra_demorada' | 'reintegro' | 'devolucion' | 'postventa_insatisfecho' | 'pago_online' | 'vencimiento_plataforma' | 'transferencia_informada';
  titulo?: string; mensaje?: string;
  id: string; numero: string | null; precio_total: number | null;
  aprobado_online_at: string | null;
  respuesta_cliente: 'mas_tiempo' | 'consulta' | 'llamada' | 'modificar' | null;
  recepcion_estado: 'con_observaciones' | 'no_conforme' | null;
  recepcion_obs: string | null;
  detalle: string | null;
  data: {
    telefono?: string | null; direccion_entrega?: string | null;
    /** Compras demoradas: datos del proveedor y el atraso. */
    proveedor?: string | null; dias_demora?: number; estado_logistica?: string;
    /** Reintegros (solo admin): quién devolvió el dinero, cómo y por qué devolución. */
    por?: string | null; forma_pago?: string | null; devolucion_numero?: string | null;
    /** Devoluciones de un vendedor (solo admin): el cambio que se llevó, si hubo. */
    cambio?: string | null;
    /** Vencimiento de la plataforma (solo admin). */
    nombre?: string; vence_el?: string; dias_restantes?: number; nivel?: '10_dias' | '3_dias' | 'vencido';
    /** Pago online (Mercado Pago). */
    operacion_id?: string; numero?: string; monto?: number; recibo_numero?: string | null; estado?: string;
    /** Post venta: puntajes de la encuesta (1 a 5). */
    productos?: number | null; entrega?: number | null; atencion?: number | null;
    /** Presente cuando el cliente rechazó la proforma desde el link público. */
    rechazado_online_at?: string | null; comentario_rechazo?: string | null;
  } | null;
  evento_at: string;
  cliente?: { nombre: string | null; apellido: string | null; razon_social: string | null; tipo_persona: string };
}

const OPORTUNIDAD_NOTIF = { texto: 'volvió la fecha de recontacto', color: '#f0abfc', bg: 'rgba(217,70,239,0.15)' };
const ENTREGA_NOTIF = { color: '#c4b5fd', bg: 'rgba(139,92,246,0.15)' };
const RECHAZO_NOTIF = { texto: 'rechazó la proforma', color: '#fca5a5', bg: 'rgba(248,113,113,0.18)' };
const DEMORA_NOTIF = { color: '#fdba74', bg: 'rgba(249,115,22,0.18)' };
const REINTEGRO_NOTIF = { color: '#fcd34d', bg: 'rgba(251,191,36,0.18)' };
const DEVOLUCION_NOTIF = { color: '#7dd3fc', bg: 'rgba(56,189,248,0.15)' };
const PAGO_OK_NOTIF = { color: '#6ee7b7', bg: 'rgba(16,185,129,0.18)' };
const PAGO_MAL_NOTIF = { color: '#fca5a5', bg: 'rgba(248,113,113,0.18)' };
const VENC_AMBAR_NOTIF = { color: '#fcd34d', bg: 'rgba(251,191,36,0.18)' };
const VENC_ROJO_NOTIF = { color: '#fca5a5', bg: 'rgba(248,113,113,0.18)' };
const TRANSF_NOTIF = { color: '#7dd3fc', bg: 'rgba(56,189,248,0.15)' };
const POSTVENTA_NOTIF = { color: '#fda4af', bg: 'rgba(251,113,133,0.18)' };

const IR_A_NOTIF: Record<Notif['tipo'], (n: Notif) => string> = {
  remito:              () => '/remitos',
  oportunidad:         () => '/crm?foco=oportunidades',
  presupuesto:         n  => `/presupuestos?id=${n.id}`,
  entrega_dia_antes:   () => '/remitos',
  entrega_hora_antes:  () => '/remitos',
  compra_demorada:     n  => `/compras?tab=ordenes&oc=${n.id}`,
  reintegro:           () => '/devoluciones?tab=reintegros',
  devolucion:          () => '/devoluciones',
  postventa_insatisfecho: () => '/postventa?tab=respondidos',
  vencimiento_plataforma: () => '/',
  pago_online:         n  => `/presupuestos?id=${n.data?.operacion_id ?? n.id}`,
  transferencia_informada: () => '/recibos?tab=verificar',
};

const RESP_NOTIF: Record<string, { texto: string; color: string; bg: string }> = {
  mas_tiempo: { texto: 'pidió más tiempo',        color: '#7dd3fc', bg: 'rgba(56,189,248,0.15)' },
  consulta:   { texto: 'hizo una consulta',       color: '#67e8f9', bg: 'rgba(34,211,238,0.15)' },
  llamada:    { texto: 'pidió que lo llamen',     color: '#86efac', bg: 'rgba(34,197,94,0.15)' },
  modificar:  { texto: 'pidió modificar la propuesta', color: '#c4b5fd', bg: 'rgba(139,92,246,0.15)' },
};

const REMITO_NOTIF: Record<string, { texto: string; color: string; bg: string }> = {
  con_observaciones: { texto: 'recibió el remito con observaciones', color: '#fcd34d', bg: 'rgba(251,191,36,0.15)' },
  no_conforme:        { texto: 'rechazó la recepción del remito',     color: '#fca5a5', bg: 'rgba(248,113,113,0.15)' },
};

function nombreCliente(c: Notif['cliente']) {
  if (!c) return '—';
  if (c.tipo_persona === 'juridica') return c.razon_social ?? '—';
  return [c.apellido, c.nombre].filter(Boolean).join(' ') || '—';
}

function fmtRelativo(iso: string) {
  const diff = Date.now() - new Date(iso).getTime();
  const min  = Math.floor(diff / 60000);
  if (min < 1)  return 'Ahora mismo';
  if (min < 60) return `Hace ${min} min`;
  const hs = Math.floor(min / 60);
  if (hs < 24)  return `Hace ${hs} h`;
  const ds = Math.floor(hs / 24);
  return `Hace ${ds} d`;
}

export function NotificationBell() {
  const navigate  = useNavigate();
  // Consulta no cambia los flags globales de "leída" (el server responde OK sin cambios):
  // sin el botón, la campanita no se vacía en falso para volver a llenarse en el próximo poll.
  const soloLectura = useAuth().user?.rol === 'consulta';
  const [notifs, setNotifs]   = useState<Notif[]>([]);
  const [open, setOpen]       = useState(false);
  const [marcando, setMarcando] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const prevIdsRef   = useRef<Set<string>>(new Set());
  const inicializado = useRef(false);

  const fetchNotifs = useCallback(async () => {
    try {
      const data = await api.get<Notif[]>('/notificaciones', { silent: true });
      setNotifs(data);
      const claveDe = (n: Notif) => `${n.tipo}-${n.id}`;
      if (!inicializado.current) {
        // Primera carga: solo registrar claves actuales sin disparar evento
        prevIdsRef.current = new Set(data.map(claveDe));
        inicializado.current = true;
      } else {
        // Cargas siguientes: detectar claves genuinamente nuevas
        const nuevas = data.filter(n => !prevIdsRef.current.has(claveDe(n)));
        const nuevosPresupuestos = nuevas.filter(n => n.tipo === 'presupuesto');
        const nuevosRemitos = nuevas.filter(n => n.tipo === 'remito');
        const nuevasOportunidades = nuevas.filter(n => n.tipo === 'oportunidad');
        const nuevasEntregasDia = nuevas.filter(n => n.tipo === 'entrega_dia_antes');
        const nuevasEntregasHora = nuevas.filter(n => n.tipo === 'entrega_hora_antes');
        if (nuevosPresupuestos.length > 0) {
          window.dispatchEvent(new CustomEvent('presupuesto:aprobado-online', {
            detail: { nuevas: nuevosPresupuestos }
          }));
        }
        // Remitos y entregas-en-1-hora ya salen como aviso emergente persistente
        // (AvisosEmergentes); un toast además sería el mismo mensaje dos veces.
        void nuevosRemitos;
        // Las oportunidades que vencen hoy ya salen en el aviso de la agenda del día
        // (AgendaDelDia): un toast además sería el mismo aviso dos veces.
        void nuevasOportunidades;
        nuevasEntregasDia.forEach(n => {
          toast.info(`Entrega mañana: ${nombreCliente(n.cliente)}`, {
            description: `Preparar el pedido — ${n.numero}`,
            duration: 6000,
          });
        });
        void nuevasEntregasHora;
        prevIdsRef.current = new Set(data.map(claveDe));
      }
    } catch {
      // silencioso
    }
  }, []);

  // Poll cada 10s + recargar al volver al tab + al aceptar un aviso emergente
  // (si no, el contador se queda con el aviso que ya se aceptó hasta el próximo poll).
  useEffect(() => {
    fetchNotifs();
    const t = setInterval(fetchNotifs, 10_000);
    function handleVisibility() { if (document.visibilityState === 'visible') fetchNotifs(); }
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('notificaciones:cambiaron', fetchNotifs);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('notificaciones:cambiaron', fetchNotifs);
    };
  }, [fetchNotifs]);

  // Cerrar al hacer click fuera
  useEffect(() => {
    if (!open) return;
    function handleClick(e: MouseEvent) {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [open]);

  async function handleOpen() {
    setOpen(v => !v);
  }

  async function marcarLeidas() {
    if (marcando || notifs.length === 0) return;
    setMarcando(true);
    try {
      const r = await api.patch<{ sin_cambios?: boolean }>('/notificaciones/marcar-leidas');
      if (!r?.sin_cambios) setNotifs([]);
    } finally {
      setMarcando(false);
    }
  }

  function irANotif(n: Notif) {
    setOpen(false);
    navigate(IR_A_NOTIF[n.tipo](n));
  }

  const count = notifs.length;

  return (
    <div ref={panelRef} className="relative">
      {/* Botón campanita */}
      <button
        onClick={handleOpen}
        className="relative p-2 rounded-xl transition-colors hover:bg-white/10"
        title="Notificaciones"
        aria-label="Notificaciones"
      >
        <Bell size={18} style={{ color: count > 0 ? '#fbbf24' : 'rgba(255,255,255,0.68)' }} />
        {count > 0 && (
          <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-0.5 flex items-center justify-center rounded-full text-[9px] font-bold text-white"
            style={{ backgroundColor: '#e31e24' }}>
            {count > 9 ? '9+' : count}
          </span>
        )}
      </button>

      {/* Panel dropdown */}
      {open && (
        <div className="absolute right-0 top-full mt-2 w-80 max-w-[95vw] rounded-2xl shadow-2xl overflow-hidden border border-white/10"
          style={{ backgroundColor: '#0a2761', zIndex: 100 }}>

          {/* Header panel */}
          <div className="flex items-center justify-between px-4 py-3"
            style={{ borderBottom: '1px solid rgba(255,255,255,0.08)' }}>
            <div className="flex items-center gap-2">
              <Bell size={14} className="text-amber-400" />
              <span className="text-xs font-bold text-white">Notificaciones</span>
              {count > 0 && (
                <span className="text-[10px] font-semibold text-amber-300 bg-amber-400/10 px-1.5 py-0.5 rounded-full">
                  {count} nueva{count > 1 ? 's' : ''}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1">
              {count > 0 && !soloLectura && (
                <button
                  onClick={marcarLeidas}
                  disabled={marcando}
                  className="text-[10px] text-white/75 hover:text-white/100 px-2 py-1 rounded-lg hover:bg-white/5 transition-colors"
                >
                  Marcar leídas
                </button>
              )}
              <button onClick={() => setOpen(false)} className="p-1 hover:bg-white/10 rounded-lg transition-colors">
                <X size={13} style={{ color: 'rgba(255,255,255,0.75)' }} />
              </button>
            </div>
          </div>

          {/* Lista */}
          <div className="max-h-80 overflow-y-auto">
            {count === 0 ? (
              <div className="px-4 py-10 text-center">
                <CheckCircle2 size={24} className="mx-auto mb-2 text-emerald-500/60" />
                <p className="text-xs text-white/75">Sin notificaciones pendientes</p>
              </div>
            ) : (
              notifs.map(n => {
                const esDemora = n.tipo === 'compra_demorada';
                const esReintegro = n.tipo === 'reintegro';
                const esDevolucion = n.tipo === 'devolucion';
                const esPostventa = n.tipo === 'postventa_insatisfecho';
                const esTransf = n.tipo === 'transferencia_informada';
                const esPagoOnline = n.tipo === 'pago_online' || esTransf;
                const esVenc = n.tipo === 'vencimiento_plataforma';
                const vencAcento = esVenc ? (n.data?.nivel === '10_dias' ? VENC_AMBAR_NOTIF : VENC_ROJO_NOTIF) : null;
                const pagoMalo = esPagoOnline && (n.data?.estado === 'reembolsado' || n.data?.estado === 'contracargo');
                const esRemito = n.tipo === 'remito';
                const esOportunidad = n.tipo === 'oportunidad';
                const esEntregaDia = n.tipo === 'entrega_dia_antes';
                const esEntregaHora = n.tipo === 'entrega_hora_antes';
                const esEntrega = esEntregaDia || esEntregaHora;
                const rm = esRemito && n.recepcion_estado ? REMITO_NOTIF[n.recepcion_estado] : null;
                const esRechazo = !esPagoOnline && !esPostventa && !esReintegro && !esDevolucion && !esRemito && !esOportunidad && !esEntrega && !n.aprobado_online_at && !!n.data?.rechazado_online_at;
                const esRespuesta = !esPagoOnline && !esPostventa && !esReintegro && !esDevolucion && !esRemito && !esOportunidad && !esEntrega && !esRechazo && !n.aprobado_online_at && n.respuesta_cliente && RESP_NOTIF[n.respuesta_cliente];
                const rc = esRespuesta ? RESP_NOTIF[n.respuesta_cliente!] : null;
                const acento = vencAcento ?? (esPagoOnline ? (esTransf ? TRANSF_NOTIF : pagoMalo ? PAGO_MAL_NOTIF : PAGO_OK_NOTIF) : null) ?? rm ?? rc ?? (esRechazo ? RECHAZO_NOTIF : null) ?? (esOportunidad ? OPORTUNIDAD_NOTIF : null) ?? (esEntrega ? ENTREGA_NOTIF : null) ?? (esDemora ? DEMORA_NOTIF : null) ?? (esReintegro ? REINTEGRO_NOTIF : null) ?? (esDevolucion ? DEVOLUCION_NOTIF : null) ?? (esPostventa ? POSTVENTA_NOTIF : null);
                return (
                <div
                  key={`${n.tipo}-${n.id}`}
                  role="button" tabIndex={0}
                  onClick={() => irANotif(n)}
                  className="w-full flex items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-white/5 cursor-pointer"
                  style={{ borderBottom: '1px solid rgba(255,255,255,0.05)' }}
                >
                  {/* Icono */}
                  <div className="mt-0.5 w-8 h-8 rounded-xl flex items-center justify-center shrink-0"
                    style={{ backgroundColor: acento ? acento.bg : 'rgba(34,197,94,0.15)' }}>
                    {esVenc
                      ? <ShieldAlert size={16} style={{ color: vencAcento!.color }} />
                      : esPagoOnline
                      ? <CreditCard size={16} style={{ color: (esTransf ? TRANSF_NOTIF : pagoMalo ? PAGO_MAL_NOTIF : PAGO_OK_NOTIF).color }} />
                      : esPostventa
                      ? <Frown size={16} style={{ color: POSTVENTA_NOTIF.color }} />
                      : esDevolucion
                      ? <Undo2 size={16} style={{ color: DEVOLUCION_NOTIF.color }} />
                      : esReintegro
                      ? <Banknote size={16} style={{ color: REINTEGRO_NOTIF.color }} />
                      : esDemora
                      ? <CalendarClock size={16} style={{ color: DEMORA_NOTIF.color }} />
                      : rm
                      ? <AlertTriangle size={16} style={{ color: rm.color }} />
                      : esRechazo
                      ? <XCircle size={16} style={{ color: RECHAZO_NOTIF.color }} />
                      : esOportunidad
                      ? <Target size={16} style={{ color: OPORTUNIDAD_NOTIF.color }} />
                      : esEntrega
                      ? <Truck size={16} style={{ color: ENTREGA_NOTIF.color }} />
                      : <CheckCircle2 size={16} style={{ color: acento ? acento.color : '#34d399' }} />}
                  </div>
                  {/* Texto */}
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-semibold text-white leading-snug">
                      {esVenc ? (n.data?.nombre ?? 'Plataforma') : esTransf ? 'Transferencia informada' : esPagoOnline ? (n.titulo ?? 'Pago online') : esDemora ? (n.data?.proveedor ?? nombreCliente(n.cliente)) : nombreCliente(n.cliente)}
                    </p>
                    <p className="text-[11px] mt-0.5" style={{ color: 'rgba(255,255,255,0.88)' }}>
                      {esVenc ? <>{n.detalle}</>
                       : esTransf ? <>{nombreCliente(n.cliente)}: {formatCurrency(Number(n.data?.monto ?? 0))} — {(n.data?.numero as string | undefined ?? n.numero ?? '').replace(/^OP-/, 'PRO-')} · para verificar</>
                       : esPagoOnline ? <>{n.mensaje ?? `${formatCurrency(Number(n.data?.monto ?? 0))} — ${(n.data?.numero as string | undefined ?? n.numero ?? '').replace(/^OP-/, 'PRO-')}`}</>
                       : esPostventa ? <>Cliente insatisfecho en la encuesta post venta (producto {n.data?.productos ?? '–'}, entrega {n.data?.entrega ?? '–'}, atención {n.data?.atencion ?? '–'}) — <span className="font-mono" style={{ color: POSTVENTA_NOTIF.color }}>{n.numero?.replace(/^OP-/, 'PRO-')}</span></>
                       : esDevolucion ? <>{n.data?.por ?? 'Un vendedor'} registró la devolución <b>{formatCurrency(Number(n.precio_total ?? 0))}</b>{n.data?.cambio ? ` con cambio por ${n.data.cambio}` : ''} — <span className="font-mono" style={{ color: DEVOLUCION_NOTIF.color }}>{n.numero}</span></>
                       : esReintegro ? <>{n.data?.por ?? 'Un usuario'} devolvió <b>{formatCurrency(Number(n.precio_total ?? 0))}</b> en {n.data?.forma_pago ?? 'dinero'} — <span className="font-mono" style={{ color: REINTEGRO_NOTIF.color }}>{n.numero}</span></>
                       : esDemora ? <>no entregó — <span className="font-mono" style={{ color: DEMORA_NOTIF.color }}>{n.numero}</span> · {n.data?.dias_demora} día{n.data?.dias_demora === 1 ? '' : 's'} de atraso</>
                       : rm ? <>{rm.texto} — <span className="font-mono" style={{ color: rm.color }}>{n.numero}</span></>
                       : esRechazo ? <>{RECHAZO_NOTIF.texto} <span className="font-mono" style={{ color: RECHAZO_NOTIF.color }}>{n.numero?.replace(/^OP-/, 'PRO-')}</span></>
                       : esOportunidad ? <>{OPORTUNIDAD_NOTIF.texto}</>
                       : esEntregaDia ? <>Entrega programada para mañana — <span className="font-mono" style={{ color: ENTREGA_NOTIF.color }}>{n.numero}</span></>
                       : esEntregaHora ? <>Entrega hoy {n.detalle ? `a las ${n.detalle}hs` : ''} — <span className="font-mono" style={{ color: ENTREGA_NOTIF.color }}>{n.numero}</span></>
                       : rc ? <>{rc.texto} — <span className="font-mono" style={{ color: rc.color }}>{n.numero}</span></>
                          : <>Aprobó el presupuesto <span className="font-mono text-emerald-400">{n.numero}</span></>}
                    </p>
                    {rm && n.recepcion_obs && (
                      <p className="text-[10px] mt-1 italic line-clamp-2" style={{ color: 'rgba(255,255,255,0.72)' }}>
                        "{n.recepcion_obs}"
                      </p>
                    )}
                    {esOportunidad && n.detalle && (
                      <p className="text-[10px] mt-1 italic line-clamp-2" style={{ color: 'rgba(255,255,255,0.72)' }}>
                        "{n.detalle}"
                      </p>
                    )}
                    <div className="flex items-center gap-2 mt-1">
                      {(!acento || esDemora) && !esPagoOnline && !esVenc && (
                        <span className="text-[11px] font-bold tabular-nums" style={{ color: esDemora ? DEMORA_NOTIF.color : '#34d399' }}>
                          {formatCurrency(Number(n.precio_total))}
                        </span>
                      )}
                      <span className="text-[10px]" style={{ color: 'rgba(255,255,255,0.70)' }}>
                        {fmtRelativo(n.evento_at)}
                      </span>
                      {esEntregaHora && (
                        <span className="ml-auto">
                          <AccionesEntrega
                            remitoId={n.id}
                            telefono={n.data?.telefono}
                            direccionEntrega={n.data?.direccion_entrega}
                            onEnviado={fetchNotifs}
                          />
                        </span>
                      )}
                    </div>
                  </div>
                </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
