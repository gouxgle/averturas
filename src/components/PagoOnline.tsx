import { useState } from 'react';
import { CreditCard, Loader2, CheckCircle2, AlertTriangle, Clock } from 'lucide-react';

// Pago online con Mercado Pago en el link público de la proforma (/p/:token).
// Página pública: usa fetch propio (sin api.ts, no hay sesión).

import type { PagoOnlineInfo, AvisoPago } from '@/lib/pagoOnline';

const fmtM = (n: number) => `$ ${Number(n).toLocaleString('es-AR', { minimumFractionDigits: 2 })}`;
const fmtDM = (iso: string) =>
  new Date(iso.slice(0, 10) + 'T12:00:00').toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit' });

const MP_BLUE = '#009ee3';
function AvisoRetorno({ aviso }: { aviso: AvisoPago }) {
  if (!aviso) return null;
  if (aviso === 'confirmando') return (
    <div role="status" className="flex items-center gap-2 rounded-xl bg-sky-50 border border-sky-200 px-3 py-2.5 text-sm text-sky-800 text-left">
      <Loader2 size={16} className="animate-spin shrink-0" /> Estamos confirmando tu pago…
    </div>
  );
  if (aviso === 'ok') return (
    <div role="status" className="flex items-start gap-2 rounded-xl bg-emerald-50 border border-emerald-200 px-3 py-2.5 text-sm text-emerald-800 text-left font-medium">
      <CheckCircle2 size={16} className="shrink-0 mt-0.5" /> ¡Pago recibido! Ya quedó registrado en tu proforma.
    </div>
  );
  return (
    <div role="status" className="flex items-start gap-2 rounded-xl bg-red-50 border border-red-200 px-3 py-2.5 text-sm text-red-700 text-left">
      <AlertTriangle size={16} className="shrink-0 mt-0.5" /> El pago no se completó. Podés intentarlo de nuevo.
    </div>
  );
}

export function PagoOnline({ token, pago, aviso }: {
  token: string; pago: PagoOnlineInfo | null | undefined; aviso: AvisoPago;
}) {
  const [cargando, setCargando] = useState<'sena' | 'total' | null>(null);
  const [error, setError] = useState('');

  async function pagar(tipo: 'sena' | 'total') {
    setCargando(tipo); setError('');
    try {
      const r = await fetch(`/api/pub/presupuesto/${token}/pagar`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tipo }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.url) throw new Error(d.error ?? 'No pudimos iniciar el pago. Probá de nuevo en unos minutos.');
      window.location.href = d.url;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No pudimos iniciar el pago.');
      setCargando(null);
    }
  }

  if (!pago && !aviso) return null;
  const hechos = (pago?.pagos ?? []).filter(p => p.estado === 'aprobado' || p.estado === 'en_proceso');

  return (
    <div className="space-y-3 w-full" data-testid="pago-online">
      <AvisoRetorno aviso={aviso} />
      {pago && (
        <div className="rounded-2xl border-2 p-4 text-left bg-white" style={{ borderColor: MP_BLUE }}>
          <div className="flex items-center gap-2 mb-1">
            <span className="w-8 h-8 rounded-full flex items-center justify-center shrink-0" style={{ background: `${MP_BLUE}1a`, color: MP_BLUE }}>
              <CreditCard size={17} />
            </span>
            <h3 className="font-bold text-gray-800 text-base leading-tight">Pagá online con Mercado Pago</h3>
          </div>

          {pago.disponible ? (
            <>
              <div className="flex flex-col gap-2.5 mt-3">
                {pago.sena_monto != null && (
                  <button onClick={() => pagar('sena')} disabled={cargando !== null}
                    className="w-full min-h-12 px-4 py-2 rounded-xl text-white font-bold text-base flex flex-col items-center justify-center disabled:opacity-60"
                    style={{ background: MP_BLUE }}>
                    <span className="flex items-center gap-2">
                      {cargando === 'sena' && <Loader2 size={16} className="animate-spin" />}
                      Señar {fmtM(pago.sena_monto)}
                    </span>
                    <span className="text-xs font-normal text-white/90">{pago.sena_pct}% para reservar tu pedido</span>
                  </button>
                )}
                <button onClick={() => pagar('total')} disabled={cargando !== null}
                  className={`w-full min-h-12 px-4 py-2 rounded-xl font-bold text-base flex items-center justify-center gap-2 disabled:opacity-60 ${
                    pago.sena_monto != null ? 'border-2 bg-white' : 'text-white'}`}
                  style={pago.sena_monto != null ? { borderColor: MP_BLUE, color: MP_BLUE } : { background: MP_BLUE }}>
                  {cargando === 'total' && <Loader2 size={16} className="animate-spin" />}
                  Pagar el total {fmtM(pago.total_monto)}
                </button>
              </div>
              {error && <p role="alert" className="text-xs text-red-600 mt-2">{error}</p>}
              <p className="text-xs text-gray-600 mt-3 leading-relaxed">
                Hasta {pago.cuotas_max} cuotas sin interés con tarjeta · también débito, dinero en cuenta o transferencia.
                El pago lo procesa Mercado Pago.
              </p>
            </>
          ) : (
            pago.motivo && <p className="text-xs text-gray-600 mt-1">{pago.motivo}</p>
          )}

          {hechos.length > 0 && (
            <ul className="mt-3 pt-3 border-t border-gray-100 space-y-1.5">
              {hechos.map(p => p.estado === 'aprobado' ? (
                <li key={p.id} className="flex items-start gap-1.5 text-sm text-emerald-700 font-medium">
                  <CheckCircle2 size={15} className="shrink-0 mt-0.5" />
                  Pago recibido {fmtM(p.monto)} — {fmtDM(p.aprobado_at ?? p.created_at)}
                </li>
              ) : (
                <li key={p.id} className="flex items-start gap-1.5 text-sm text-amber-700">
                  <Clock size={15} className="shrink-0 mt-0.5" /> Pendiente de acreditación {fmtM(p.monto)} — todavía no está pagado
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
