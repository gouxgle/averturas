import { useEffect, useState } from 'react';
import { Save, Landmark, Info } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { toastApiError } from '@/lib/apiError';
import { cn } from '@/lib/utils';
import { cuitValido } from '@/lib/cuit';
import { cbuValido, aliasValido, normalizarCbu } from '@/lib/cbu';
import { Switch, inputCls } from '@/pages/PanelMercadoPago';

// Configuración > Transferencia bancaria (solo admin). Misma API que Mercado Pago
// (/cobros-online/config); acá se guarda solo la sección `transferencia`.

interface TransfConfig {
  habilitado: boolean; descuento_pct: number;
  banco: string | null; titular: string | null; cuit: string | null; cbu: string | null; alias: string | null;
}

function formatearCuit(v: string): string {
  const c = v.replace(/\D/g, '').slice(0, 11);
  if (c.length <= 2) return c;
  if (c.length <= 10) return `${c.slice(0, 2)}-${c.slice(2)}`;
  return `${c.slice(0, 2)}-${c.slice(2, 10)}-${c.slice(10)}`;
}

function Campo({ label, error, ayuda, children }: { label: string; error?: string | null; ayuda?: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="block">
        <span className="block text-xs font-medium text-gray-600 mb-1">{label}</span>
        {children}
      </label>
      {error ? <p className="text-[11px] text-red-600 mt-1">{error}</p>
        : ayuda ? <p className="text-[11px] text-gray-500 mt-1">{ayuda}</p> : null}
    </div>
  );
}

