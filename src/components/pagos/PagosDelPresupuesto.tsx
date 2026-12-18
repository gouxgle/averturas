import { useRef, useState } from 'react';
import { Send, Landmark, X, Loader2, Upload, Eye, Globe, MessageCircle } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { formatCurrency, formatDate, cn } from '@/lib/utils';
import { toastApiError } from '@/lib/apiError';
import { ComprobanteVisor } from './ComprobanteVisor';

export interface PagoDelPresupuesto {
  id: string; tipo: 'sena' | 'total'; monto: number; estado: string; canal?: 'mercadopago' | 'transferencia';
  origen?: 'portal' | 'whatsapp_operador'; nro_operacion?: string | null; motivo_rechazo?: string | null; informado_at?: string | null;
  mp_payment_id: string | null; medio: string | null; cuotas: number | null; comision: number | null; monto_neto: number | null;
  recibo_id: string | null; recibo_numero: string | null; created_at: string; aprobado_at: string | null;
}

const ESTADO: Record<string, { label: string; cls: string }> = {
  aprobado:    { label: 'Aprobado',     cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  pendiente:   { label: 'Pendiente',    cls: 'bg-gray-100 text-gray-700 border-gray-200' },
  informado:   { label: 'A verificar',  cls: 'bg-sky-50 text-sky-700 border-sky-200' },
  en_proceso:  { label: 'En proceso',   cls: 'bg-amber-50 text-amber-700 border-amber-200' },
  rechazado:   { label: 'Rechazado',    cls: 'bg-red-50 text-red-700 border-red-200' },
  cancelado:   { label: 'Cancelado',    cls: 'bg-gray-100 text-gray-600 border-gray-200' },
  reembolsado: { label: 'Reembolsado',  cls: 'bg-sky-50 text-sky-700 border-sky-200' },
  contracargo: { label: 'Contracargo',  cls: 'bg-red-50 text-red-700 border-red-200' },
};

/** Sección "Pagos online" del detalle de un presupuesto aprobado: lista de pagos (MP y transferencias) + link de pago + pago informado por WhatsApp. */
export function PagosDelPresupuesto({ operacionId, aprobado, saldo, pagos, onCambio }: {
  operacionId: string; aprobado: boolean; saldo: number; pagos: PagoDelPresupuesto[]; onCambio: () => void;
}) {
  const [enviando, setEnviando] = useState(false);
  const [registrando, setRegistrando] = useState(false);
  const [viendo, setViendo] = useState<string | null>(null);
  if (!aprobado && pagos.length === 0) return null;
  const hayInformado = pagos.some(p => p.estado === 'informado');

  async function enviarLink() {
    setEnviando(true);
    try { await api.post(`/pagos-online/operacion/${operacionId}/link-de-pago`, {}); toast.success('Link de pago enviado por WhatsApp'); }
    catch (e) { toastApiError(e, { fallback: 'No se pudo enviar el link de pago' }); }
    finally { setEnviando(false); }
  }

  return (
    <div className="px-5 py-3 border-t border-gray-200" data-testid="pagos-online">
      <div className="flex flex-col sm:flex-row sm:items-center gap-2 mb-2">
        <p className="text-[11px] font-bold uppercase tracking-wide text-gray-500 sm:flex-1">Pagos online</p>
        {aprobado && saldo > 0.01 && (<>
          <button onClick={enviarLink} disabled={enviando} data-testid="btn-link-de-pago"
            className="h-11 sm:h-auto flex items-center justify-center gap-1.5 px-3 sm:py-1.5 rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-semibold disabled:opacity-50">
            {enviando ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />} Enviar link de pago
          </button>
          <button onClick={() => setRegistrando(true)} disabled={hayInformado} title={hayInformado ? 'Ya hay una transferencia esperando verificación' : undefined} data-testid="btn-pago-informado"
            className="h-11 sm:h-auto flex items-center justify-center gap-1.5 px-3 sm:py-1.5 rounded-lg border border-sky-300 bg-sky-50 hover:bg-sky-100 text-sky-800 text-xs font-semibold disabled:opacity-50">
            <Landmark size={13} /> Registrar pago informado
          </button>
        </>)}
      </div>
      <div className="space-y-2">
        {pagos.map(pg => {
          const est = ESTADO[pg.estado] ?? { label: pg.estado, cls: 'bg-gray-100 text-gray-700 border-gray-200' };
          const transf = pg.canal === 'transferencia';
          const medio = transf
            ? ['Transferencia', pg.nro_operacion ? `Op. ${pg.nro_operacion}` : null].filter(Boolean).join(' · ')
            : [pg.medio, pg.cuotas && pg.cuotas > 1 ? `${pg.cuotas} cuotas` : pg.cuotas === 1 ? '1 pago' : null].filter(Boolean).join(' · ') || 'Mercado Pago';
          return (
            <div key={pg.id} className="rounded-xl border border-gray-200 px-3 py-2 flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="text-sm font-bold text-gray-800 tabular-nums">{formatCurrency(Number(pg.monto))}</span>
              <span className="text-xs text-gray-600">{pg.tipo === 'sena' ? 'Seña' : 'Pago total'}</span>
              <span className={cn('text-[11px] font-semibold px-2 py-0.5 rounded-full border', est.cls)}>{est.label}</span>
              <span className="text-[11px] text-gray-500">{formatDate(pg.aprobado_at ?? pg.informado_at ?? pg.created_at)}</span>
              {transf && pg.origen && (
                <span className="inline-flex items-center gap-1 text-[11px] text-gray-500">
                  {pg.origen === 'portal' ? <Globe size={11} /> : <MessageCircle size={11} />}{pg.origen === 'portal' ? 'Portal' : 'WhatsApp'}</span>
              )}
              <span className="text-xs text-gray-600 basis-full sm:basis-auto">{medio}</span>
              {pg.motivo_rechazo && <span className="text-xs text-red-600 italic basis-full">“{pg.motivo_rechazo}”</span>}
              {pg.comision != null && Number(pg.comision) > 0 && <span className="text-xs text-gray-600">Comisión {formatCurrency(Number(pg.comision))}</span>}
              {transf && pg.estado === 'informado' && (
                <button onClick={() => setViendo(pg.id)} className="text-xs font-semibold text-sky-700 flex items-center gap-1"><Eye size={12} /> Comprobante</button>
              )}
              {pg.recibo_numero && <span className="text-xs text-gray-700 sm:ml-auto">Recibo <span className="font-mono font-semibold">{pg.recibo_numero}</span></span>}
            </div>
          );
        })}
        {pagos.length === 0 && <p className="text-xs text-gray-500">Todavía no hay pagos online. Mandale el link al cliente o registrá el comprobante que te llegó por WhatsApp.</p>}
        {hayInformado && <p className="text-xs text-sky-700">Hay una transferencia esperando que un administrador la verifique (Recibos → Pagos a verificar).</p>}
      </div>
      {viendo && <ComprobanteVisor pagoId={viendo} cantidad={1} onClose={() => setViendo(null)} />}
      {registrando && <ModalPagoInformado operacionId={operacionId} saldo={saldo} onClose={() => setRegistrando(false)} onHecho={() => { setRegistrando(false); onCambio(); }} />}
    </div>
  );
}

function ModalPagoInformado({ operacionId, saldo, onClose, onHecho }: { operacionId: string; saldo: number; onClose: () => void; onHecho: () => void }) {
  const [archivo, setArchivo] = useState<File | null>(null);
  const [modo, setModo] = useState<'sena' | 'total' | 'otro'>('sena');
  const [monto, setMonto] = useState('');
  const [nro, setNro] = useState('');
  const [nota, setNota] = useState('');
  const [guardando, setGuardando] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  async function enviar() {
    if (!archivo) { toast.error('Adjuntá el comprobante (foto o PDF)'); return; }
    const fd = new FormData();
    fd.append('comprobante', archivo);
    if (modo === 'otro') {
      const m = Number(monto.replace(',', '.'));
      if (!Number.isFinite(m) || m <= 0) { toast.error('Ingresá el monto transferido'); return; }
      fd.append('monto', String(Math.round(m * 100) / 100));
    } else fd.append('tipo', modo);
    if (nro.trim()) fd.append('nro_operacion', nro.trim());
    if (nota.trim()) fd.append('nota', nota.trim());
    setGuardando(true);
    try {
      const token = sessionStorage.getItem('aberturas_token');
      const res = await fetch(`/api/pagos-online/operacion/${operacionId}/informar`, { method: 'POST', headers: token ? { Authorization: `Bearer ${token}` } : {}, body: fd });
      if (!res.ok) {
        const err = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(res.status === 413 ? 'El archivo es demasiado grande' : (err.error ?? 'No se pudo registrar el pago'));
      }
      toast.success('Pago registrado: quedó en "Pagos a verificar" para que un administrador lo confirme');
      onHecho();
    } catch (e) { toastApiError(e, { fallback: 'No se pudo registrar el pago' }); }
    finally { setGuardando(false); }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4 bg-black/60" onClick={onClose}>
      <div className="bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl w-full sm:max-w-lg max-h-[90dvh] overflow-y-auto" onClick={e => e.stopPropagation()} data-testid="modal-pago-informado">
        <div className="flex items-center gap-2 px-5 py-3 border-b border-gray-200 sticky top-0 bg-white z-10">
          <p className="font-bold text-gray-900 flex-1">Registrar pago informado</p>
          <button onClick={onClose} aria-label="Cerrar" className="h-9 w-9 flex items-center justify-center rounded-lg hover:bg-gray-100"><X size={18} /></button>
        </div>
        <div className="p-5 space-y-4">
          <p className="text-xs text-gray-600">Para el comprobante que el cliente mandó por WhatsApp. No cuenta como cobrado hasta que un administrador lo verifique en el banco. Saldo actual: <b>{formatCurrency(saldo)}</b>.</p>
          <input ref={input} type="file" accept="image/*,application/pdf" className="hidden" onChange={e => setArchivo(e.target.files?.[0] ?? null)} data-testid="input-comprobante" />
          <button onClick={() => input.current?.click()} className="w-full min-h-11 px-3 py-2 rounded-xl border-2 border-dashed border-gray-300 text-sm text-gray-700 flex items-center justify-center gap-2">
            <Upload size={15} /> {archivo ? archivo.name : 'Subir foto o PDF del comprobante'}
          </button>
          <div className="grid grid-cols-3 gap-2">
            {([['sena', 'Seña'], ['total', 'Total'], ['otro', 'Otro monto']] as const).map(([k, l]) => (
              <button key={k} onClick={() => setModo(k)} className={cn('h-11 rounded-xl border text-sm font-semibold', modo === k ? 'bg-gray-900 text-white border-gray-900' : 'border-gray-300 text-gray-700')}>{l}</button>
            ))}
          </div>
          {modo !== 'otro' && <p className="text-[11px] text-gray-500">El monto de la {modo === 'sena' ? 'seña' : 'cancelación total (con el descuento por transferencia si corresponde)'} lo calcula el sistema.</p>}
          {modo === 'otro' && (
            <label className="block text-xs font-semibold text-gray-700">Monto transferido
              <input inputMode="decimal" value={monto} onChange={e => setMonto(e.target.value)} className="mt-1 w-full h-11 px-3 border border-gray-300 rounded-xl text-base" /></label>
          )}
          <label className="block text-xs font-semibold text-gray-700">N° de operación (opcional)
            <input value={nro} onChange={e => setNro(e.target.value)} maxLength={100} className="mt-1 w-full h-11 px-3 border border-gray-300 rounded-xl text-base" /></label>
          <label className="block text-xs font-semibold text-gray-700">Nota (opcional)
            <textarea value={nota} onChange={e => setNota(e.target.value)} maxLength={500} rows={2} className="mt-1 w-full px-3 py-2 border border-gray-300 rounded-xl text-base" /></label>
          <div className="flex flex-col-reverse sm:flex-row gap-2">
            <button onClick={onClose} className="h-11 flex-1 rounded-xl border border-gray-300 text-sm font-semibold text-gray-700">Cancelar</button>
            <button onClick={enviar} disabled={guardando} className="h-11 flex-1 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-sm font-semibold disabled:opacity-50">{guardando ? 'Guardando…' : 'Registrar'}</button>
          </div>
        </div>
      </div>
    </div>
  );
}
