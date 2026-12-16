import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertOctagon, BellRing, CalendarClock, History, Loader2, Pencil, Plus, RefreshCw, ShieldAlert, X } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { cn, fechaDiaAR, formatCurrency } from '@/lib/utils';
import { MontoInput } from '@/components/MontoInput';
import { HelpButton } from '@/components/HelpButton';
import {
  fmtFechaISO, sumarMesesISO, textoDias, useVencimientos,
  type EventoHistorial, type Vencimiento,
} from '@/lib/vencimientos';

type Venc = ReturnType<typeof useVencimientos>;

const CAMPO = 'w-full h-10 px-3 rounded-lg border border-gray-300 bg-white text-sm focus:outline-none focus:ring-2 focus:ring-orange-400';

const TONO = {
  ok:      { borde: 'border-gray-200',    fondo: 'bg-white',    num: 'text-emerald-700', barra: 'bg-emerald-500' },
  alerta:  { borde: 'border-amber-400',   fondo: 'bg-amber-50', num: 'text-amber-700',   barra: 'bg-amber-500' },
  urgente: { borde: 'border-red-400',     fondo: 'bg-red-50',   num: 'text-red-700',     barra: 'bg-red-600' },
  vencido: { borde: 'border-red-500',     fondo: 'bg-red-50',   num: 'text-red-700',     barra: 'bg-red-700' },
} as const;

function avisarCambio() { window.dispatchEvent(new CustomEvent('notificaciones:cambiaron')); }

