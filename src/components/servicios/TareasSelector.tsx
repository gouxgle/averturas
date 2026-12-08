import { useState } from 'react';
import { Check, Plus, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { TAREAS_SUGERIDAS } from '@/lib/servicios';
import { campoCls } from './estilos';

// Tareas realizadas en una visita: chips grandes para tildar las típicas + "otra tarea" escrita a mano (queda como chip
// seleccionado que se quita con la X). Lo comparten la visita en el domicilio y el formulario de la oficina.
export function TareasSelector({ tareas, onChange }: { tareas: string[]; onChange: (t: string[]) => void }) {
  const [otra, setOtra] = useState('');
  const propias = tareas.filter(t => !(TAREAS_SUGERIDAS as readonly string[]).includes(t));
  const alternar = (t: string) => onChange(tareas.includes(t) ? tareas.filter(x => x !== t) : [...tareas, t]);
  const agregar = () => {
    const t = otra.trim().slice(0, 200);
    if (t.length > 0 && !tareas.includes(t) && tareas.length < 40) onChange([...tareas, t]);
    setOtra('');
  };
  const chip = (t: string, propia: boolean) => {
    const on = tareas.includes(t);
    return (
      <button key={t} type="button" onClick={() => alternar(t)} aria-pressed={on} data-testid="tarea-chip"
        className={cn('min-h-11 px-3 py-1.5 rounded-xl border-2 text-sm font-semibold text-left inline-flex items-center gap-1.5 transition-colors',
          on ? 'border-teal-600 bg-teal-50 text-teal-900' : 'border-gray-200 bg-white text-gray-700 hover:bg-gray-50')}>
        {on && !propia && <Check size={15} className="shrink-0" />}
        {t}
        {propia && <X size={15} className="shrink-0" aria-label="Quitar" />}
      </button>
    );
  };
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {TAREAS_SUGERIDAS.map(t => chip(t, false))}
        {propias.map(t => chip(t, true))}
      </div>
      <div className="flex gap-2">
        <input value={otra} onChange={e => setOtra(e.target.value)} maxLength={200} placeholder="Otra tarea…" aria-label="Otra tarea"
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); agregar(); } }} className={cn(campoCls, 'flex-1')} />
        <button type="button" onClick={agregar} disabled={!otra.trim()}
          className="h-11 sm:h-10 px-3 shrink-0 rounded-lg border border-gray-300 text-sm font-semibold text-teal-800 hover:bg-teal-50 disabled:opacity-40 inline-flex items-center gap-1">
          <Plus size={15} /> Agregar
        </button>
      </div>
    </div>
  );
}
