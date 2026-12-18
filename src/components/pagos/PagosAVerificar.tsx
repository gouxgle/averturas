import { useState, useEffect } from 'react';
import { Landmark, Eye, Check, X, AlertTriangle, Loader2, MessageCircle, Globe, FileText } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { formatCurrency, formatDate, fechaDiaAR, cn } from '@/lib/utils';
import { toastApiError } from '@/lib/apiError';
import { ComprobanteVisor } from './ComprobanteVisor';

export interface PagoAVerificar {
  id: string; operacion_id: string; numero: string; tipo: 'sena' | 'total'; estado: 'informado' | 'aprobado' | 'rechazado';
  monto: number; monto_lista: number; monto_esperado: number; saldo: number; descuento_pct: number;
  nro_operacion: string | null; informado_at: string | null; created_at: string; origen: 'portal' | 'whatsapp_operador';
  verificado_at: string | null; motivo_rechazo: string | null; recibo_id: string | null; recibo_numero: string | null;
  verificado_por_nombre: string | null; comprobantes: number; comprobante_repetido: boolean;
  cliente: { nombre: string | null; apellido: string | null; razon_social: string | null; tipo_persona: string; telefono: string | null };
}

const nombreDe = (c: PagoAVerificar['cliente']) =>
  c.tipo_persona === 'juridica' ? (c.razon_social ?? '—') : `${c.nombre ?? ''} ${c.apellido ?? ''}`.trim() || '—';
const pro = (n: string) => n.replace(/^OP-/, 'PRO-');
const difiere = (p: PagoAVerificar) => Math.abs(p.monto - p.monto_esperado) > 0.01;

const MOTIVOS: { key: 'no_llego' | 'monto_distinto' | 'ilegible' | 'otro'; label: string }[] = [
  { key: 'no_llego', label: 'La transferencia no llegó a la cuenta' },
  { key: 'monto_distinto', label: 'El monto no coincide' },
  { key: 'ilegible', label: 'El comprobante no se lee / está incompleto' },
  { key: 'otro', label: 'Otro motivo (lo escribo)' },
];

const WA_TXT: Record<string, string> = {
  enviado: 'Se avisó al cliente por WhatsApp.', fallo: 'No se pudo avisar por WhatsApp: avisale vos.', sin_telefono: 'El cliente no tiene teléfono: avisale vos.',
};

