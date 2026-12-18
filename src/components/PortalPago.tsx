import { useEffect, useRef, useState } from 'react';
import {
  CreditCard, Landmark, Loader2, CheckCircle2, AlertTriangle, Clock, Copy, Check, ArrowLeft,
  Camera, FileText, MessageCircle, Hourglass,
} from 'lucide-react';
import type { PagoOnlineInfo, AvisoPago, MontoTotalPago } from '@/lib/pagoOnline';
import { numeroWhatsapp } from '@/lib/telefono';

// "Pagá tu pedido": portal de pago del cliente en el link público de la proforma (/p/:token).
// Mercado Pago (tarjeta, débito, dinero en cuenta, efectivo) o transferencia con comprobante.
// Página pública: fetch propio (sin api.ts, no hay sesión). Los montos los calcula el servidor.

const fmtM = (n: number) => `$ ${Number(n).toLocaleString('es-AR', { minimumFractionDigits: 2 })}`;
const fmtDM = (iso: string) =>
  new Date(iso.slice(0, 10) + 'T12:00:00').toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit' });

const MP_BLUE = '#009ee3';
const NAVY = '#031d49';

type Tipo = 'sena' | 'total';
type Paso = 'cuanto' | 'como' | 'transferencia' | 'comprobante' | 'enviado';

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

/** Copia al portapapeles; con fallback para navegadores/HTTP sin navigator.clipboard. */
async function copiar(texto: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(texto); return true; }
  } catch { /* cae al fallback */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = texto; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch { return false; }
}

function FilaCopiable({ etiqueta, valor, copiable = true }: { etiqueta: string; valor: string; copiable?: boolean }) {
  const [ok, setOk] = useState(false);
  return (
    <div className="flex items-center gap-2 py-2 border-b border-gray-100 last:border-0">
      <div className="min-w-0 flex-1">
        <div className="text-[11px] uppercase tracking-wide text-gray-500">{etiqueta}</div>
        <div className="text-sm font-semibold text-gray-800 break-all tabular-nums tracking-tight sm:tracking-normal">{valor}</div>
      </div>
      {copiable && (
        <button type="button" aria-label={`Copiar ${etiqueta}`}
          onClick={async () => { if (await copiar(valor)) { setOk(true); setTimeout(() => setOk(false), 1800); } }}
          className="h-11 px-3 rounded-xl border border-gray-300 text-sm font-medium text-gray-700 flex items-center gap-1.5 shrink-0 active:bg-gray-100">
          {ok ? <><Check size={15} className="text-emerald-600" /> Copiado</> : <><Copy size={15} /> Copiar</>}
        </button>
      )}
    </div>
  );
}

