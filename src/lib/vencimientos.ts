import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useAuth } from '@/hooks/useAuth';

export type EstadoVencimiento = 'ok' | 'alerta' | 'urgente' | 'vencido';

export interface RenovacionVenc {
  id: string; fecha: string; vencia_el: string; nuevo_vencimiento: string;
  monto: string | null; nota: string | null; usuario: string | null;
}
export interface AvisoVenc { id: string; vence_el: string; nivel: '10_dias' | '3_dias' | 'vencido'; created_at: string; notif_leida: boolean }

export interface Vencimiento {
  id: string; nombre: string; proveedor: string | null; vence_el: string; periodo_meses: number;
  monto_ref: string | null; notas: string | null;
  /** Versión del registro (control de concurrencia): se devuelve tal cual en PUT y renovar. */
  updated_at: string;
  dias_restantes: number; estado: EstadoVencimiento;
  renovaciones: RenovacionVenc[]; avisos: AvisoVenc[];
}

export interface EventoHistorial {
  tipo: 'renovacion' | 'aviso'; id: string; nombre: string; ocurrio_at: string; fecha: string;
  vence_el: string; nuevo_vencimiento: string | null; nivel: AvisoVenc['nivel'] | null;
  monto: string | null; nota: string | null; usuario: string | null;
}

/** YYYY-MM-DD → DD/MM/AAAA sin pasar por Date (evita el corrimiento de un día por zona horaria). */
export function fmtFechaISO(s: string): string {
  const [y, m, d] = s.split('-');
  return `${d}/${m}/${y}`;
}

/** Suma meses a YYYY-MM-DD (el 31/01 + 1 mes = 28/02). Misma regla que el servidor (`sumarMeses`). */
export function sumarMesesISO(fecha: string, meses: number): string {
  const [y, m, d] = fecha.split('-').map(Number);
  const total = (m - 1) + meses;
  const ny = y + Math.floor(total / 12);
  const nm = total % 12;
  const ultimo = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  return `${ny}-${String(nm + 1).padStart(2, '0')}-${String(Math.min(d, ultimo)).padStart(2, '0')}`;
}

export function textoDias(dias: number): string {
  if (dias < 0) return `Vencido hace ${-dias} día${dias === -1 ? '' : 's'}`;
  if (dias === 0) return 'Vence hoy';
  return `Faltan ${dias} día${dias === 1 ? '' : 's'}`;
}

/** Vencimientos de la plataforma (solo admin; para los demás roles no consulta nada). */
export function useVencimientos() {
  const { user } = useAuth();
  const esAdmin = user?.rol === 'admin';
  const [items, setItems] = useState<Vencimiento[] | null>(null);

  const recargar = useCallback(async () => {
    if (!esAdmin) return;
    try { setItems(await api.get<Vencimiento[]>('/vencimientos', { silent: true })); } catch { /* silencioso */ }
  }, [esAdmin]);

  useEffect(() => {
    if (!esAdmin) return;
    api.get<Vencimiento[]>('/vencimientos', { silent: true }).then(setItems).catch(() => {});
  }, [esAdmin]);

  return { esAdmin, items, recargar };
}
