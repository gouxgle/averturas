import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Download, Eye, EyeOff, FilePenLine, Loader2, MessageCircle, Phone, Target, X, Ruler, Users } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { toastApiError } from '@/lib/apiError';
import { cn, formatCurrency, formatDate, fechaDiaAR } from '@/lib/utils';
import { armarCsv, celdaNumero, descargarCsv, type CeldaCsv } from '@/lib/csv';
import { ModalOportunidad } from '@/components/oportunidades/ModalOportunidad';

// "Para recuperar" (pestaña de Presupuestos): lo que no se cerró y vale un recontacto. Los segmentos los arma el
// servidor (GET /operaciones/para-recuperar); acá solo se muestran, se recontacta y se exporta.

export type SegmentoRec = 'con_interes' | 'sin_respuesta' | 'vencidos' | 'rechazados' | 'sin_enviar';
export type SegmentoElegido = SegmentoRec | 'visitas' | 'multiples';

interface ClienteRec { id: string; nombre: string | null; apellido: string | null; razon_social: string | null; tipo_persona: string; telefono: string | null }
export interface FilaRec {
  id: string; numero: string; created_at: string; estado: string; precio_total: number; fecha_validez: string | null;
  dias_desde_envio: number | null; dias_desde_contacto: number | null; visto: boolean; link_vistas: number;
  respuesta_cliente: string | null; motivo_rechazo: string | null; comentario_rechazo: string | null;
  cliente: ClienteRec; oportunidad_pendiente: string | null; recotizar_pendiente: boolean; segmento: SegmentoRec;
}
interface VisitaRec { id: string; numero: string; fecha_visita: string | null; created_at: string; cobrada: boolean; cliente: ClienteRec }
interface MultipleRec { id: string; cliente: ClienteRec; cantidad: number; monto: number; ultimo: string }
export interface ResumenRec {
  por_segmento: Record<SegmentoRec, { cantidad: number; monto: number }>;
  total: { cantidad: number; monto: number };
  motivos_rechazo: { motivo: string; cantidad: number; monto: number }[];
  visitas_sin_presupuesto: number; clientes_multiples: number;
}
interface Datos { resumen: ResumenRec; filas: FilaRec[]; visitas_sin_presupuesto: VisitaRec[]; clientes_multiples: MultipleRec[] }

const SEGMENTOS: { value: SegmentoElegido; label: string; cls: string }[] = [
  { value: 'con_interes',   label: 'Con interés',     cls: 'border-sky-300 bg-sky-50 text-sky-800' },
  { value: 'sin_respuesta', label: 'Sin respuesta',   cls: 'border-amber-300 bg-amber-50 text-amber-800' },
  { value: 'vencidos',      label: 'Vencidos',        cls: 'border-red-300 bg-red-50 text-red-800' },
  { value: 'rechazados',    label: 'Rechazados',      cls: 'border-rose-300 bg-rose-50 text-rose-800' },
  { value: 'sin_enviar',    label: 'Sin enviar',      cls: 'border-orange-300 bg-orange-50 text-orange-800' },
  { value: 'visitas',       label: 'Visitas sin presupuesto', cls: 'border-violet-300 bg-violet-50 text-violet-800' },
  { value: 'multiples',     label: 'Clientes con varios presupuestos', cls: 'border-gray-300 bg-gray-50 text-gray-800' },
];

const RESPUESTA: Record<string, string> = {
  mas_tiempo: 'Pidió más tiempo', consulta: 'Tiene una consulta', llamada: 'Pidió que lo llamen', modificar: 'Pidió modificarlo',
};

/** Las columnas DATE llegan como ISO a medianoche UTC: se fija el mediodía para que no corra un día en horario AR. */
const fechaDia = (iso: string) => formatDate(iso.slice(0, 10) + 'T12:00:00');

function nombreCli(c: ClienteRec): string {
  if (c.tipo_persona === 'juridica') return c.razon_social ?? '-';
  return `${c.apellido ?? ''} ${c.nombre ?? ''}`.trim() || '-';
}

