import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { toast } from 'sonner';
import { toastApiError } from '@/lib/apiError';

interface Estado { activo: boolean; activado_at: string | null; codigos_recuperacion: number }
interface Inicio { secret: string; otpauth: string; qr: string }

const inputCls = 'w-full px-3 h-11 border border-gray-400 rounded-lg text-base focus:outline-none focus:border-slate-700';
const btnPrim = 'h-11 px-4 rounded-lg text-sm font-semibold text-white bg-slate-700 hover:bg-slate-800 disabled:opacity-60';
const btnSec = 'h-11 px-4 rounded-lg text-sm font-medium text-gray-700 border border-gray-400 hover:bg-gray-50';

// Panel "Seguridad de mi cuenta": segundo factor (TOTP) opcional. Visible para todos los roles.
export function PanelSeguridad() {
  const [estado, setEstado] = useState<Estado | null>(null);
  const [inicio, setInicio] = useState<Inicio | null>(null);
  const [codigo, setCodigo] = useState('');
  const [clave, setClave] = useState('');
  const [desactivando, setDesactivando] = useState(false);
  const [recuperacion, setRecuperacion] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);

  async function cargar() {
    try { setEstado(await api.get<Estado>('/auth/2fa/estado')); } catch (e) { toastApiError(e); }
  }
  useEffect(() => {
    api.get<Estado>('/auth/2fa/estado').then(setEstado).catch(e => toastApiError(e));
  }, []);

  async function iniciar() {
    setBusy(true);
    try { setInicio(await api.post<Inicio>('/auth/2fa/iniciar', {})); setCodigo(''); }
    catch (e) { toastApiError(e); }
    setBusy(false);
  }

  async function activar() {
    setBusy(true);
    try {
      const r = await api.post<{ codigos_recuperacion: string[] }>('/auth/2fa/activar', { codigo });
      setRecuperacion(r.codigos_recuperacion);
      setInicio(null);
      toast.success('Segundo factor activado');
      await cargar();
    } catch (e) { toastApiError(e); }
    setBusy(false);
  }

  async function desactivar() {
    setBusy(true);
    try {
      await api.post('/auth/2fa/desactivar', { clave });
      toast.success('Segundo factor desactivado');
      setDesactivando(false); setClave('');
      await cargar();
    } catch (e) { toastApiError(e); }
    setBusy(false);
  }

  if (!estado) return <p className="text-sm text-gray-600">Cargando...</p>;

  return (
    <div className="space-y-4">
      <div>
        <p className="text-sm font-semibold text-gray-800">Verificación en dos pasos</p>
        <p className="text-xs text-gray-600 mt-0.5">
          Opcional. Además de la contraseña, al ingresar te pide un código de 6 dígitos de una app
          como Google Authenticator.
        </p>
        <p className="text-sm mt-2">
          Estado:{' '}
          <span className={estado.activo ? 'font-semibold text-emerald-700' : 'font-semibold text-gray-600'}>
            {estado.activo ? 'Activada' : 'No activada'}
          </span>
          {estado.activo && estado.activado_at && (
            <span className="text-xs text-gray-600"> · desde {new Date(estado.activado_at).toLocaleDateString('es-AR')} · {estado.codigos_recuperacion} códigos de recuperación sin usar</span>
          )}
        </p>
      </div>

      {recuperacion && (
        <div className="bg-amber-50 border border-amber-300 rounded-xl p-4 space-y-3">
          <p className="text-sm font-semibold text-amber-900">Guardá estos códigos de recuperación</p>
          <p className="text-xs text-amber-900">
            Se muestran una sola vez. Cada uno sirve una vez si perdés el celular. Anotalos o guardalos en un lugar seguro.
          </p>
          <div className="grid grid-cols-2 gap-2">
            {recuperacion.map(c => (
              <code key={c} className="bg-white border border-amber-200 rounded px-2 py-2 text-sm text-center font-mono">{c}</code>
            ))}
          </div>
          <button className={btnSec + ' w-full sm:w-auto'}
            onClick={() => { void navigator.clipboard?.writeText(recuperacion.join('\n')); toast.success('Códigos copiados'); }}>
            Copiar códigos
          </button>
          <button className={btnPrim + ' w-full sm:w-auto sm:ml-2'} onClick={() => setRecuperacion(null)}>
            Ya los guardé
          </button>
        </div>
      )}

      {!estado.activo && !inicio && (
        <button className={btnPrim + ' w-full sm:w-auto'} onClick={iniciar} disabled={busy}>Activar</button>
      )}

      {!estado.activo && inicio && (
        <div className="space-y-3">
          <p className="text-sm text-gray-800">1. Escaneá este QR con tu app de autenticación.</p>
          <img src={inicio.qr} alt="Código QR para la app de autenticación" className="w-48 h-48 border border-gray-300 rounded-lg" />
          <p className="text-xs text-gray-600 break-all">
            ¿No podés escanear? Ingresá esta clave a mano: <code className="font-mono">{inicio.secret}</code>
          </p>
          <p className="text-sm text-gray-800">2. Escribí el código de 6 dígitos que muestra la app.</p>
          <input className={inputCls + ' max-w-xs'} inputMode="numeric" autoComplete="one-time-code" maxLength={7}
            placeholder="123456" value={codigo} onChange={e => setCodigo(e.target.value)} />
          <div className="flex flex-col sm:flex-row gap-2">
            <button className={btnPrim} onClick={activar} disabled={busy || codigo.replace(/\s/g, '').length !== 6}>Confirmar y activar</button>
            <button className={btnSec} onClick={() => setInicio(null)}>Cancelar</button>
          </div>
        </div>
      )}

      {estado.activo && !desactivando && (
        <button className={btnSec + ' w-full sm:w-auto'} onClick={() => setDesactivando(true)}>Desactivar</button>
      )}

      {estado.activo && desactivando && (
        <div className="space-y-3">
          <p className="text-sm text-gray-800">Para desactivarlo, ingresá tu contraseña actual.</p>
          <input type="password" className={inputCls + ' max-w-xs'} autoComplete="current-password"
            placeholder="Contraseña" value={clave} onChange={e => setClave(e.target.value)} />
          <div className="flex flex-col sm:flex-row gap-2">
            <button className={btnPrim} onClick={desactivar} disabled={busy || !clave}>Desactivar</button>
            <button className={btnSec} onClick={() => { setDesactivando(false); setClave(''); }}>Cancelar</button>
          </div>
        </div>
      )}
    </div>
  );
}