export function PortalPago({ token, numero, pago, aviso, telefonoEmpresa, onDatos }: {
  token: string; numero: string; pago: PagoOnlineInfo | null | undefined; aviso: AvisoPago;
  telefonoEmpresa: string | null; onDatos: (d: { pago_online?: PagoOnlineInfo | null }) => void;
}) {
  const [paso, setPaso] = useState<Paso>('cuanto');
  const [tipo, setTipo] = useState<Tipo>('total');
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState('');
  const [archivo, setArchivo] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [nroOp, setNroOp] = useState('');
  const [montoEnviado, setMontoEnviado] = useState(0);
  const raiz = useRef<HTMLDivElement>(null);
  const hayPago = !!pago;

  // Link de pago (?pagar=1): llevar al cliente directo a la tarjeta.
  useEffect(() => {
    if (hayPago && new URLSearchParams(window.location.search).get('pagar') === '1') {
      raiz.current?.scrollIntoView({ block: 'start' });
    }
  }, [hayPago]);

  useEffect(() => {
    if (!archivo || !archivo.type.startsWith('image/')) { setPreview(null); return; }
    const url = URL.createObjectURL(archivo);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [archivo]);

  if (!pago && !aviso) return null;

  const mp = pago?.medios.mercadopago ?? null;
  const tf = pago?.medios.transferencia ?? null;
  const senaMonto = (mp?.sena ?? tf?.sena)?.monto ?? null;
  const totalMP: MontoTotalPago | null = mp?.total ?? null;
  const totalTF: MontoTotalPago | null = tf?.total ?? null;
  const totalLista = totalMP?.monto ?? totalTF?.monto_lista ?? null;
  const descTF = totalTF && totalTF.descuento_pct > 0 && totalTF.monto < totalTF.monto_lista ? totalTF : null;

  const opcionTF = tipo === 'sena' ? (tf?.sena ? { monto: tf.sena.monto } : null) : totalTF ? { monto: totalTF.monto } : null;
  const opcionMP = tipo === 'sena' ? mp?.sena ?? null : totalMP ? { monto: totalMP.monto } : null;

  const hechos = pago?.pagos ?? [];
  // Lo que el cliente efectivamente transfirió (el servidor descuenta del saldo el valor de lista, que puede ser mayor).
  const montoEnVerificacion = hechos.filter(p => p.estado === 'informado').reduce((a, p) => a + p.monto, 0);

  async function pagarMP() {
    setCargando(true); setError('');
    try {
      const r = await fetch(`/api/pub/presupuesto/${token}/pagar`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tipo }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.url) throw new Error(d.error ?? 'No pudimos iniciar el pago. Probá de nuevo en unos minutos.');
      window.location.href = d.url;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No pudimos iniciar el pago.');
      setCargando(false);
    }
  }

  async function enviarComprobante() {
    if (!archivo) { setError('Adjuntá la foto o el PDF del comprobante'); return; }
    setCargando(true); setError('');
    try {
      const fd = new FormData();
      fd.append('tipo', tipo);
      if (nroOp.trim()) fd.append('nro_operacion', nroOp.trim());
      fd.append('comprobante', archivo);
      const r = await fetch(`/api/pub/presupuesto/${token}/transferencia`, { method: 'POST', body: fd });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error ?? 'No pudimos enviar el comprobante. Probá de nuevo.');
      setMontoEnviado(Number(d.monto));
      setPaso('enviado');
      setArchivo(null); setNroOp('');
      try {
        const r2 = await fetch(`/api/pub/presupuesto/${token}`);
        if (r2.ok) onDatos(await r2.json());
      } catch { /* se ve al recargar */ }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No pudimos enviar el comprobante.');
    } finally { setCargando(false); }
  }

  const textoWA = `Hola, envío el comprobante de pago de la proforma ${numero} por ${fmtM(opcionTF?.monto ?? 0)}`;
  const nroWA = numeroWhatsapp(telefonoEmpresa);

  const volver = (a: Paso) => (
    <button type="button" onClick={() => { setError(''); setPaso(a); }}
      className="h-11 -ml-2 px-2 mb-1 flex items-center gap-1 text-sm text-gray-600 font-medium">
      <ArrowLeft size={16} /> Volver
    </button>
  );

  return (
    <div ref={raiz} className="space-y-3 w-full" data-testid="pago-online">
      <AvisoRetorno aviso={aviso} />
      {pago && (
        <div className="rounded-2xl border-2 p-4 text-left bg-white" style={{ borderColor: NAVY }}>
          <div className="flex items-center gap-2 mb-1">
            <span className="w-8 h-8 rounded-full flex items-center justify-center shrink-0" style={{ background: `${NAVY}14`, color: NAVY }}>
              <CreditCard size={17} />
            </span>
            <h3 className="font-bold text-gray-800 text-base leading-tight">Pagá tu pedido</h3>
          </div>

          {montoEnVerificacion > 0 && paso !== 'enviado' && (
            <div role="status" className="mt-2 flex items-start gap-2 rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-sm text-amber-800">
              <Hourglass size={15} className="shrink-0 mt-0.5" />
              <span>Tenés un pago de <strong>{fmtM(montoEnVerificacion)}</strong> en verificación. Los montos de abajo son sobre lo que falta.</span>
            </div>
          )}

          {paso === 'enviado' ? (
            <div className="mt-3 text-center py-2" data-testid="portal-enviado">
              <CheckCircle2 size={40} className="mx-auto text-emerald-500 mb-2" />
              <h4 className="text-lg font-bold text-gray-800">¡Recibimos tu comprobante!</h4>
              <p className="text-sm text-gray-600 mt-1 leading-relaxed">
                Lo estamos verificando{montoEnviado > 0 ? ` (${fmtM(montoEnviado)})` : ''}. Te avisamos por WhatsApp cuando quede acreditado.
              </p>
            </div>
          ) : !pago.disponible ? (
            pago.motivo && <p className="text-sm text-gray-600 mt-2">{pago.motivo}</p>
          ) : paso === 'cuanto' ? (
            <div className="mt-3">
              <p className="text-sm font-semibold text-gray-700 mb-2">1. ¿Cuánto querés pagar?</p>
              <div className="flex flex-col gap-2.5">
                {senaMonto != null && (
                  <button type="button" onClick={() => { setTipo('sena'); setPaso('como'); setError(''); }}
                    className="w-full min-h-12 px-4 py-2 rounded-xl text-white font-bold text-base flex flex-col items-center justify-center"
                    style={{ background: NAVY }}>
                    <span>Seña {fmtM(senaMonto)}</span>
                    <span className="text-xs font-normal text-white/85">{pago.sena_pct}% para reservar tu pedido</span>
                  </button>
                )}
                {totalLista != null && (
                  <button type="button" onClick={() => { setTipo('total'); setPaso('como'); setError(''); }}
                    className={`w-full min-h-12 px-4 py-2 rounded-xl font-bold text-base flex flex-col items-center justify-center ${
                      senaMonto != null ? 'border-2 bg-white' : 'text-white'}`}
                    style={senaMonto != null ? { borderColor: NAVY, color: NAVY } : { background: NAVY }}>
                    <span>Total {fmtM(totalLista)}</span>
                    {descTF && (
                      <span className="text-xs font-normal opacity-90">
                        por transferencia {fmtM(descTF.monto)} (-{descTF.descuento_pct}%)
                      </span>
                    )}
                  </button>
                )}
              </div>
            </div>
          ) : paso === 'como' ? (
            <div className="mt-2">
              {volver('cuanto')}
              <p className="text-sm font-semibold text-gray-700 mb-2">
                2. ¿Cómo querés pagar {tipo === 'sena' ? 'la seña' : 'el total'}?
              </p>
              <div className="flex flex-col gap-2.5">
                {mp && opcionMP && (
                  <button type="button" onClick={pagarMP} disabled={cargando}
                    className="w-full min-h-14 px-4 py-2.5 rounded-xl text-white text-left flex items-center gap-3 disabled:opacity-60"
                    style={{ background: MP_BLUE }}>
                    {cargando ? <Loader2 size={20} className="animate-spin shrink-0" /> : <CreditCard size={20} className="shrink-0" />}
                    <span className="min-w-0">
                      <span className="block font-bold text-base">Mercado Pago <span className="whitespace-nowrap">· {fmtM(opcionMP.monto)}</span></span>
                      <span className="block text-xs text-white/90 leading-snug">
                        Tarjeta hasta {pago.cuotas_max} cuotas sin interés, débito, dinero en cuenta o efectivo en Rapipago/Pago Fácil
                      </span>
                    </span>
                  </button>
                )}
                {tf && opcionTF && (
                  <button type="button" onClick={() => { setPaso('transferencia'); setError(''); }} disabled={cargando}
                    className="w-full min-h-14 px-4 py-2.5 rounded-xl border-2 bg-white text-left flex items-center gap-3"
                    style={{ borderColor: NAVY, color: NAVY }}>
                    <Landmark size={20} className="shrink-0" />
                    <span className="min-w-0">
                      <span className="block font-bold text-base">Transferencia bancaria <span className="whitespace-nowrap">· {fmtM(opcionTF.monto)}</span></span>
                      <span className="block text-xs text-gray-600 leading-snug">
                        {tipo === 'total' && descTF
                          ? `Con ${descTF.descuento_pct}% de descuento pagando el total`
                          : 'Transferís desde tu banco y nos mandás el comprobante'}
                      </span>
                    </span>
                  </button>
                )}
                {!opcionMP && !opcionTF && <p className="text-sm text-gray-600">No hay un medio disponible para esta opción.</p>}
              </div>
            </div>
          ) : paso === 'transferencia' && tf && opcionTF ? (
            <div className="mt-2">
              {volver('como')}
              <p className="text-sm font-semibold text-gray-700 mb-2">Datos para transferir</p>
              <div className="rounded-xl bg-gray-50 border border-gray-200 px-3 py-2 mb-2">
                <div className="text-[11px] uppercase tracking-wide text-gray-500">Monto exacto</div>
                <div className="text-2xl font-extrabold" style={{ color: NAVY }}>{fmtM(opcionTF.monto)}</div>
              </div>
              <div className="rounded-xl border border-gray-200 px-3">
                {tf.banco && <FilaCopiable etiqueta="Banco" valor={tf.banco} copiable={false} />}
                <FilaCopiable etiqueta="Titular" valor={tf.titular} copiable={false} />
                {tf.cuit && <FilaCopiable etiqueta="CUIT" valor={tf.cuit} />}
                {tf.cbu && <FilaCopiable etiqueta="CBU" valor={tf.cbu} />}
                {tf.alias && <FilaCopiable etiqueta="Alias" valor={tf.alias} />}
              </div>
              <p className="mt-2 flex items-start gap-2 text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
                <AlertTriangle size={15} className="shrink-0 mt-0.5" />
                <span>Transferí exactamente <strong>{fmtM(opcionTF.monto)}</strong>.</span>
              </p>
              <button type="button" onClick={() => { setPaso('comprobante'); setError(''); }}
                className="mt-3 w-full h-12 rounded-xl text-white font-bold text-base" style={{ background: NAVY }}>
                Ya transferí
              </button>
            </div>
          ) : paso === 'comprobante' && opcionTF ? (
            <div className="mt-2">
              {volver('transferencia')}
              <p className="text-sm font-semibold text-gray-700 mb-2">Subí el comprobante de {fmtM(opcionTF.monto)}</p>
              <label className="flex flex-col items-center justify-center gap-2 w-full min-h-28 rounded-xl border-2 border-dashed border-gray-300 bg-gray-50 px-3 py-4 text-center cursor-pointer">
                {preview
                  ? <img src={preview} alt="Vista previa del comprobante" className="max-h-48 rounded-lg object-contain" />
                  : archivo
                    ? <span className="flex items-center gap-2 text-sm text-gray-700 break-all"><FileText size={18} className="shrink-0" /> {archivo.name}</span>
                    : <><Camera size={26} className="text-gray-500" /><span className="text-sm font-medium text-gray-700">Sacá una foto o elegí el archivo</span><span className="text-xs text-gray-500">Foto o PDF, hasta 10 MB</span></>}
                <input type="file" accept="image/*,application/pdf" data-testid="input-comprobante" className="sr-only"
                  onChange={e => { setArchivo(e.target.files?.[0] ?? null); setError(''); }} />
              </label>
              {archivo && (
                <p className="text-xs text-gray-500 mt-1 text-center">Tocá el recuadro para cambiar el archivo</p>
              )}
              <label className="block mt-3">
                <span className="text-sm font-medium text-gray-700">N° de operación <span className="text-gray-400 font-normal">(opcional)</span></span>
                <input type="text" value={nroOp} onChange={e => setNroOp(e.target.value)} maxLength={60}
                  className="mt-1 w-full h-12 px-3 rounded-xl border border-gray-300 text-base" placeholder="Lo ves en el comprobante" />
              </label>
              <button type="button" onClick={enviarComprobante} disabled={cargando || !archivo}
                className="mt-3 w-full h-12 rounded-xl text-white font-bold text-base flex items-center justify-center gap-2 disabled:opacity-50"
                style={{ background: NAVY }}>
                {cargando && <Loader2 size={16} className="animate-spin" />} Enviar comprobante
              </button>
              {nroWA && (
                <a href={`https://wa.me/${nroWA}?text=${encodeURIComponent(textoWA)}`} target="_blank" rel="noopener noreferrer"
                  className="mt-3 flex items-center justify-center gap-2 w-full h-12 rounded-xl border-2 text-sm font-semibold"
                  style={{ borderColor: '#25D366', color: '#128c4a' }}>
                  <MessageCircle size={17} /> ¿Preferís mandarlo por WhatsApp?
                </a>
              )}
            </div>
          ) : null}

          {error && <p role="alert" className="text-sm text-red-600 mt-2">{error}</p>}

          {hechos.length > 0 && (
            <ul className="mt-3 pt-3 border-t border-gray-100 space-y-1.5">
              {hechos.map(p => p.estado === 'aprobado' ? (
                <li key={p.id} className="flex items-start gap-1.5 text-sm text-emerald-700 font-medium">
                  <CheckCircle2 size={15} className="shrink-0 mt-0.5" />
                  Pago acreditado {fmtM(p.monto)} — {fmtDM(p.aprobado_at ?? p.created_at)}
                </li>
              ) : p.estado === 'informado' ? (
                <li key={p.id} className="flex items-start gap-1.5 text-sm text-amber-700">
                  <Hourglass size={15} className="shrink-0 mt-0.5" /> Transferencia en verificación {fmtM(p.monto)} — {fmtDM(p.created_at)}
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
