import { CheckCircle2, MessageSquareWarning, AlertTriangle } from 'lucide-react';
import { cn } from '@/lib/utils';
import { dniEsValido } from '@/lib/servicios';

export type Conformidad = 'conforme' | 'con_observaciones';
const MOTIVOS_SIN_FIRMA = ['Cliente ausente (firmó otra persona de palabra)', 'Se negó a firmar'];

// Conformidad del cliente (conforme / con observaciones), aclaración y DNI. Lo comparten la firma de una visita ya
// cargada (FirmaServicio) y la visita en el domicilio (VisitaEnSitio).
export function ConformidadCampos({ conformidad, onConformidad, obs, onObs, nombre, onNombre, dni, onDni, idPrefix }: {
  conformidad: Conformidad; onConformidad: (c: Conformidad) => void; obs: string; onObs: (s: string) => void;
  nombre: string; onNombre: (s: string) => void; dni: string; onDni: (s: string) => void; idPrefix: string;
}) {
  return (
    <>
      <div>
        <p className="text-xs font-semibold text-gray-700 mb-1.5">El cliente recibió el servicio</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <button type="button" onClick={() => onConformidad('conforme')} aria-pressed={conformidad === 'conforme'} data-testid="conformidad-conforme"
            className={cn('h-12 px-3 rounded-xl border-2 text-sm font-bold flex items-center justify-center gap-2',
              conformidad === 'conforme' ? 'border-emerald-500 bg-emerald-50 text-emerald-800' : 'border-gray-200 text-gray-700')}>
            <CheckCircle2 size={17} /> Conforme
          </button>
          <button type="button" onClick={() => onConformidad('con_observaciones')} aria-pressed={conformidad === 'con_observaciones'} data-testid="conformidad-obs"
            className={cn('h-12 px-3 rounded-xl border-2 text-sm font-bold flex items-center justify-center gap-2',
              conformidad === 'con_observaciones' ? 'border-amber-500 bg-amber-50 text-amber-800' : 'border-gray-200 text-gray-700')}>
            <MessageSquareWarning size={17} /> Con observaciones
          </button>
        </div>
        {conformidad === 'con_observaciones' && (
          <textarea value={obs} onChange={e => onObs(e.target.value)} rows={3} maxLength={2000} autoFocus placeholder="¿Qué observa el cliente?"
            className="mt-2 w-full border border-gray-300 rounded-xl px-3 py-2 text-base focus:outline-none focus:ring-2 focus:ring-amber-400" />
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-5 gap-3">
        <div className="sm:col-span-3">
          <label htmlFor={`${idPrefix}-nombre`} className="block text-xs font-semibold text-gray-700 mb-1">Recibe (aclaración)</label>
          <input id={`${idPrefix}-nombre`} value={nombre} onChange={e => onNombre(e.target.value)} maxLength={120} autoComplete="off" placeholder="Nombre y apellido"
            className="w-full h-11 border border-gray-300 rounded-xl px-3 text-base focus:outline-none focus:ring-2 focus:ring-teal-500" />
        </div>
        <div className="sm:col-span-2">
          <label htmlFor={`${idPrefix}-dni`} className="block text-xs font-semibold text-gray-700 mb-1">DNI <span className="font-normal text-gray-500">(opcional)</span></label>
          <input id={`${idPrefix}-dni`} value={dni} onChange={e => onDni(e.target.value.replace(/\D/g, '').slice(0, 11))} inputMode="numeric" autoComplete="off" placeholder="Solo números"
            className={cn('w-full h-11 border rounded-xl px-3 text-base focus:outline-none focus:ring-2', dniEsValido(dni) ? 'border-gray-300 focus:ring-teal-500' : 'border-red-400 focus:ring-red-400')} />
        </div>
      </div>
    </>
  );
}

// Pantalla roja "¿guardar sin firma?" con los motivos (el cliente no estaba o se negó).
export function MotivosSinFirma({ motivo, onMotivo, otro, onOtro }: {
  motivo: string; onMotivo: (m: string) => void; otro: string; onOtro: (s: string) => void;
}) {
  return (
    <div className="flex-1 overflow-y-auto p-4 space-y-4 bg-red-50/40">
      <div className="flex gap-3 p-3 rounded-xl bg-red-50 border border-red-200 text-red-800">
        <AlertTriangle size={18} className="shrink-0 mt-0.5" />
        <div>
          <p className="font-semibold text-sm">¿Guardar sin firma del cliente?</p>
          <p className="text-xs mt-0.5">La ficha queda con el motivo. La conformidad y la aclaración se guardan igual.</p>
        </div>
      </div>
      <div className="grid grid-cols-1 gap-2">
        {[...MOTIVOS_SIN_FIRMA, 'Otro'].map(m => (
          <button key={m} type="button" onClick={() => onMotivo(m)}
            className={cn('h-11 px-3 rounded-xl border-2 text-left text-sm font-medium', motivo === m ? 'border-red-400 bg-red-50 text-red-800' : 'border-gray-200 bg-white text-gray-700')}>
            {m}
          </button>
        ))}
      </div>
      {motivo === 'Otro' && (
        <input value={otro} onChange={e => onOtro(e.target.value)} autoFocus maxLength={300} placeholder="Contá brevemente qué pasó"
          className="w-full h-11 border border-gray-300 rounded-xl px-3 text-base focus:outline-none focus:ring-2 focus:ring-red-400" />
      )}
    </div>
  );
}