export function PanelTransferencia() {
  const [cargado, setCargado] = useState(false);
  const [habilitado, setHabilitado] = useState(false);
  const [banco, setBanco] = useState('');
  const [titular, setTitular] = useState('');
  const [cuit, setCuit] = useState('');
  const [cbu, setCbu] = useState('');
  const [alias, setAlias] = useState('');
  const [descuento, setDescuento] = useState('0');
  const [guardando, setGuardando] = useState(false);

  function aplicar(t: TransfConfig) {
    setHabilitado(t.habilitado);
    setBanco(t.banco ?? ''); setTitular(t.titular ?? '');
    setCuit(t.cuit ?? ''); setCbu(t.cbu ?? ''); setAlias(t.alias ?? '');
    setDescuento(String(t.descuento_pct ?? 0));
    setCargado(true);
  }

  useEffect(() => {
    api.get<{ transferencia: TransfConfig }>('/cobros-online/config').then(c => aplicar(c.transferencia)).catch(e => toastApiError(e));
  }, []);

  if (!cargado) return <p className="text-sm text-gray-600 py-4">Cargando...</p>;

  const desc = Number(descuento);
  const errCuit = cuit.trim() && !cuitValido(cuit) ? 'CUIT inválido' : null;
  const errCbu = cbu.trim() && !cbuValido(cbu) ? 'CBU inválido: deben ser 22 dígitos con sus dígitos verificadores' : null;
  const errAlias = alias.trim() && !aliasValido(alias) ? 'Alias inválido: 6 a 20 caracteres (letras, números, punto o guion)' : null;
  const errDesc = descuento.trim() === '' || !Number.isFinite(desc) || desc < 0 || desc > 50 ? 'Entre 0 y 50' : null;
  const faltaParaActivar = habilitado && (!titular.trim() || !(cbu.trim() || alias.trim()))
    ? 'Para activar la transferencia cargá el titular y el CBU o el alias' : null;
  const hayError = !!(errCuit || errCbu || errAlias || errDesc || faltaParaActivar);

  async function guardar() {
    if (hayError) { toast.error(errCuit || errCbu || errAlias || errDesc || faltaParaActivar || 'Revisá los datos'); return; }
    setGuardando(true);
    try {
      const r = await api.put<{ transferencia: TransfConfig }>('/cobros-online/config', {
        transferencia: {
          habilitado, descuento_pct: desc,
          banco: banco.trim() || null, titular: titular.trim() || null,
          cuit: cuit.trim() || null, cbu: cbu.trim() ? normalizarCbu(cbu) : null, alias: alias.trim() || null,
        },
      });
      toast.success('Configuración de transferencia guardada');
      aplicar(r.transferencia);
    } catch (e) { toastApiError(e); } finally { setGuardando(false); }
  }

  const hayVista = !!(titular.trim() || cbu.trim() || alias.trim() || banco.trim());

  return (
    <div className="space-y-4 max-w-xl">
      <div className="rounded-xl border border-gray-200 p-3 sm:p-4 space-y-1">
        <Switch checked={habilitado} onChange={setHabilitado}
          label="Aceptar pagos por transferencia"
          desc="El cliente ve los datos de la cuenta en el link de la proforma aprobada y sube el comprobante." />
        {faltaParaActivar && <p className="text-xs text-amber-700">{faltaParaActivar}</p>}
      </div>

      <div className="rounded-xl border border-gray-200 p-3 sm:p-4 space-y-3">
        <h3 className="flex items-center gap-2 text-sm font-bold text-gray-800">
          <Landmark size={16} className="text-sky-700" /> Datos de la cuenta
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Campo label="Banco">
            <input type="text" maxLength={80} value={banco} onChange={e => setBanco(e.target.value)} className={inputCls} />
          </Campo>
          <Campo label="Titular de la cuenta">
            <input type="text" maxLength={120} value={titular} onChange={e => setTitular(e.target.value)} className={inputCls} />
          </Campo>
          <Campo label="CUIT" error={errCuit}>
            <input type="text" inputMode="numeric" value={cuit} onChange={e => setCuit(formatearCuit(e.target.value))}
              placeholder="20-12345678-9" className={cn(inputCls, errCuit && 'border-red-400')} />
          </Campo>
          <Campo label="CBU (22 dígitos)" error={errCbu}>
            <input type="text" inputMode="numeric" maxLength={30} value={cbu} onChange={e => setCbu(e.target.value)}
              className={cn(inputCls, 'font-mono', errCbu && 'border-red-400')} />
          </Campo>
          <Campo label="Alias" error={errAlias}>
            <input type="text" maxLength={30} value={alias} onChange={e => setAlias(e.target.value)}
              className={cn(inputCls, errAlias && 'border-red-400')} />
          </Campo>
          <Campo label="% de descuento general por transferencia" error={errDesc}>
            <input type="number" inputMode="decimal" min={0} max={50} step="0.5" value={descuento}
              onChange={e => setDescuento(e.target.value)} className={cn(inputCls, errDesc && 'border-red-400')} />
          </Campo>
        </div>
        <p className="text-[11px] text-gray-500">
          El descuento general se usa cuando el presupuesto no tiene una forma de pago alternativa "Transferencia".
          Aplica solo al pagar el total y solo sobre los productos (no instalación ni envío). 0 = sin descuento.
        </p>
        <div className="flex items-start gap-2 rounded-lg bg-sky-50 border border-sky-200 px-3 py-2 text-xs text-sky-800">
          <Info size={14} className="shrink-0 mt-0.5" />
          <span>El % de seña se configura en Mercado Pago y vale para ambos medios.</span>
        </div>
      </div>

      {hayVista && (
        <div className="rounded-xl border border-dashed border-gray-300 bg-gray-50/60 p-3 sm:p-4">
          <p className="text-xs font-semibold text-gray-600 mb-2">Así lo ve el cliente</p>
          <dl className="text-sm text-gray-800 space-y-0.5 break-words">
            {banco.trim() && <div><dt className="inline text-gray-500">Banco: </dt><dd className="inline">{banco.trim()}</dd></div>}
            {titular.trim() && <div><dt className="inline text-gray-500">Titular: </dt><dd className="inline">{titular.trim()}</dd></div>}
            {cuit.trim() && <div><dt className="inline text-gray-500">CUIT: </dt><dd className="inline">{cuit.trim()}</dd></div>}
            {cbu.trim() && <div><dt className="inline text-gray-500">CBU: </dt><dd className="inline font-mono">{normalizarCbu(cbu)}</dd></div>}
            {alias.trim() && <div><dt className="inline text-gray-500">Alias: </dt><dd className="inline font-semibold">{alias.trim()}</dd></div>}
          </dl>
        </div>
      )}

      <button onClick={guardar} disabled={guardando}
        className="inline-flex items-center justify-center gap-2 h-11 sm:h-9 px-4 rounded-lg bg-sky-700 text-sm font-semibold text-white hover:bg-sky-800 disabled:opacity-50 w-full sm:w-auto">
        <Save size={15} /> {guardando ? 'Guardando…' : 'Guardar'}
      </button>
    </div>
  );
}
