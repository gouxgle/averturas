import { useEffect, useState } from 'react';
import { X, Loader2, ZoomIn, ZoomOut } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * Visor del comprobante de una transferencia. El archivo es privado (`/api/pagos-online/:id/comprobante/:n` pide sesión),
 * por eso se baja con el token y se muestra como blob: imagen con zoom simple o PDF en un iframe.
 */
export function ComprobanteVisor({ pagoId, cantidad, titulo, onClose }: {
  pagoId: string; cantidad: number; titulo?: string; onClose: () => void;
}) {
  const [n, setN] = useState(0);
  const [archivo, setArchivo] = useState<{ n: number; url: string; mime: string } | null>(null);
  const [error, setError] = useState<{ n: number; msg: string } | null>(null);
  const [zoom, setZoom] = useState(false);

  useEffect(() => {
    let url: string | null = null;
    let cancelado = false;
    const token = sessionStorage.getItem('aberturas_token');
    fetch(`/api/pagos-online/${pagoId}/comprobante/${n}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then(async res => {
        if (!res.ok) throw new Error(res.status === 404 ? 'El archivo ya no está disponible' : `Error ${res.status}`);
        const blob = await res.blob();
        if (cancelado) return;
        url = URL.createObjectURL(blob);
        setArchivo({ n, url, mime: blob.type });
      })
      .catch(e => { if (!cancelado) setError({ n, msg: e instanceof Error ? e.message : 'No se pudo cargar el comprobante' }); });
    return () => { cancelado = true; if (url) URL.revokeObjectURL(url); };
  }, [pagoId, n]);

  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', h);
    return () => document.removeEventListener('keydown', h);
  }, [onClose]);

  const actual = archivo && archivo.n === n ? archivo : null;
  const falla = error && error.n === n ? error.msg : null;
  const esPdf = actual?.mime === 'application/pdf';

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-2 sm:p-4 bg-black/70" onClick={onClose} data-testid="visor-comprobante">
      <div className="bg-white rounded-2xl shadow-2xl w-full sm:max-w-3xl max-h-[92dvh] flex flex-col overflow-hidden" onClick={e => e.stopPropagation()}>
        <div className="flex items-center gap-2 px-4 py-3 border-b border-gray-200">
          <p className="text-sm font-bold text-gray-800 flex-1 truncate">{titulo ?? 'Comprobante'}{cantidad > 1 ? ` (${n + 1} de ${cantidad})` : ''}</p>
          {actual && !esPdf && (
            <button onClick={() => setZoom(z => !z)} className="h-9 px-2.5 rounded-lg border border-gray-300 text-xs font-semibold text-gray-700 flex items-center gap-1">
              {zoom ? <ZoomOut size={14} /> : <ZoomIn size={14} />} {zoom ? 'Ajustar' : 'Ampliar'}
            </button>
          )}
          <button onClick={onClose} aria-label="Cerrar" className="h-9 w-9 flex items-center justify-center rounded-lg hover:bg-gray-100"><X size={18} /></button>
        </div>
        <div className="flex-1 min-h-[50dvh] overflow-auto bg-gray-100 flex items-start justify-center">
          {falla ? <p className="p-8 text-sm text-red-600">{falla}</p>
            : !actual ? <div className="p-8 text-gray-500"><Loader2 className="animate-spin" /></div>
            : esPdf ? <iframe src={actual.url} title="Comprobante" className="w-full h-[75dvh] bg-white" />
            : <img src={actual.url} alt="Comprobante de transferencia" onClick={() => setZoom(z => !z)}
                className={cn('block', zoom ? 'max-w-none w-[200%] cursor-zoom-out' : 'max-w-full max-h-[75dvh] object-contain cursor-zoom-in')} />}
        </div>
        {cantidad > 1 && (
          <div className="flex gap-2 p-3 border-t border-gray-200">
            {Array.from({ length: cantidad }, (_, i) => (
              <button key={i} onClick={() => { setN(i); setZoom(false); }}
                className={cn('h-9 px-3 rounded-lg text-xs font-semibold border', i === n ? 'bg-gray-900 text-white border-gray-900' : 'border-gray-300 text-gray-700')}>
                {i + 1}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