function Modal({ titulo, onClose, children, ancho = 'sm:max-w-lg' }: { titulo: string; onClose: () => void; children: React.ReactNode; ancho?: string }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return createPortal(
    <div className="fixed inset-0 z-[10010] flex items-end sm:items-center justify-center bg-black/50 sm:p-4" onClick={onClose}>
      <div className={cn('bg-white w-full rounded-t-2xl sm:rounded-2xl shadow-2xl max-h-[92dvh] flex flex-col', ancho)}
        onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" aria-label={titulo}>
        <div className="px-5 py-4 border-b border-gray-200 flex items-center gap-2">
          <h2 className="text-base font-bold text-gray-900">{titulo}</h2>
          <button onClick={onClose} className="ml-auto p-1.5 rounded-lg hover:bg-gray-100" aria-label="Cerrar"><X size={18} /></button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

// ── Registrar renovación ─────────────────────────────────────────────────────
function ModalRenovar({ v, onClose, onHecho }: { v: Vencimiento; onClose: () => void; onHecho: () => void }) {
  const [fecha, setFecha] = useState(fechaDiaAR(new Date()));
  const [monto, setMonto] = useState(v.monto_ref ? String(Number(v.monto_ref)) : '');
  const [nota, setNota] = useState('');
  const [nuevo, setNuevo] = useState(sumarMesesISO(v.vence_el, v.periodo_meses));
  const [guardando, setGuardando] = useState(false);
  const valido = !!fecha && !!nuevo && nuevo > v.vence_el;

  async function guardar() {
    if (!valido || guardando) return;
    setGuardando(true);
    try {
      await api.post(`/vencimientos/${v.id}/renovar`, {
        fecha, monto: monto === '' ? null : Number(monto), nota: nota.trim() || null, nuevo_vencimiento: nuevo,
        updated_at: v.updated_at,
      });
      toast.success('Renovación registrada', { description: `${v.nombre} vence ahora el ${fmtFechaISO(nuevo)}` });
      avisarCambio();
      onHecho();
      onClose();
    } catch (e) {
      toast.error('No se pudo registrar la renovación', { description: (e as Error).message });
      if ((e as Error).message.startsWith('Otro usuario')) { onHecho(); onClose(); }
    } finally { setGuardando(false); }
  }

  return (
    <Modal titulo={`Registrar renovación — ${v.nombre}`} onClose={onClose}>
      <div className="p-5 space-y-4 overflow-y-auto">
        <p className="text-xs text-gray-600">Vencía el <b>{fmtFechaISO(v.vence_el)}</b>. El nuevo vencimiento se calcula sumando {v.periodo_meses} mes{v.periodo_meses === 1 ? '' : 'es'}; si en el proveedor figura otra fecha, corregila.</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="text-xs font-semibold text-gray-700" htmlFor="rv-fecha">Fecha de pago</label>
            <input id="rv-fecha" type="date" value={fecha} onChange={e => setFecha(e.target.value)} className={cn(CAMPO, 'mt-1')} />
          </div>
          <div>
            <label className="text-xs font-semibold text-gray-700" htmlFor="rv-monto">Monto pagado</label>
            <MontoInput value={monto} onChange={setMonto} className={cn(CAMPO, 'mt-1')} />
          </div>
        </div>
        <div>
          <label className="text-xs font-semibold text-gray-700" htmlFor="rv-nuevo">Nuevo vencimiento</label>
          <input id="rv-nuevo" type="date" value={nuevo} onChange={e => setNuevo(e.target.value)} className={cn(CAMPO, 'mt-1')} />
          {!!nuevo && nuevo <= v.vence_el && <p className="text-[11px] text-red-600 mt-1">Tiene que ser posterior al vencimiento actual.</p>}
        </div>
        <div>
          <label className="text-xs font-semibold text-gray-700" htmlFor="rv-nota">Nota (opcional)</label>
          <input id="rv-nota" value={nota} onChange={e => setNota(e.target.value)} maxLength={500} placeholder="Ej.: pagado con transferencia, comprobante 0001" className={cn(CAMPO, 'mt-1')} />
        </div>
      </div>
      <div className="px-5 py-3 border-t border-gray-200 flex justify-end gap-2">
        <button onClick={onClose} className="h-10 px-4 rounded-lg text-sm font-semibold text-gray-700 hover:bg-gray-100">Cancelar</button>
        <button onClick={guardar} disabled={!valido || guardando}
          className="h-10 px-4 rounded-lg text-sm font-bold text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 flex items-center gap-1.5">
          {guardando && <Loader2 size={14} className="animate-spin" />} Registrar renovación
        </button>
      </div>
    </Modal>
  );
}

// ── Alta / edición / baja ────────────────────────────────────────────────────
function ModalVencimiento({ v, onClose, onHecho }: { v?: Vencimiento; onClose: () => void; onHecho: () => void }) {
  const [nombre, setNombre] = useState(v?.nombre ?? '');
  const [proveedor, setProveedor] = useState(v?.proveedor ?? '');
  const [venceEl, setVenceEl] = useState(v?.vence_el ?? '');
  const [periodo, setPeriodo] = useState(String(v?.periodo_meses ?? 1));
  const [monto, setMonto] = useState(v?.monto_ref ? String(Number(v.monto_ref)) : '');
  const [notas, setNotas] = useState(v?.notas ?? '');
  const [guardando, setGuardando] = useState(false);
  const periodoNum = Number(periodo);
  const valido = !!nombre.trim() && !!venceEl && Number.isInteger(periodoNum) && periodoNum >= 1 && periodoNum <= 36;

  async function guardar() {
    if (!valido || guardando) return;
    setGuardando(true);
    const body = {
      nombre: nombre.trim(), proveedor: proveedor.trim() || null, vence_el: venceEl, periodo_meses: periodoNum,
      monto_ref: monto === '' ? null : Number(monto), notas: notas.trim() || null,
    };
    try {
      if (v) await api.put(`/vencimientos/${v.id}`, { ...body, updated_at: v.updated_at }); else await api.post('/vencimientos', body);
      toast.success(v ? 'Vencimiento actualizado' : 'Vencimiento cargado');
      avisarCambio();
      onHecho();
      onClose();
    } catch (e) {
      toast.error('No se pudo guardar', { description: (e as Error).message });
      if ((e as Error).message.startsWith('Otro usuario')) { onHecho(); onClose(); }
    } finally { setGuardando(false); }
  }

  async function darDeBaja() {
    if (!v || guardando || !window.confirm(`¿Dejar de controlar "${v.nombre}"? El historial se conserva.`)) return;
    setGuardando(true);
    try {
      await api.delete(`/vencimientos/${v.id}?${new URLSearchParams({ updated_at: v.updated_at })}`);
      toast.success('Vencimiento dado de baja');
      avisarCambio();
      onHecho();
      onClose();
    } catch (e) {
      toast.error('No se pudo dar de baja', { description: (e as Error).message });
    } finally { setGuardando(false); }
  }

  return (
    <Modal titulo={v ? 'Editar vencimiento' : 'Cargar vencimiento de la plataforma'} onClose={onClose}>
      <div className="p-5 space-y-4 overflow-y-auto">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="text-xs font-semibold text-gray-700" htmlFor="vp-nombre">¿Qué se renueva?</label>
            <input id="vp-nombre" autoFocus value={nombre} onChange={e => setNombre(e.target.value)} maxLength={120}
              placeholder="Servidor / hosting, Dominio, Sistema…" className={cn(CAMPO, 'mt-1')} />
          </div>
          <div>
            <label className="text-xs font-semibold text-gray-700" htmlFor="vp-prov">Proveedor (opcional)</label>
            <input id="vp-prov" value={proveedor} onChange={e => setProveedor(e.target.value)} maxLength={120} className={cn(CAMPO, 'mt-1')} />
          </div>
          <div>
            <label className="text-xs font-semibold text-gray-700" htmlFor="vp-vence">Próximo vencimiento</label>
            <input id="vp-vence" type="date" value={venceEl} onChange={e => setVenceEl(e.target.value)} className={cn(CAMPO, 'mt-1')} />
          </div>
          <div>
            <label className="text-xs font-semibold text-gray-700" htmlFor="vp-per">Cada cuántos meses se renueva</label>
            <input id="vp-per" type="number" min={1} max={36} value={periodo} onChange={e => setPeriodo(e.target.value)} className={cn(CAMPO, 'mt-1')} />
          </div>
          <div className="sm:col-span-2">
            <label className="text-xs font-semibold text-gray-700" htmlFor="vp-monto">Monto de referencia (opcional)</label>
            <MontoInput value={monto} onChange={setMonto} className={cn(CAMPO, 'mt-1')} />
          </div>
        </div>
        <div>
          <label className="text-xs font-semibold text-gray-700" htmlFor="vp-notas">Notas (opcional)</label>
          <input id="vp-notas" value={notas} onChange={e => setNotas(e.target.value)} maxLength={1000} placeholder="Dónde se paga, usuario de la cuenta, etc. (sin contraseñas)" className={cn(CAMPO, 'mt-1')} />
        </div>
        <p className="text-[11px] text-gray-600">Vas a recibir avisos a los 10 días, a los 3 días y cuando venza, hasta que registres la renovación.</p>
      </div>
      <div className="px-5 py-3 border-t border-gray-200 flex flex-wrap justify-end gap-2">
        {v && <button onClick={darDeBaja} disabled={guardando} className="h-10 px-4 rounded-lg text-sm font-semibold text-red-700 hover:bg-red-50 mr-auto">Dar de baja</button>}
        <button onClick={onClose} className="h-10 px-4 rounded-lg text-sm font-semibold text-gray-700 hover:bg-gray-100">Cancelar</button>
        <button onClick={guardar} disabled={!valido || guardando}
          className="h-10 px-4 rounded-lg text-sm font-bold text-white bg-orange-600 hover:bg-orange-700 disabled:opacity-50 flex items-center gap-1.5">
          {guardando && <Loader2 size={14} className="animate-spin" />} Guardar
        </button>
      </div>
    </Modal>
  );
}

// ── Historial ────────────────────────────────────────────────────────────────
const NIVEL_TXT = { '10_dias': 'Aviso: faltaban 10 días o menos', '3_dias': 'Aviso urgente: faltaban 3 días o menos', vencido: 'Aviso: venció sin renovarse' } as const;

function ModalHistorial({ onClose }: { onClose: () => void }) {
  const [eventos, setEventos] = useState<EventoHistorial[] | null>(null);
  useEffect(() => {
    api.get<EventoHistorial[]>('/vencimientos/historial', { silent: true }).then(setEventos).catch(() => setEventos([]));
  }, []);
  return (
    <Modal titulo="Historial de vencimientos" onClose={onClose}>
      <div className="p-5 overflow-y-auto">
        {eventos === null ? <p className="text-sm text-gray-600">Cargando…</p>
          : eventos.length === 0 ? <p className="text-sm text-gray-600">Todavía no hubo avisos ni renovaciones.</p>
          : (
            <ol className="space-y-2.5">
              {eventos.map(e => (
                <li key={`${e.tipo}-${e.id}`} className="flex gap-3 text-sm">
                  <span className={cn('mt-1 w-2.5 h-2.5 rounded-full shrink-0', e.tipo === 'renovacion' ? 'bg-emerald-500' : e.nivel === '10_dias' ? 'bg-amber-500' : 'bg-red-500')} />
                  <div className="min-w-0">
                    <p className="font-semibold text-gray-900">
                      {e.tipo === 'renovacion' ? `Renovación — ${e.nombre}` : `${e.nombre}`}
                      <span className="ml-2 text-xs font-normal text-gray-600">{fmtFechaISO(e.fecha)}</span>
                    </p>
                    {e.tipo === 'renovacion' ? (
                      <p className="text-xs text-gray-700">
                        Pasó del {fmtFechaISO(e.vence_el)} al {fmtFechaISO(e.nuevo_vencimiento ?? e.vence_el)}
                        {e.monto != null && <> · {formatCurrency(Number(e.monto))}</>}
                        {e.usuario && <> · {e.usuario}</>}
                        {e.nota && <> · “{e.nota}”</>}
                      </p>
                    ) : (
                      <p className="text-xs text-gray-700">{e.nivel ? NIVEL_TXT[e.nivel] : 'Aviso'} (vencimiento {fmtFechaISO(e.vence_el)})</p>
                    )}
                  </div>
                </li>
              ))}
            </ol>
          )}
      </div>
    </Modal>
  );
}

// ── Fila de un vencimiento ───────────────────────────────────────────────────
function Fila({ v, onRenovar, onEditar }: { v: Vencimiento; onRenovar: () => void; onEditar: () => void }) {
  const t = TONO[v.estado];
  const total = Math.max(v.periodo_meses * 30, 1);
  const pct = Math.max(0, Math.min(100, Math.round((v.dias_restantes / total) * 100)));
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <div className="min-w-0 flex-1 basis-48">
        <p className="text-sm font-bold text-gray-900 truncate">{v.nombre}{v.proveedor && <span className="font-normal text-gray-600"> · {v.proveedor}</span>}</p>
        <p className="text-xs text-gray-700">Vence el <b>{fmtFechaISO(v.vence_el)}</b> · cada {v.periodo_meses} mes{v.periodo_meses === 1 ? '' : 'es'}</p>
        <div className="mt-1.5 h-1.5 w-full max-w-xs rounded-full bg-gray-200 overflow-hidden" role="progressbar" aria-valuenow={Math.max(v.dias_restantes, 0)} aria-valuemin={0} aria-valuemax={total}>
          <div className={cn('h-full rounded-full', t.barra)} style={{ width: `${v.estado === 'vencido' ? 100 : pct}%` }} />
        </div>
      </div>
      <p className={cn('text-xl sm:text-2xl font-extrabold leading-tight tabular-nums', t.num)}>{textoDias(v.dias_restantes)}</p>
      <div className="flex items-center gap-2 w-full sm:w-auto">
        <button onClick={onRenovar} data-testid="venc-renovar"
          className={cn('h-10 flex-1 sm:flex-none px-4 rounded-lg text-sm font-bold text-white flex items-center justify-center gap-1.5',
            v.estado === 'ok' ? 'bg-gray-700 hover:bg-gray-800' : 'bg-red-600 hover:bg-red-700')}>
          <RefreshCw size={14} /> Registrar renovación
        </button>
        <button onClick={onEditar} className="h-10 w-10 shrink-0 rounded-lg border border-gray-300 text-gray-700 hover:bg-gray-100 flex items-center justify-center" aria-label={`Editar ${v.nombre}`}>
          <Pencil size={15} />
        </button>
      </div>
    </div>
  );
}

type Lugar = 'arriba' | 'normal';

/**
 * Vencimientos de la plataforma en el dashboard (solo admin). `lugar="arriba"` solo se dibuja si hay algo
 * en alerta / urgente / vencido (destacado, antes que todo); `lugar="normal"` es la tarjeta compacta cuando
 * está todo en orden o cuando todavía no se cargó nada.
 */
export function VencimientosPlataforma({ venc, lugar }: { venc: Venc; lugar: Lugar }) {
  const { esAdmin, items, recargar } = venc;
  const [renovando, setRenovando] = useState<Vencimiento | null>(null);
  const [editando, setEditando] = useState<Vencimiento | 'nuevo' | null>(null);
  const [historial, setHistorial] = useState(false);

  if (!esAdmin || items === null) return null;
  const urgentes = items.filter(i => i.estado !== 'ok');
  const hayAlarma = urgentes.length > 0;
  if ((lugar === 'arriba') !== hayAlarma) return null;

  const peor = items.some(i => i.estado === 'vencido') ? 'vencido' : items.some(i => i.estado === 'urgente') ? 'urgente' : hayAlarma ? 'alerta' : 'ok';
  const t = TONO[peor];

  const modales = (
    <>
      {renovando && <ModalRenovar v={renovando} onClose={() => setRenovando(null)} onHecho={recargar} />}
      {editando && <ModalVencimiento v={editando === 'nuevo' ? undefined : editando} onClose={() => setEditando(null)} onHecho={recargar} />}
      {historial && <ModalHistorial onClose={() => setHistorial(false)} />}
    </>
  );

  if (items.length === 0) {
    return (
      <div className="mb-5 rounded-xl border border-dashed border-gray-300 bg-white px-4 py-2.5 flex flex-wrap items-center gap-x-3 gap-y-2" data-testid="venc-vacio">
        <CalendarClock size={16} className="text-gray-500 shrink-0" />
        <p className="text-xs text-gray-700 flex-1 basis-56">Cargá el vencimiento de la plataforma para recibir avisos antes de que se venza.</p>
        <button onClick={() => setEditando('nuevo')} className="h-9 px-3 rounded-lg text-xs font-bold text-white bg-orange-600 hover:bg-orange-700 flex items-center gap-1.5">
          <Plus size={14} /> Agregar
        </button>
        {modales}
      </div>
    );
  }

  return (
    <section className={cn('mb-5 rounded-2xl border-2 overflow-hidden', t.borde, hayAlarma && 'shadow-xl')} data-testid="venc-tarjeta" aria-label="Vencimientos de la plataforma">
      <div className={cn('px-4 py-2.5 flex flex-wrap items-center gap-x-2.5 gap-y-1',
        hayAlarma ? (peor === 'alerta' ? 'bg-amber-500 text-white' : 'bg-red-700 text-white') : 'bg-gray-50 text-gray-800 border-b border-gray-200')}>
        {hayAlarma ? (peor === 'alerta' ? <BellRing size={18} className="shrink-0" /> : <AlertOctagon size={18} className="shrink-0" />) : <ShieldAlert size={16} className="shrink-0 text-gray-500" />}
        <h2 className={cn('font-extrabold basis-full sm:basis-0 sm:flex-1 min-w-0', hayAlarma ? 'text-sm' : 'text-xs uppercase tracking-wide')}>
          {hayAlarma ? 'IMPORTANTE — Renovación de la plataforma' : 'Vencimientos de la plataforma'}
        </h2>
        <button onClick={() => setHistorial(true)} className={cn('text-xs font-semibold flex items-center gap-1 px-2 py-1 rounded-md', hayAlarma ? 'hover:bg-white/20' : 'text-gray-700 hover:bg-gray-200')}>
          <History size={13} /> Historial
        </button>
        <button onClick={() => setEditando('nuevo')} className={cn('text-xs font-semibold flex items-center gap-1 px-2 py-1 rounded-md', hayAlarma ? 'hover:bg-white/20' : 'text-gray-700 hover:bg-gray-200')}>
          <Plus size={13} /> Agregar
        </button>
        <HelpButton topic="vencimientos" className={hayAlarma ? 'bg-white/90' : ''} />
      </div>
      <div className={cn('px-4 py-3 divide-y divide-black/5 space-y-3 [&>*:not(:first-child)]:pt-3', t.fondo)}>
        {items.map(v => <Fila key={v.id} v={v} onRenovar={() => setRenovando(v)} onEditar={() => setEditando(v)} />)}
      </div>
      {modales}
    </section>
  );
}