export function PagosAVerificar({ esAdmin, onCambio }: { esAdmin: boolean; onCambio: () => void }) {
  const [historial, setHistorial] = useState(false);
  const [lista, setLista] = useState<PagoAVerificar[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [recarga, setRecarga] = useState(0);
  useEffect(() => {
    let vigente = true;
    api.get<PagoAVerificar[]>(`/pagos-online/a-verificar${historial ? '?historial=1' : ''}`)
      .then(l => { if (vigente) { setLista(l); setError(null); } })
      .catch(e => { if (vigente) setError(e instanceof Error ? e.message : 'No se pudo cargar'); });
    return () => { vigente = false; };
  }, [historial, recarga]);
  const [viendo, setViendo] = useState<PagoAVerificar | null>(null);
  const [confirmando, setConfirmando] = useState<PagoAVerificar | null>(null);
  const [rechazando, setRechazando] = useState<PagoAVerificar | null>(null);

  const recargar = () => { setRecarga(n => n + 1); onCambio(); };

  return (
    <div className="space-y-3" data-testid="pagos-a-verificar">
      <div className="bg-white rounded-2xl border border-gray-400 shadow-lg px-4 py-3 flex flex-wrap items-center gap-2">
        {[{ k: false, l: 'A verificar' }, { k: true, l: 'Historial' }].map(t => (
          <button key={String(t.k)} onClick={() => { setHistorial(t.k); setLista(null); }}
            className={cn('px-3 py-1.5 rounded-lg text-xs font-medium', historial === t.k ? 'bg-gray-900 text-white' : 'text-gray-600 hover:bg-gray-100')}>{t.l}</button>
        ))}
        {!esAdmin && !historial && <p className="text-xs text-gray-500 basis-full sm:basis-auto sm:ml-auto">Solo un administrador confirma o rechaza.</p>}
      </div>

      <div className="bg-white rounded-2xl border border-gray-400 shadow-lg">
        {error ? <p className="p-6 text-sm text-red-600">{error}</p>
          : !lista ? <div className="p-8 text-center text-gray-500"><Loader2 className="animate-spin inline" /></div>
          : lista.length === 0 ? (
            <div className="p-10 text-center text-sm text-gray-500">
              <Landmark size={28} className="mx-auto mb-2 text-gray-300" />
              {historial ? 'Todavía no hay pagos verificados.' : 'No hay transferencias esperando verificación.'}
            </div>
          ) : (
            <ul className="divide-y divide-gray-200">
              {lista.map(p => (
                <li key={p.id} className="px-3 sm:px-4 py-3 flex flex-col lg:flex-row lg:items-center gap-2 lg:gap-4" data-testid="pago-a-verificar">
                  <div className="min-w-0 lg:w-56">
                    <p className="text-sm font-bold text-gray-900 truncate">{nombreDe(p.cliente)}</p>
                    <p className="text-xs text-gray-600"><span className="font-mono font-semibold">{pro(p.numero)}</span> · {p.tipo === 'sena' ? 'Seña' : 'Pago total'}</p>
                  </div>
                  <div className="flex-1 min-w-0 grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-1 text-xs">
                    <div><p className="text-[10px] uppercase font-bold text-gray-400">Informado</p>
                      <p className="text-sm font-bold tabular-nums text-gray-900">{formatCurrency(p.monto)}</p></div>
                    <div><p className="text-[10px] uppercase font-bold text-gray-400">{p.estado === 'informado' ? 'Esperado hoy' : 'Estado'}</p>
                      {p.estado === 'informado'
                        ? <p className={cn('text-sm font-bold tabular-nums', difiere(p) ? 'text-red-600' : 'text-gray-700')}>
                            {formatCurrency(p.monto_esperado)}{difiere(p) && <AlertTriangle size={12} className="inline ml-1" />}</p>
                        : <p className={cn('text-sm font-bold', p.estado === 'aprobado' ? 'text-emerald-700' : 'text-red-600')}>
                            {p.estado === 'aprobado' ? `Confirmado${p.recibo_numero ? ` · ${p.recibo_numero}` : ''}` : 'Rechazado'}</p>}
                    </div>
                    <div><p className="text-[10px] uppercase font-bold text-gray-400">N° operación</p>
                      <p className="text-gray-700 truncate">{p.nro_operacion || '—'}</p></div>
                    <div><p className="text-[10px] uppercase font-bold text-gray-400">{p.estado === 'informado' ? 'Informado' : 'Verificado'}</p>
                      <p className="text-gray-700">{formatDate(p.verificado_at ?? p.informado_at ?? p.created_at)}</p></div>
                    <div className="col-span-2 sm:col-span-4 flex flex-wrap items-center gap-1.5">
                      <span className={cn('inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full border',
                        p.origen === 'portal' ? 'bg-sky-50 text-sky-700 border-sky-200' : 'bg-emerald-50 text-emerald-700 border-emerald-200')}>
                        {p.origen === 'portal' ? <Globe size={11} /> : <MessageCircle size={11} />}{p.origen === 'portal' ? 'Portal' : 'WhatsApp'}
                      </span>
                      {p.descuento_pct > 0 && <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full border bg-amber-50 text-amber-700 border-amber-200">
                        Descuento {p.descuento_pct}% (lista {formatCurrency(p.monto_lista)})</span>}
                      {p.comprobante_repetido && <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full border bg-red-50 text-red-700 border-red-300">
                        <AlertTriangle size={11} /> Comprobante repetido</span>}
                      {p.estado === 'informado' && difiere(p) && <span className="text-[11px] text-red-600 font-medium">Saldo actual {formatCurrency(p.saldo)}</span>}
                      {p.motivo_rechazo && <span className="text-[11px] text-gray-600 italic">“{p.motivo_rechazo}”</span>}
                      {p.verificado_por_nombre && <span className="text-[11px] text-gray-500">por {p.verificado_por_nombre}</span>}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2 lg:justify-end">
                    {p.comprobantes > 0 && (
                      <button onClick={() => setViendo(p)} className="h-11 lg:h-9 flex-1 lg:flex-none px-3 rounded-lg border border-gray-300 text-xs font-semibold text-gray-700 flex items-center justify-center gap-1.5">
                        <Eye size={14} /> Ver comprobante
                      </button>
                    )}
                    {esAdmin && p.estado === 'informado' && (<>
                      <button onClick={() => setConfirmando(p)} data-testid="btn-confirmar-pago"
                        className="h-11 lg:h-9 flex-1 lg:flex-none px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold flex items-center justify-center gap-1.5">
                        <Check size={14} /> Confirmar pago
                      </button>
                      <button onClick={() => setRechazando(p)} data-testid="btn-rechazar-pago"
                        className="h-11 lg:h-9 flex-1 lg:flex-none px-3 rounded-lg border border-red-300 bg-red-50 text-red-700 text-xs font-semibold flex items-center justify-center gap-1.5">
                        <X size={14} /> Rechazar
                      </button>
                    </>)}
                  </div>
                </li>
              ))}
            </ul>
          )}
      </div>

      {viendo && <ComprobanteVisor pagoId={viendo.id} cantidad={viendo.comprobantes} titulo={`${nombreDe(viendo.cliente)} · ${pro(viendo.numero)}`} onClose={() => setViendo(null)} />}
      {confirmando && <ModalConfirmar pago={confirmando} onClose={() => setConfirmando(null)} onHecho={() => { setConfirmando(null); recargar(); }} onVer={() => setViendo(confirmando)} />}
      {rechazando && <ModalRechazar pago={rechazando} onClose={() => setRechazando(null)} onHecho={() => { setRechazando(null); recargar(); }} />}
    </div>
  );
}

function Modal({ titulo, onClose, children }: { titulo: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4 bg-black/60" onClick={onClose}>
      <div className="bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl w-full sm:max-w-lg max-h-[90dvh] overflow-y-auto" onClick={e => e.stopPropagation()}>
        <div className="flex items-center gap-2 px-5 py-3 border-b border-gray-200 sticky top-0 bg-white z-10">
          <p className="font-bold text-gray-900 flex-1">{titulo}</p>
          <button onClick={onClose} aria-label="Cerrar" className="h-9 w-9 flex items-center justify-center rounded-lg hover:bg-gray-100"><X size={18} /></button>
        </div>
        <div className="p-5 space-y-4">{children}</div>
      </div>
    </div>
  );
}

const inputCls = 'w-full h-11 px-3 border border-gray-300 rounded-xl text-base focus:outline-none focus:ring-2 focus:ring-emerald-400';

function ModalConfirmar({ pago, onClose, onHecho, onVer }: { pago: PagoAVerificar; onClose: () => void; onHecho: () => void; onVer: () => void }) {
  const [monto, setMonto] = useState(String(pago.monto));
  const [fecha, setFecha] = useState(fechaDiaAR(new Date()));
  const [nro, setNro] = useState(pago.nro_operacion ?? '');
  const [nota, setNota] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [exceso, setExceso] = useState<number | null>(null);

  async function enviar(aceptar: boolean) {
    const m = Number(monto.replace(',', '.'));
    if (!Number.isFinite(m) || m <= 0) { toast.error('Ingresá el monto que figura en el banco'); return; }
    setGuardando(true);
    try {
      const r = await api.post<{ recibo: { id: string; numero: string }; whatsapp: string }>(`/pagos-online/${pago.id}/confirmar`, {
        monto: Math.round(m * 100) / 100, fecha, nro_operacion: nro.trim() || undefined, nota: nota.trim() || undefined,
        ...(aceptar ? { aceptar_excedente: true } : {}),
      });
      toast.success(`Pago confirmado: recibo ${r.recibo.numero}. ${WA_TXT[r.whatsapp] ?? ''}`, { duration: 8000 });
      onHecho();
    } catch (e) {
      const datos = (e as { datos?: { codigo?: string; saldo?: number } }).datos;
      if (datos?.codigo === 'excede_saldo') setExceso(Number(datos.saldo ?? 0));
      else toastApiError(e, { fallback: 'No se pudo confirmar el pago' });
    } finally { setGuardando(false); }
  }

  return (
    <Modal titulo="Confirmar pago" onClose={onClose}>
      <div className="rounded-xl bg-gray-50 border border-gray-200 px-3 py-2 text-sm">
        <p className="font-semibold text-gray-900">{nombreDe(pago.cliente)} · <span className="font-mono">{pro(pago.numero)}</span></p>
        <p className="text-xs text-gray-600">Informó {formatCurrency(pago.monto)} · esperado hoy {formatCurrency(pago.monto_esperado)}</p>
        {pago.comprobantes > 0 && <button onClick={onVer} className="mt-1 text-xs font-semibold text-sky-700 flex items-center gap-1"><FileText size={12} /> Ver comprobante</button>}
      </div>
      <p className="text-xs text-gray-600">Confirmá solo si ya viste la plata en el homebanking. Se crea el recibo de transferencia y se le avisa al cliente.</p>
      <label className="block text-xs font-semibold text-gray-700">Monto recibido en el banco
        <input inputMode="decimal" value={monto} onChange={e => { setMonto(e.target.value); setExceso(null); }} className={cn(inputCls, 'mt-1')} data-testid="confirmar-monto" />
      </label>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label className="block text-xs font-semibold text-gray-700">Fecha
          <input type="date" value={fecha} onChange={e => setFecha(e.target.value)} className={cn(inputCls, 'mt-1')} /></label>
        <label className="block text-xs font-semibold text-gray-700">N° de operación
          <input value={nro} onChange={e => setNro(e.target.value)} maxLength={100} className={cn(inputCls, 'mt-1')} /></label>
      </div>
      <label className="block text-xs font-semibold text-gray-700">Nota (opcional)
        <textarea value={nota} onChange={e => setNota(e.target.value)} maxLength={500} rows={2} className={cn(inputCls, 'mt-1 h-auto py-2')} /></label>
      {exceso != null && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900" data-testid="aviso-excedente">
          <p className="font-bold flex items-center gap-1.5"><AlertTriangle size={15} /> El monto supera el saldo del presupuesto</p>
          <p className="text-xs mt-1">Saldo actual: <b>{formatCurrency(exceso)}</b>. Si confirmás, el recibo sale por el total y queda una tarea para devolver la diferencia o dejarla a favor del cliente.</p>
          <button onClick={() => enviar(true)} disabled={guardando}
            className="mt-2 h-11 w-full rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-sm font-semibold disabled:opacity-50">Aceptar el excedente y confirmar</button>
        </div>
      )}
      <div className="flex flex-col-reverse sm:flex-row gap-2">
        <button onClick={onClose} className="h-11 flex-1 rounded-xl border border-gray-300 text-sm font-semibold text-gray-700">Cancelar</button>
        <button onClick={() => enviar(false)} disabled={guardando || exceso != null} data-testid="confirmar-enviar"
          className="h-11 flex-1 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold disabled:opacity-50">
          {guardando ? 'Confirmando…' : 'Confirmar pago'}</button>
      </div>
    </Modal>
  );
}

