import { useEffect, useRef, useState } from 'react';

export interface PagoOnlineInfo {
  disponible: boolean; motivo?: string;
  saldo: number; cobrado: number;
  sena_pct: number; sena_monto: number | null; total_monto: number; cuotas_max: number;
  pagos: {
    id: string; tipo: 'sena' | 'total';
    monto: number;
    estado: 'pendiente' | 'aprobado' | 'en_proceso' | 'rechazado' | 'cancelado' | 'reembolsado' | 'contracargo';
    created_at: string; aprobado_at: string | null;
  }[];
}

export type AvisoPago = 'confirmando' | 'ok' | 'error' | null;

const POLL_MS = 3000;
const POLL_MAX_MS = 60_000;

interface Retorno { pago: 'ok' | 'pendiente' | 'error' | null; paymentId: string | null }

function leerRetorno(): Retorno {
  const q = new URLSearchParams(window.location.search);
  const p = q.get('pago');
  const pago = p === 'ok' || p === 'pendiente' || p === 'error' ? p : null;
  return { pago, paymentId: q.get('payment_id') || q.get('collection_id') };
}

const aprobados = (d: { pago_online?: PagoOnlineInfo | null }) =>
  (d.pago_online?.pagos ?? []).filter(p => p.estado === 'aprobado').length;

/**
 * Maneja la vuelta de Mercado Pago (?pago=ok|pendiente|error + payment_id): confirma una vez,
 * consulta el link cada 3 s hasta 60 s o hasta ver un pago aprobado, y limpia la URL.
 * `onDatos` recibe cada respuesta del GET para refrescar la página.
 */
export function useRetornoMercadoPago(token: string | undefined, onDatos: (d: { pago_online?: PagoOnlineInfo | null }) => void): AvisoPago {
  const [retorno] = useState(leerRetorno);
  const [aviso, setAviso] = useState<AvisoPago>(
    retorno.pago === 'error' ? 'error' : retorno.pago ? 'confirmando' : null,
  );
  const onDatosRef = useRef(onDatos);
  useEffect(() => { onDatosRef.current = onDatos; });

  useEffect(() => {
    if (!token || !retorno.pago) return;
    // Evita que recargar repita la confirmación.
    window.history.replaceState(null, '', window.location.pathname);
    if (retorno.pago === 'error') return;

    let cancelado = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const inicio = Date.now();

    // base = cantidad de pagos aprobados en la primera lectura; un pago nuevo aprobado = listo.
    async function consultar(base: number | null, yaAprobado: boolean) {
      let n = base;
      try {
        const r = await fetch(`/api/pub/presupuesto/${token}`);
        if (r.ok) {
          const d = await r.json();
          if (cancelado) return;
          onDatosRef.current(d);
          const hoy = aprobados(d);
          if (yaAprobado) { setAviso('ok'); return; }
          if (n === null) n = hoy;
          else if (hoy > n) { setAviso('ok'); return; }
        }
      } catch { /* sigue intentando */ }
      if (cancelado) return;
      if (Date.now() - inicio >= POLL_MAX_MS) { setAviso(null); return; }
      timer = setTimeout(() => consultar(n, false), POLL_MS);
    }

    (async () => {
      let yaAprobado = false;
      if (retorno.paymentId) {
        try {
          const r = await fetch(`/api/pub/presupuesto/${token}/pago-confirmar`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ payment_id: retorno.paymentId }),
          });
          const d = await r.json().catch(() => ({}));
          yaAprobado = r.ok && d.estado === 'aprobado';
        } catch { /* el webhook lo puede confirmar igual */ }
      }
      if (!cancelado) consultar(null, yaAprobado);
    })();

    return () => { cancelado = true; if (timer) clearTimeout(timer); };
  }, [token, retorno]);

  return aviso;
}
