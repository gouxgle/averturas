import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, CheckCircle2, RefreshCw, AlertTriangle, ChevronLeft, ChevronRight, Wrench, Send, Package, Check } from 'lucide-react';
import { toast } from 'sonner';
import { api } from '@/lib/api';
import { toastApiError } from '@/lib/apiError';
import { cn } from '@/lib/utils';
import { useAuth } from '@/hooks/useAuth';
import { FirmaDigital, type FirmaDigitalHandle } from '@/components/FirmaDigital';
import { AdjuntosGrid, DropzoneAdjuntos } from '@/components/Adjuntos';
import {
  TRABAJO_TIPO, ENDPOINT_ADJUNTOS_SERVICIO, ACCEPT_ADJUNTOS_SERVICIO, tipoTrabajoDeTareas, materialesParaApi, materialesValidos,
  dniEsValido, nombreParaAclaracion, type FilaMaterial,
  type Intervencion, type ServicioConIntervenciones, type TrabajoTipo,
} from '@/lib/servicios';
import { TareasSelector } from './TareasSelector';
import { MaterialesEditor } from './MaterialesEditor';
import { ConformidadCampos, MotivosSinFirma, type Conformidad } from './ConformidadCampos';
import { areaCls, etiquetaCls } from './estilos';

type Resultado = Intervencion['resultado'];
const RESULTADOS: { v: Resultado; l: string; cls: string }[] = [
  { v: 'resuelto', l: 'Quedó resuelto', cls: 'border-emerald-500 bg-emerald-50 text-emerald-900' },
  { v: 'nueva_visita', l: 'Hace falta otra visita', cls: 'border-orange-500 bg-orange-50 text-orange-900' },
  { v: 'pendiente_repuesto', l: 'Falta un repuesto', cls: 'border-orange-500 bg-orange-50 text-orange-900' },
];
const PASOS = ['Trabajo', 'Resultado', 'Firma'];