function ModalRechazar({ pago, onClose, onHecho }: { pago: PagoAVerificar; onClose: () => void; onHecho: () => void }) {
  const [motivo, setMotivo] = useState<typeof MOTIVOS[number]['key']>('no_llego');
  const [detalle, setDetalle] = useState('');
  const [guardando, setGuardando] = useState(false);

  async function enviar() {
    if (motivo === 'otro' && detalle.trim().length < 3) { toast.error('Escribí el motivo para el cliente'); return; }
    setGuardando(true);
    try {
      const r = await api.post<{ whatsapp: string }>(`/pagos-online/${pago.id}/rechazar`, { motivo, detalle: detalle.trim() || undefined });
      toast.success(`Pago rechazado. ${WA_TXT[r.whatsapp] ?? ''}`, { duration: 8000 });
      onHecho();
    } catch (e) { toastApiError(e, { fallback: 'No se pudo rechazar el pago' }); }
    finally { setGuardando(false); }
  }

  return (
    <Modal titulo="Rechazar pago" onClose={onClose}>
      <p className="text-sm text-gray-700">{nombreDe(pago.cliente)} · <span className="font-mono">{pro(pago.numero)}</span> · {formatCurrency(pago.monto)}</p>
      <p className="text-xs text-gray-600">Se le avisa al cliente por WhatsApp con el motivo y un link para volver a pagar.</p>
      <div className="space-y-2">
        {MOTIVOS.map(m => (
          <label key={m.key} className={cn('flex items-center gap-2 min-h-11 px-3 rounded-xl border text-sm cursor-pointer', motivo === m.key ? 'border-red-400 bg-red-50' : 'border-gray-200')}>
            <input type="radio" name="motivo" checked={motivo === m.key} onChange={() => setMotivo(m.key)} /> {m.label}
          </label>
        ))}
      </div>
      <label className="block text-xs font-semibold text-gray-700">{motivo === 'otro' ? 'Motivo (se lo mostramos al cliente)' : 'Detalle (opcional)'}
        <textarea value={detalle} onChange={e => setDetalle(e.target.value)} maxLength={300} rows={2} className={cn(inputCls, 'mt-1 h-auto py-2')} /></label>
      <div className="flex flex-col-reverse sm:flex-row gap-2">
        <button onClick={onClose} className="h-11 flex-1 rounded-xl border border-gray-300 text-sm font-semibold text-gray-700">Cancelar</button>
        <button onClick={enviar} disabled={guardando} data-testid="rechazar-enviar"
          className="h-11 flex-1 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-semibold disabled:opacity-50">{guardando ? 'Rechazando…' : 'Rechazar pago'}</button>
      </div>
    </Modal>
  );
}