/** Texto de la señal de cada fila ("Enviado hace 21 d · no lo abrió", "Venció el 12/03", "Rechazó: ..."). */
function senalFila(f: FilaRec): string {
  const enviado = f.dias_desde_envio != null ? `Enviado hace ${f.dias_desde_envio} d` : 'Sin enviar';
  const visto = f.dias_desde_envio == null ? '' : f.visto ? ` · lo abrió${f.link_vistas > 1 ? ` (${f.link_vistas} veces)` : ''}` : ' · no lo abrió';
  switch (f.segmento) {
    case 'con_interes': return `${RESPUESTA[f.respuesta_cliente ?? ''] ?? 'Respondió'} · ${enviado}`;
    case 'sin_respuesta': return `${enviado}${visto}`;
    case 'vencidos': return `Venció el ${f.fecha_validez ? fechaDia(f.fecha_validez) : '-'}${f.dias_desde_envio != null ? ` · ${enviado}` : ' · nunca se envió'}`;
    case 'rechazados': return `Rechazó: ${f.motivo_rechazo || 'sin motivo'}`;
    case 'sin_enviar': return `Creado el ${formatDate(f.created_at)} · nunca se envió`;
  }
}

function contactoTexto(f: FilaRec): string {
  if (f.dias_desde_contacto == null) return 'Sin contacto registrado';
  return f.dias_desde_contacto === 0 ? 'Contactado hoy' : `Último contacto hace ${f.dias_desde_contacto} d`;
}