// Visita en el domicilio, desde el celular del técnico y en un solo flujo: 1 qué se hizo (tareas, repuestos, fotos),
// 2 cómo quedó, 3 conformidad y firma del cliente. Al confirmar se crea la visita y se firma en una sola operación
// (POST /en-sitio). Guarda la hora de llegada al abrir y la de salida al confirmar. Pantalla completa en el celular,
// modal en desktop (mismo armado que la entrega en el lugar de los remitos).
export function VisitaEnSitio({ servicio: s, onClose, onTerminada }: {
  servicio: ServicioConIntervenciones; onClose: () => void; onTerminada: () => void;
}) {
  const { user } = useAuth();
  const inicio = useRef(new Date().toISOString());
  const firmaRef = useRef<FirmaDigitalHandle>(null);
  const [paso, setPaso] = useState(1);
  const [tareas, setTareas] = useState<string[]>([]);
  const [tipoManual, setTipoManual] = useState<TrabajoTipo | null>(null);
  const [detalle, setDetalle] = useState('');
  const [materiales, setMateriales] = useState<FilaMaterial[]>([]);
  const [antes, setAntes] = useState<string[]>([]);
  const [despues, setDespues] = useState<string[]>([]);
  const [observaciones, setObservaciones] = useState('');
  const [encontrado, setEncontrado] = useState('');
  const [resultado, setResultado] = useState<Resultado | null>(null);
  const [conCargo, setConCargo] = useState(s.tipo !== 'garantia');
  const [pendientes, setPendientes] = useState('');
  const [conformidad, setConformidad] = useState<Conformidad>('conforme');
  const [obs, setObs] = useState('');
  const [nombre, setNombre] = useState(nombreParaAclaracion(s.cliente_nombre ?? ''));
  const [dni, setDni] = useState('');
  const [firmaUrl, setFirmaUrl] = useState<string | null>(null);
  const [sinFirma, setSinFirma] = useState(false);
  const [motivo, setMotivo] = useState('');
  const [motivoOtro, setMotivoOtro] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [saliendo, setSaliendo] = useState(false);
  const [hecho, setHecho] = useState<{ id: string; finalizado: boolean } | null>(null);
  const [mandando, setMandando] = useState(false);
  const [mandado, setMandado] = useState(false);

  const trabajoTipo = tipoManual ?? tipoTrabajoDeTareas(tareas);
  const hayTrabajo = tareas.length > 0 || detalle.trim().length >= 3;
  const hayDatos = hayTrabajo || materiales.length > 0 || antes.length > 0 || despues.length > 0 || !!resultado;
  const motivoFinal = motivo === 'Otro' ? motivoOtro.trim() : motivo;
  const firmaOk = nombre.trim().length >= 2 && dniEsValido(dni) && (conformidad === 'conforme' || obs.trim().length > 0);

  const pedirSalir = () => {
    if (enviando) return;
    if (hecho || !hayDatos) onClose(); else setSaliendo(true);
  };
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') pedirSalir(); };
    document.addEventListener('keydown', h);
    return () => document.removeEventListener('keydown', h);
  });

  async function confirmar(conFirma: boolean) {
    // Con firma: quién firma + conformidad. Sin firma (cliente ausente): alcanza con el motivo y un DNI válido si se cargó.
    if (!resultado) return;
    if (conFirma ? !firmaOk : (!motivoFinal || !dniEsValido(dni))) return;
    setEnviando(true);
    try {
      let url = firmaUrl;
      if (conFirma) {
        url = (await firmaRef.current?.subir()) ?? firmaUrl;
        if (!url) { toast.error('Falta la firma: que el cliente firme dentro del recuadro'); return; }
      }
      const r = await api.post<{ id: string; finalizado: boolean }>(`/servicios-tecnicos/${s.id}/intervenciones/en-sitio`, {
        visita: {
          fecha: new Date().toLocaleDateString('en-CA', { timeZone: 'America/Argentina/Buenos_Aires' }),
          tecnico_id: s.responsable_id ?? (s.responsable_nombre ? null : user?.id ?? null),
          tecnico_nombre: s.responsable_id ? null : s.responsable_nombre,
          problema_encontrado: encontrado.trim() || null, trabajo_tipo: trabajoTipo, trabajo_detalle: detalle.trim() || null,
          tareas: tareas.map(texto => ({ texto })), hora_inicio: inicio.current,
          materiales: materialesParaApi(materiales), fotos_antes: antes, fotos_despues: despues,
          observaciones: observaciones.trim() || null, pendientes: resultado !== 'resuelto' ? pendientes.trim() || null : null,
          con_cargo: conCargo, resultado,
        },
        firma: {
          firma_url: conFirma ? url : null, sin_firma_motivo: conFirma ? null : motivoFinal,
          recibio_nombre: nombre.trim() || null, recibio_dni: dni || null, conformidad, conformidad_obs: conformidad === 'conforme' ? null : obs.trim(),
        },
      });
      toast.success(r.finalizado ? 'Visita registrada: el servicio quedó finalizado' : 'Visita registrada');
      setHecho(r);
      onTerminada();
    } catch (e) {
      toastApiError(e, { fallback: 'No se pudo registrar la visita' });
    } finally {
      setEnviando(false);
    }
  }

  async function mandarWhatsapp() {
    if (!hecho) return;
    setMandando(true);
    try {
      await api.post(`/servicios-tecnicos/${s.id}/intervenciones/${hecho.id}/enviar-whatsapp`, {});
      toast.success('Comprobante enviado por WhatsApp');
      setMandado(true);
      onTerminada();
    } catch (e) {
      toastApiError(e, { fallback: 'No se pudo enviar el comprobante' });
    } finally {
      setMandando(false);
    }
  }

  const fotosZona = (urls: string[], set: (f: (a: string[]) => string[]) => void, texto: string) => (
    <div className="space-y-2">
      <AdjuntosGrid urls={urls} size="md" onRemove={u => set(a => a.filter(x => x !== u))} />
      <DropzoneAdjuntos compacto endpoint={ENDPOINT_ADJUNTOS_SERVICIO} accept={ACCEPT_ADJUNTOS_SERVICIO} textoCompacto={texto}
        onAdd={u => set(a => [...a, u])} />
    </div>
  );

  const puedeSiguiente = paso === 1 ? hayTrabajo : paso === 2 ? !!resultado && materialesValidos(materiales) : false;

  return createPortal(
    <div className="fixed inset-0 z-[9200] bg-black/50 backdrop-blur-sm flex sm:items-center sm:justify-center sm:p-4"
      onClick={e => { if (e.target === e.currentTarget) pedirSalir(); }}>
      <div className="bg-white w-full h-[100dvh] sm:h-auto sm:max-h-[92dvh] sm:max-w-lg sm:rounded-2xl shadow-2xl flex flex-col" data-testid="visita-en-sitio">
        {/* Header */}
        <div className="flex items-center gap-3 px-4 py-3 border-b border-gray-200 shrink-0">
          <div className="w-10 h-10 rounded-xl bg-teal-100 flex items-center justify-center shrink-0"><Wrench size={18} className="text-teal-700" /></div>
          <div className="flex-1 min-w-0">
            <p className="font-bold text-gray-900 leading-tight truncate">{s.cliente_nombre ?? 'Cliente'}</p>
            <p className="text-xs text-gray-600 truncate">{s.numero}{s.producto_descripcion ? ` · ${s.producto_descripcion}` : ''}</p>
          </div>
          <button type="button" onClick={pedirSalir} disabled={enviando} aria-label="Cerrar"
            className="w-11 h-11 flex items-center justify-center rounded-xl hover:bg-gray-100 text-gray-600 disabled:opacity-40"><X size={20} /></button>
        </div>

        {/* Indicador de pasos */}
        {!hecho && !saliendo && (
          <ol className="flex gap-1.5 px-4 py-2.5 border-b border-gray-100 shrink-0" aria-label="Pasos">
            {PASOS.map((p, i) => (
              <li key={p} aria-current={paso === i + 1 ? 'step' : undefined}
                className={cn('flex-1 flex items-center justify-center gap-1.5 h-8 rounded-lg text-xs font-bold',
                  paso === i + 1 ? 'bg-teal-700 text-white' : paso > i + 1 ? 'bg-teal-50 text-teal-800' : 'bg-gray-100 text-gray-500')}>
                {paso > i + 1 ? <Check size={13} /> : <span>{i + 1}</span>} {p}
              </li>
            ))}
          </ol>
        )}

        {/* Cuerpo */}
        {hecho ? (
          <div className="flex-1 overflow-y-auto p-6 flex flex-col items-center justify-center text-center gap-3" data-testid="visita-hecha">
            <CheckCircle2 size={56} className="text-emerald-600" />
            <p className="text-lg font-bold text-gray-900">Visita registrada</p>
            <p className="text-sm text-gray-700">{hecho.finalizado ? 'El servicio quedó finalizado.' : 'El servicio quedó pendiente de otra visita o repuesto.'}</p>
            {s.cliente_telefono && (
              <button type="button" onClick={mandarWhatsapp} disabled={mandando || mandado}
                className="mt-2 w-full max-w-xs h-12 rounded-xl bg-green-600 hover:bg-green-700 text-white text-base font-bold disabled:opacity-60 flex items-center justify-center gap-2">
                {mandando ? <RefreshCw size={16} className="animate-spin" /> : <Send size={17} />}
                {mandado ? 'Comprobante enviado' : 'Enviar comprobante por WhatsApp'}
              </button>
            )}
          </div>
        ) : saliendo ? (
          <div className="flex-1 overflow-y-auto p-4 bg-red-50/40">
            <div className="flex gap-3 p-3 rounded-xl bg-red-50 border border-red-200 text-red-800">
              <AlertTriangle size={18} className="shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold text-sm">¿Descartar la visita?</p>
                <p className="text-xs mt-0.5">Lo que cargaste hasta ahora no se guarda.</p>
              </div>
            </div>
          </div>
        ) : sinFirma ? (
          <MotivosSinFirma motivo={motivo} onMotivo={setMotivo} otro={motivoOtro} onOtro={setMotivoOtro} />
        ) : (
          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {paso === 1 && (
              <>
                {s.problema && (
                  <div className="rounded-xl bg-gray-50 border border-gray-200 px-3 py-2">
                    <p className="text-[11px] font-bold uppercase tracking-wide text-gray-500">Problema informado</p>
                    <p className="text-sm text-gray-800 whitespace-pre-wrap line-clamp-3">{s.problema}</p>
                  </div>
                )}
                <div>
                  <p className={cn(etiquetaCls, 'mb-1.5')}>Tareas realizadas</p>
                  <TareasSelector tareas={tareas} onChange={setTareas} />
                </div>
                <div>
                  <p className={cn(etiquetaCls, 'mb-1.5')}>Tipo de trabajo</p>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                    {(Object.keys(TRABAJO_TIPO) as TrabajoTipo[]).map(k => (
                      <button key={k} type="button" onClick={() => setTipoManual(k)} aria-pressed={trabajoTipo === k}
                        className={cn('h-11 px-2 rounded-xl border-2 text-sm font-semibold',
                          trabajoTipo === k ? 'border-teal-600 bg-teal-50 text-teal-900' : 'border-gray-200 text-gray-700')}>
                        {TRABAJO_TIPO[k]}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <label htmlFor="vs-detalle" className={etiquetaCls}>Detalle <span className="font-normal text-gray-500">(opcional si ya tildaste tareas)</span></label>
                  <textarea id="vs-detalle" value={detalle} onChange={e => setDetalle(e.target.value)} rows={2} maxLength={4000}
                    placeholder="Algo más que quieras contar del trabajo" className={cn(areaCls, 'mt-1')} />
                </div>
                <div>
                  <p className={cn(etiquetaCls, 'mb-1.5 flex items-center gap-1')}><Package size={13} /> Repuestos o materiales usados</p>
                  <MaterialesEditor materiales={materiales} onChange={setMateriales} />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div><p className={cn(etiquetaCls, 'mb-1')}>Fotos de antes</p>{fotosZona(antes, setAntes, 'Sacar o elegir foto')}</div>
                  <div><p className={cn(etiquetaCls, 'mb-1')}>Fotos de después</p>{fotosZona(despues, setDespues, 'Sacar o elegir foto')}</div>
                </div>
                <div>
                  <label htmlFor="vs-obs" className={etiquetaCls}>Observaciones</label>
                  <textarea id="vs-obs" value={observaciones} onChange={e => setObservaciones(e.target.value)} rows={2} maxLength={4000} className={cn(areaCls, 'mt-1')} />
                </div>
              </>
            )}

            {paso === 2 && (
              <>
                <div>
                  <label htmlFor="vs-enc" className={etiquetaCls}>Problema encontrado <span className="font-normal text-gray-500">(opcional)</span></label>
                  <textarea id="vs-enc" value={encontrado} onChange={e => setEncontrado(e.target.value)} rows={3} maxLength={4000}
                    placeholder="Qué se encontró al revisar (puede diferir de lo que contó el cliente)" className={cn(areaCls, 'mt-1')} />
                </div>
                <div>
                  <p className={cn(etiquetaCls, 'mb-1.5')}>¿Cómo quedó?</p>
                  <div className="grid grid-cols-1 gap-2">
                    {RESULTADOS.map(r => (
                      <button key={r.v} type="button" onClick={() => setResultado(r.v)} aria-pressed={resultado === r.v} data-testid={`resultado-${r.v}`}
                        className={cn('h-12 px-3 rounded-xl border-2 text-sm font-bold', resultado === r.v ? r.cls : 'border-gray-200 text-gray-700')}>
                        {r.l}
                      </button>
                    ))}
                  </div>
                </div>
                {resultado && resultado !== 'resuelto' && (
                  <div>
                    <label htmlFor="vs-pend" className={etiquetaCls}>Qué queda pendiente</label>
                    <textarea id="vs-pend" value={pendientes} onChange={e => setPendientes(e.target.value)} rows={2} maxLength={4000}
                      placeholder="Ej.: cambiar la rueda cuando llegue el repuesto" className={cn(areaCls, 'mt-1')} />
                    <p className="mt-1.5 text-xs text-orange-800">El servicio queda en "Repuesto o nueva visita".</p>
                  </div>
                )}
                <div>
                  <p className={cn(etiquetaCls, 'mb-1.5')}>Cargo</p>
                  <div className="grid grid-cols-2 gap-2">
                    {([[false, 'Sin cargo (garantía)'], [true, 'Con cargo al cliente']] as const).map(([v, l]) => (
                      <button key={String(v)} type="button" onClick={() => setConCargo(v)} aria-pressed={conCargo === v}
                        className={cn('min-h-12 px-2 rounded-xl border-2 text-sm font-semibold', conCargo === v ? 'border-teal-600 bg-teal-50 text-teal-900' : 'border-gray-200 text-gray-700')}>
                        {l}
                      </button>
                    ))}
                  </div>
                </div>
              </>
            )}

            {paso === 3 && (
              <>
                <div className="rounded-xl border border-gray-200 p-3 text-sm">
                  <p className="text-[11px] font-bold uppercase tracking-wide text-gray-500 mb-1">Se realizó</p>
                  {tareas.length > 0 && (
                    <ul className="space-y-0.5">
                      {tareas.map(t => <li key={t} className="flex gap-1.5 text-gray-900"><Check size={15} className="text-emerald-600 shrink-0 mt-0.5" /> {t}</li>)}
                    </ul>
                  )}
                  {detalle.trim() && <p className="text-gray-700 whitespace-pre-wrap mt-1">{detalle.trim()}</p>}
                  {materiales.some(m => m.descripcion.trim()) && (
                    <p className="text-xs text-gray-600 mt-1.5">Repuestos: {materialesParaApi(materiales).map(m => `${m.cantidad} × ${m.descripcion}`).join(', ')}</p>
                  )}
                  <p className="text-xs text-gray-600 mt-1">{conCargo ? 'Con cargo al cliente' : 'Sin cargo'} · {RESULTADOS.find(r => r.v === resultado)?.l}</p>
                </div>
                <ConformidadCampos conformidad={conformidad} onConformidad={setConformidad} obs={obs} onObs={setObs}
                  nombre={nombre} onNombre={setNombre} dni={dni} onDni={setDni} idPrefix="vs" />
                <div>
                  <p className="text-xs font-semibold text-gray-700 mb-1">Firma del cliente</p>
                  <p className="text-[11px] text-gray-600 mb-2">Firma con el dedo dentro del recuadro. Deja constancia del servicio recibido; no impide reclamos futuros.</p>
                  <FirmaDigital ref={firmaRef} value={firmaUrl} onChange={setFirmaUrl} grande sinGuardar uploadEndpoint={ENDPOINT_ADJUNTOS_SERVICIO} />
                </div>
                <button type="button" onClick={() => setSinFirma(true)}
                  className="w-full h-11 text-sm font-semibold text-red-700 hover:underline disabled:opacity-40" data-testid="cliente-no-firma">
                  El cliente no puede firmar
                </button>
              </>
            )}
          </div>
        )}

        {/* Pie fijo */}
        <div className="shrink-0 border-t border-gray-200 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] flex gap-2 bg-white sm:rounded-b-2xl">
          {hecho ? (
            <button type="button" onClick={onClose} className="flex-1 h-12 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-base font-bold">Cerrar</button>
          ) : saliendo ? (
            <>
              <button type="button" onClick={() => setSaliendo(false)}
                className="h-12 px-4 rounded-xl border border-gray-300 text-sm font-semibold text-gray-700 flex items-center gap-1"><ChevronLeft size={16} /> Seguir cargando</button>
              <button type="button" onClick={onClose} className="flex-1 h-12 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-bold">Descartar</button>
            </>
          ) : sinFirma ? (
            <>
              <button type="button" onClick={() => setSinFirma(false)} disabled={enviando}
                className="h-12 px-4 rounded-xl border border-gray-300 text-sm font-semibold text-gray-700 flex items-center gap-1"><ChevronLeft size={16} /> Firmar</button>
              <button type="button" onClick={() => confirmar(false)} disabled={enviando || !motivoFinal || !dniEsValido(dni)}
                className="flex-1 h-12 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-bold disabled:opacity-50 flex items-center justify-center gap-2">
                {enviando && <RefreshCw size={15} className="animate-spin" />} Guardar sin firma
              </button>
            </>
          ) : (
            <>
              {paso > 1 && (
                <button type="button" onClick={() => setPaso(p => p - 1)} disabled={enviando}
                  className="h-12 px-4 rounded-xl border border-gray-300 text-sm font-semibold text-gray-700 flex items-center gap-1"><ChevronLeft size={16} /> Atrás</button>
              )}
              {paso < 3 ? (
                <button type="button" onClick={() => setPaso(p => p + 1)} disabled={!puedeSiguiente} data-testid="visita-siguiente"
                  className="flex-1 h-12 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-base font-bold disabled:opacity-50 flex items-center justify-center gap-1">
                  Siguiente <ChevronRight size={18} />
                </button>
              ) : (
                <button type="button" onClick={() => confirmar(true)} disabled={enviando || !firmaOk} data-testid="confirmar-visita"
                  className="flex-1 h-12 rounded-xl bg-teal-700 hover:bg-teal-800 text-white text-base font-bold disabled:opacity-50 flex items-center justify-center gap-2">
                  {enviando ? <RefreshCw size={16} className="animate-spin" /> : <CheckCircle2 size={18} />} Confirmar visita
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
