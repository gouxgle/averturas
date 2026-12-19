import { useEffect, useState } from 'react';
import { CheckCircle2, XCircle, AlertTriangle, Save, CreditCard } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { toastApiError } from '@/lib/apiError';
import { cn } from '@/lib/utils';

// Configuración > Mercado Pago (solo admin). Las credenciales NO se cargan acá: las pone el
// técnico en el servidor; este panel solo muestra si están y maneja las opciones de cobro.

interface MpConfig {
  habilitado: boolean; sena_pct: number; cuotas_max: number; enviar_recibo_whatsapp: boolean;
  credenciales: { configuradas: boolean; modo: 'prueba' | 'produccion' | null; webhook_secret: boolean };
}

export const inputCls = 'w-full px-3 py-2 border border-gray-300 rounded-lg text-base sm:text-sm focus:outline-none focus:ring-2 focus:ring-sky-400 bg-white';

export function Switch({ checked, onChange, disabled, label, desc }: {
  checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string; desc?: string;
}) {
  return (
    <div className={cn('flex items-center justify-between gap-3 py-2', disabled && 'opacity-60')}>
      <div className="min-w-0">
        <p className="text-sm font-semibold text-gray-800">{label}</p>
        {desc && <p className="text-xs text-gray-600 mt-0.5">{desc}</p>}
      </div>
      <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn('relative shrink-0 w-12 h-7 rounded-full transition-colors disabled:cursor-not-allowed',
          checked ? 'bg-emerald-600' : 'bg-gray-300')}>
        <span className={cn('absolute top-0.5 left-0.5 w-6 h-6 rounded-full bg-white shadow transition-transform',
          checked && 'translate-x-5')} />
      </button>
    </div>
  );
}

function Estado({ ok, texto }: { ok: boolean; texto: string }) {
  const Icon = ok ? CheckCircle2 : XCircle;
  return (
    <span className="inline-flex items-center gap-1.5 text-sm text-gray-800">
      <Icon size={15} className={ok ? 'text-emerald-600' : 'text-red-500'} />{texto}
    </span>
  );
}

export function PanelMercadoPago() {
  const [cfg, setCfg] = useState<MpConfig | null>(null);
  const [habilitado, setHabilitado] = useState(false);
  const [senaPct, setSenaPct] = useState('30');
  const [cuotasMax, setCuotasMax] = useState('3');
  const [enviarRecibo, setEnviarRecibo] = useState(true);
  const [guardando, setGuardando] = useState(false);

  function aplicar(c: MpConfig) {
    setCfg(c);
    setHabilitado(c.habilitado);
    setSenaPct(String(c.sena_pct));
    setCuotasMax(String(c.cuotas_max));
    setEnviarRecibo(c.enviar_recibo_whatsapp);
  }

  useEffect(() => {
    api.get<MpConfig>('/mercadopago/config').then(aplicar).catch(e => toastApiError(e));
  }, []);

  if (!cfg) return <p className="text-sm text-gray-600 py-4">Cargando...</p>;

  const cred = cfg.credenciales;
  const faltan = !cred.configuradas || !cred.webhook_secret;
  const pct = Number(senaPct);
  const cuotas = Number(cuotasMax);
  const pctOk = Number.isInteger(pct) && pct >= 1 && pct <= 100;
  const cuotasOk = Number.isInteger(cuotas) && cuotas >= 1 && cuotas <= 12;

  async function guardar() {
    if (!pctOk || !cuotasOk) { toast.error('Revisá el % de seña (1 a 100) y las cuotas (1 a 12)'); return; }
    setGuardando(true);
    try {
      await api.put('/mercadopago/config', {
        habilitado, sena_pct: pct, cuotas_max: cuotas, enviar_recibo_whatsapp: enviarRecibo,
      });
      toast.success('Configuración de Mercado Pago guardada');
      const c = await api.get<MpConfig>('/mercadopago/config');
      aplicar(c);
    } catch (e) { toastApiError(e); } finally { setGuardando(false); }
  }

  return (
    <div className="space-y-4 max-w-xl">
      <div className="rounded-xl border border-gray-200 bg-gray-50/60 p-3 sm:p-4 space-y-2">
        <h3 className="flex items-center gap-2 text-sm font-bold text-gray-800">
          <CreditCard size={16} className="text-sky-700" /> Credenciales
        </h3>
        <div className="flex flex-col gap-1.5">
          <Estado ok={cred.configuradas} texto={cred.configuradas ? 'Credenciales cargadas' : 'Credenciales sin cargar'} />
          {cred.modo && (
            <span className={cn('text-sm font-semibold', cred.modo === 'produccion' ? 'text-emerald-700' : 'text-amber-700')}>
              Modo: {cred.modo === 'produccion' ? 'producción (cobros reales)' : 'prueba (no se cobra de verdad)'}
            </span>
          )}
          <Estado ok={cred.webhook_secret} texto={cred.webhook_secret ? 'Clave de webhook cargada' : 'Clave de webhook sin cargar'} />
        </div>
        {faltan && (
          <div className="flex items-start gap-2 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-800">
            <AlertTriangle size={14} className="shrink-0 mt-0.5" />
            <span>Falta{!cred.configuradas && !cred.webhook_secret ? 'n' : ''} {[!cred.configuradas && 'el token de acceso', !cred.webhook_secret && 'la clave del webhook'].filter(Boolean).join(' y ')}: {!cred.configuradas && !cred.webhook_secret ? 'las carga' : 'lo carga'} el técnico en el servidor. Sin ambas no se puede activar el pago online.</span>
          </div>
        )}
      </div>

      <div className="rounded-xl border border-gray-200 p-3 sm:p-4 space-y-1">
        <Switch checked={habilitado} onChange={setHabilitado} disabled={!cred.configuradas || !cred.webhook_secret}
          label="Ofrecer pago online en las proformas aprobadas"
          desc="El cliente ve los botones de Mercado Pago después de aprobar la proforma." />
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 py-2">
          <div>
            <label className="block text-xs font-medium text-gray-600 mb-1">% de seña</label>
            <input type="number" inputMode="numeric" min={1} max={100} step={1} value={senaPct}
              onChange={e => setSenaPct(e.target.value)} className={cn(inputCls, !pctOk && 'border-red-400')} />
            <p className="text-[11px] text-gray-500 mt-1">Entre 1 y 100.</p>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-600 mb-1">Cuotas máximas sin interés</label>
            <input type="number" inputMode="numeric" min={1} max={12} step={1} value={cuotasMax}
              onChange={e => setCuotasMax(e.target.value)} className={cn(inputCls, !cuotasOk && 'border-red-400')} />
            <p className="text-[11px] text-gray-500 mt-1">Entre 1 y 12.</p>
          </div>
        </div>
        <Switch checked={enviarRecibo} onChange={setEnviarRecibo}
          label="Enviar el recibo por WhatsApp al acreditarse"
          desc="Cuando entra el pago se crea el recibo y se le manda al cliente." />
      </div>

      <button onClick={guardar} disabled={guardando}
        className="inline-flex items-center justify-center gap-2 h-11 sm:h-9 px-4 rounded-lg bg-sky-700 text-sm font-semibold text-white hover:bg-sky-800 disabled:opacity-50 w-full sm:w-auto">
        <Save size={15} /> {guardando ? 'Guardando…' : 'Guardar'}
      </button>
    </div>
  );
}
