import { Plus, Trash2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { FilaMaterial } from '@/lib/servicios';
import { campoCls } from './estilos';

// Editor de repuestos o materiales de una visita (descripción + cantidad). Compartido por la visita en el domicilio y el
// formulario de la oficina.
export function MaterialesEditor({ materiales, onChange }: { materiales: FilaMaterial[]; onChange: (m: FilaMaterial[]) => void }) {
  return (
    <div className="space-y-2">
      {materiales.map((m, i) => (
        <div key={i} className="flex gap-2">
          <input value={m.descripcion} onChange={e => onChange(materiales.map((x, j) => j === i ? { ...x, descripcion: e.target.value } : x))}
            maxLength={200} placeholder="Repuesto o material" aria-label="Repuesto" className={cn(campoCls, 'flex-1')} />
          <input value={m.cantidad} onChange={e => onChange(materiales.map((x, j) => j === i ? { ...x, cantidad: e.target.value } : x))}
            type="number" min="0.01" step="0.01" aria-label="Cantidad" className={cn(campoCls, 'w-20 sm:w-24')} />
          <button type="button" onClick={() => onChange(materiales.filter((_, j) => j !== i))} aria-label="Quitar"
            className="h-11 sm:h-10 w-11 sm:w-10 shrink-0 rounded-lg border border-gray-300 text-gray-500 hover:text-red-600 flex items-center justify-center"><Trash2 size={15} /></button>
        </div>
      ))}
      <button type="button" onClick={() => onChange([...materiales, { descripcion: '', cantidad: '1' }])}
        className="inline-flex items-center gap-1.5 h-9 text-xs font-semibold text-teal-800 hover:underline"><Plus size={14} /> Agregar repuesto</button>
    </div>
  );
}