function ModalRecontacto({ fila, onClose, onEnviado }: { fila: FilaRec; onClose: () => void; onEnviado: () => void }) {
  const [mensaje, setMensaje] = useState('');
  const [cargando, setCargando] = useState(true);
  const [enviando, setEnviando] = useState(false);

  const cerrar = useRef(onClose);
  cerrar.current = onClose;
  useEffect(() => {
    api.get<{ mensaje: string }>(`/operaciones/${fila.id}/recontactar/mensaje`)
      .then(r => setMensaje(r.mensaje)).catch(() => cerrar.current()).finally(() => setCargando(false));
  }, [fila.id]);

  async function enviar() {
    setEnviando(true);
    try {
      await api.post(`/operaciones/${fila.id}/recontactar`, { mensaje });
      toast.success(`Mensaje enviado a ${nombreCli(fila.cliente)}`);
      onEnviado();
    } catch (e) {
      toastApiError(e, { fallback: 'No se pudo enviar el WhatsApp' });
    } finally { setEnviando(false); }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 p-0 sm:p-4" onClick={onClose}>
      <div className="bg-white w-full sm:max-w-lg rounded-t-2xl sm:rounded-2xl shadow-xl p-4 max-h-[92vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-2 mb-3">
          <div className="min-w-0">
            <h3 className="text-base font-bold text-gray-900">Recontactar por WhatsApp</h3>
            <p className="text-xs text-gray-600 truncate">{nombreCli(fila.cliente)} · {fila.cliente.telefono ?? 'sin teléfono'} · {fila.numero.replace(/^OP-/, 'PRO-')}</p>
          </div>
          <button onClick={onClose} aria-label="Cerrar" className="p-2 -m-2 text-gray-500 hover:text-gray-800"><X size={18} /></button>
        </div>
        {cargando ? (
          <div className="py-10 flex justify-center"><Loader2 className="animate-spin text-gray-400" /></div>
        ) : (
          <>
            <label className="text-xs font-semibold text-gray-600" htmlFor="rec-mensaje">Mensaje (podés editarlo)</label>
            <textarea id="rec-mensaje" value={mensaje} onChange={e => setMensaje(e.target.value)} rows={9}
              className="mt-1 w-full border border-gray-200 rounded-lg p-2.5 text-base sm:text-sm focus:outline-none focus:ring-2 focus:ring-violet-500" />
            <p className="text-[11px] text-gray-500 mt-1">La plantilla se edita en Configuración → Mensajes.</p>
            {!fila.cliente.telefono && <p className="text-xs text-red-600 mt-2">El cliente no tiene teléfono cargado.</p>}
            <div className="flex gap-2 mt-3">
              <button onClick={onClose} className="flex-1 h-11 sm:h-10 rounded-lg border border-gray-200 text-sm font-semibold text-gray-700 hover:bg-gray-50">Cancelar</button>
              <button onClick={enviar} disabled={enviando || !mensaje.trim() || !fila.cliente.telefono}
                className="flex-1 h-11 sm:h-10 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50">
                {enviando ? <Loader2 size={14} className="animate-spin" /> : <MessageCircle size={14} />} Enviar
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function normalizarSegmento(v?: string): SegmentoElegido | undefined {
  if (!v) return undefined;
  if (v === 'clientes') return 'multiples';
  return SEGMENTOS.some(sg => sg.value === v) ? (v as SegmentoElegido) : undefined;
}

export function ParaRecuperar({ segmentoInicial, onAbrir }: { segmentoInicial?: SegmentoElegido; onAbrir: (id: string) => void }) {
  const navigate = useNavigate();
  const [datos, setDatos] = useState<Datos | null>(null);
  const [cargando, setCargando] = useState(true);
  // ?segmento= puede venir del Balance anual ('clientes' es alias de 'multiples'); un valor desconocido se ignora.
  const inicial = normalizarSegmento(segmentoInicial);
  const [segmento, setSegmento] = useState<SegmentoElegido>(inicial ?? 'con_interes');
  const [recontactando, setRecontactando] = useState<FilaRec | null>(null);
  const [agendando, setAgendando] = useState<FilaRec | null>(null);

  const cargar = useCallback(async () => {
    try {
      const d = await api.get<Datos>('/operaciones/para-recuperar');
      setDatos(d);
      // Sin segmento pedido: abrir en el primer grupo que tenga algo (no en uno vacío).
      if (!inicial) {
        const primero = SEGMENTOS.find(sg => (sg.value === 'visitas' ? d.visitas_sin_presupuesto.length
          : sg.value === 'multiples' ? d.clientes_multiples.length : d.resumen.por_segmento[sg.value].cantidad) > 0);
        if (primero) setSegmento(prev => (prev === 'con_interes' ? primero.value : prev));
      }
    } finally { setCargando(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { cargar(); }, [cargar]);

  const filas = useMemo(() => (datos?.filas ?? []).filter(f => f.segmento === segmento), [datos, segmento]);
  const r = datos?.resumen;

  function cantidad(v: SegmentoElegido): number {
    if (!r) return 0;
    if (v === 'visitas') return r.visitas_sin_presupuesto;
    if (v === 'multiples') return r.clientes_multiples;
    return r.por_segmento[v].cantidad;
  }

  function exportar() {
    if (!datos) return;
    let filasCsv: CeldaCsv[][];
    if (segmento === 'visitas') {
      filasCsv = [['Visita', 'Cliente', 'Teléfono', 'Fecha', 'Cobrada'],
        ...datos.visitas_sin_presupuesto.map(v => [v.numero, nombreCli(v.cliente), v.cliente.telefono, (v.fecha_visita ? fechaDia(v.fecha_visita) : formatDate(v.created_at)), v.cobrada ? 'Sí' : 'No'])];
    } else if (segmento === 'multiples') {
      filasCsv = [['Cliente', 'Teléfono', 'Presupuestos', 'Monto total', 'Último'],
        ...datos.clientes_multiples.map(m => [nombreCli(m.cliente), m.cliente.telefono, m.cantidad, celdaNumero(m.monto), formatDate(m.ultimo)])];
    } else {
      filasCsv = [['Presupuesto', 'Cliente', 'Teléfono', 'Creado', 'Estado', 'Monto', 'Señal', 'Último contacto', 'Recontacto agendado'],
        ...filas.map(f => [f.numero.replace(/^OP-/, 'PRO-'), nombreCli(f.cliente), f.cliente.telefono, formatDate(f.created_at), f.estado,
          celdaNumero(f.precio_total), senalFila(f), contactoTexto(f), f.oportunidad_pendiente ? fechaDia(f.oportunidad_pendiente) : ''])];
    }
    descargarCsv(`para-recuperar-${segmento}-${fechaDiaAR(new Date())}.csv`, armarCsv(filasCsv, { bom: true, escapar: true }));
    toast.success('Lista exportada');
  }

  if (cargando) return <div className="py-16 flex justify-center"><Loader2 className="animate-spin text-gray-400" /></div>;
  if (!datos || !r) return null;

  const hayLista = segmento === 'visitas' ? datos.visitas_sin_presupuesto.length : segmento === 'multiples' ? datos.clientes_multiples.length : filas.length;

  return (
    <div>
      <p className="text-xs text-gray-600 mb-2">
        Presupuestos de los últimos 12 meses que no se cerraron: <strong>{r.total.cantidad}</strong> por <strong>{formatCurrency(r.total.monto)}</strong>.
      </p>
      <div className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-7 gap-2 mb-3">
        {SEGMENTOS.map(s => {
          const monto = s.value === 'visitas' || s.value === 'multiples' ? null : r.por_segmento[s.value].monto;
          const activo = segmento === s.value;
          return (
            <button key={s.value} onClick={() => setSegmento(s.value)} aria-pressed={activo}
              className={cn('text-left rounded-xl border px-2.5 py-2 transition-all min-w-0', s.cls, activo ? 'ring-2 ring-violet-500 shadow-sm' : 'opacity-80 hover:opacity-100')}>
              <span className="block text-[10px] font-semibold leading-tight">{s.label}</span>
              <span className="block text-lg font-bold leading-tight">{cantidad(s.value)}</span>
              {monto != null && <span className="block text-[10px] truncate">{formatCurrency(monto)}</span>}
            </button>
          );
        })}
      </div>

      {r.motivos_rechazo.length > 0 && (
        <div className="mb-3 text-[11px] text-gray-600 bg-white border border-gray-200 rounded-lg px-3 py-2">
          <span className="font-semibold text-gray-700">Por qué rechazaron: </span>
          {r.motivos_rechazo.map((m, i) => (
            <span key={m.motivo}>{i > 0 && ' · '}{m.motivo} ({m.cantidad})</span>
          ))}
        </div>
      )}

      <div className="flex items-center justify-between mb-2">
        <p className="text-xs font-semibold text-gray-700">{SEGMENTOS.find(s => s.value === segmento)?.label}</p>
        <button onClick={exportar} disabled={hayLista === 0}
          className="flex items-center gap-1.5 h-10 sm:h-9 px-3 bg-white border border-gray-200 rounded-lg text-xs text-gray-600 hover:border-gray-400 disabled:opacity-50">
          <Download size={14} /> Exportar CSV
        </button>
      </div>

      <div className="bg-white rounded-xl border border-gray-300 shadow-sm p-2 space-y-1.5">
        {hayLista === 0 && <p className="py-10 text-center text-sm text-gray-500">No hay nada en este grupo.</p>}

        {segmento === 'visitas' && datos.visitas_sin_presupuesto.map(v => (
          <div key={v.id} className="rounded-xl border border-gray-200 px-3 py-2.5 flex flex-wrap items-center gap-2">
            <Ruler size={14} className="text-violet-500 shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold text-gray-900 truncate">{nombreCli(v.cliente)}</p>
              <p className="text-[11px] text-gray-600">{v.numero} · {(v.fecha_visita ? fechaDia(v.fecha_visita) : formatDate(v.created_at))} · {v.cobrada ? 'Visita cobrada' : 'Sin cobrar'}{v.cliente.telefono ? ` · ${v.cliente.telefono}` : ''}</p>
            </div>
            <button onClick={() => navigate(`/presupuestos/visitas-tecnicas/${v.id}`)} className="h-10 sm:h-8 px-3 rounded-lg border border-gray-200 text-xs font-semibold text-gray-700 hover:bg-gray-50">Abrir visita</button>
            <button onClick={() => navigate(`/presupuestos/nuevo?cliente_id=${v.cliente.id}`)} className="h-10 sm:h-8 px-3 rounded-lg bg-violet-600 text-white text-xs font-semibold hover:bg-violet-700">Hacer presupuesto</button>
          </div>
        ))}

        {segmento === 'multiples' && datos.clientes_multiples.map(m => (
          <div key={m.id} className="rounded-xl border border-gray-200 px-3 py-2.5 flex flex-wrap items-center gap-2">
            <Users size={14} className="text-gray-500 shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-bold text-gray-900 truncate">{nombreCli(m.cliente)}</p>
              <p className="text-[11px] text-gray-600">{m.cantidad} presupuestos · {formatCurrency(m.monto)} · último {formatDate(m.ultimo)}{m.cliente.telefono ? ` · ${m.cliente.telefono}` : ''}</p>
            </div>
            <button onClick={() => navigate(`/clientes/${m.id}`)} className="h-10 sm:h-8 px-3 rounded-lg border border-gray-200 text-xs font-semibold text-gray-700 hover:bg-gray-50">Ver cliente</button>
          </div>
        ))}

        {segmento !== 'visitas' && segmento !== 'multiples' && filas.map(f => (
          <div key={f.id} className="rounded-xl border border-gray-200 px-3 py-2.5 hover:border-gray-400 transition-colors">
            <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
              <div className="min-w-0 flex-1 basis-48">
                <p className="text-sm font-bold text-gray-900 truncate">{nombreCli(f.cliente)}</p>
                <p className="text-[11px] text-gray-600 flex items-center gap-1 flex-wrap">
                  <span className="font-mono">{f.numero.replace(/^OP-/, 'PRO-')}</span>
                  {f.cliente.telefono && <><span>·</span><Phone size={10} />{f.cliente.telefono}</>}
                </p>
              </div>
              <p className="text-sm font-bold text-gray-900 shrink-0">{formatCurrency(f.precio_total)}</p>
            </div>
            <p className="text-xs text-gray-700 mt-1 flex items-center gap-1 flex-wrap">
              {f.segmento === 'sin_respuesta' && (f.visto ? <Eye size={12} className="text-emerald-600" /> : <EyeOff size={12} className="text-amber-600" />)}
              {senalFila(f)}
            </p>
            <p className="text-[11px] text-gray-500 mt-0.5">
              <span className={cn(f.dias_desde_contacto === 0 && 'text-emerald-700 font-semibold')}>{contactoTexto(f)}</span>
              {f.oportunidad_pendiente && <span className="text-violet-700 font-semibold"> · Recontacto agendado {fechaDia(f.oportunidad_pendiente)}</span>}
              {f.recotizar_pendiente && <span className="text-orange-700 font-semibold"> · Recotización pendiente</span>}
            </p>
            <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-1.5 mt-2">
              <button onClick={() => onAbrir(f.id)} className="h-10 sm:h-8 px-3 rounded-lg border border-gray-200 text-xs font-semibold text-gray-700 hover:bg-gray-50">Abrir</button>
              <button onClick={() => setRecontactando(f)} disabled={!f.cliente.telefono} title={f.cliente.telefono ? undefined : 'El cliente no tiene teléfono'}
                className="h-10 sm:h-8 px-3 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 flex items-center justify-center gap-1 disabled:opacity-50">
                <MessageCircle size={13} /> Recontactar
              </button>
              <button onClick={() => setAgendando(f)} className="h-10 sm:h-8 px-3 rounded-lg border border-violet-200 text-violet-700 text-xs font-semibold hover:bg-violet-50 flex items-center justify-center gap-1">
                <Target size={13} /> Agendar
              </button>
              {(f.segmento === 'vencidos' || f.segmento === 'rechazados') && (
                <button onClick={() => navigate(`/presupuestos/${f.id}/editar`)} className="h-10 sm:h-8 px-3 rounded-lg border border-orange-200 text-orange-700 text-xs font-semibold hover:bg-orange-50 flex items-center justify-center gap-1">
                  <FilePenLine size={13} /> Recotizar
                </button>
              )}
            </div>
          </div>
        ))}
      </div>

      {recontactando && (
        <ModalRecontacto fila={recontactando} onClose={() => setRecontactando(null)}
          onEnviado={() => {
            // La fila pasa a "contactado hoy" sin esperar otra carga.
            const id = recontactando.id;
            setDatos(d => d && ({ ...d, filas: d.filas.map(x => x.id === id ? { ...x, dias_desde_contacto: 0 } : x) }));
            setRecontactando(null);
          }} />
      )}
      {agendando && (
        <ModalOportunidad
          clienteId={agendando.cliente.id} clienteNombre={nombreCli(agendando.cliente)}
          operacionId={agendando.id} motivoInicial={agendando.motivo_rechazo ?? ''} origen="presupuesto"
          onClose={() => setAgendando(null)}
          onSuccess={() => { setAgendando(null); toast.success('Recontacto agendado'); cargar(); }} />
      )}
    </div>
  );
}
