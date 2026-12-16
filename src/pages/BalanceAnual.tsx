import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend,
} from 'recharts';
import {
  BarChart3, TrendingUp, TrendingDown, AlertTriangle, Download, FileText, Info,
  FileSpreadsheet, DollarSign, Receipt, Users, Wallet, Ticket, RotateCcw,
} from 'lucide-react';
import { api } from '@/lib/api';
import { SectionHero } from '@/components/SectionHero';
import { formatCurrency, fechaDiaAR } from '@/lib/utils';
import { armarCsv, descargarCsv } from '@/lib/csv';

// ── Tipos (espejo de server/src/lib/informes.ts → BalanceAnio) ───────────────

interface BalanceMes {
  mes: number; presupuestos: number; vendidos: number; vendidos_monto: number;
  venta_rapida_cant: number; venta_rapida_monto: number; entregas: number; entregas_monto: number;
  cobrado: number; nuevos: number; importados: number; devoluciones: number; reintegros: number;
}
interface BalanceAnio {
  anio: number;
  tiene_datos: boolean;
  meses: BalanceMes[];
  presupuestos: {
    emitidos: number; emitidos_monto: number; vendidos: number; vendidos_monto: number;
    rechazados: number; rechazados_monto: number; anulados: number; anulados_monto: number;
    pendientes: number; pendientes_monto: number; pendientes_vencidos: number;
    en_curso: number; en_curso_monto: number; entregados: number; entregados_monto: number;
    conversion_cant_pct: number; conversion_monto_pct: number; ticket_promedio: number;
  };
  venta_rapida: { cant: number; monto: number };
  ventas_total: number;
  ventas_netas: number;
  entregas: { remitos: number; operaciones_monto: number };
  cobrado: { total: number; por_medio: { forma_pago: string; monto: number }[] };
  pendiente_cobro: { cant: number; monto: number };
  devoluciones: { cant: number; monto: number };
  reintegros: { cant: number; monto: number };
  clientes: {
    nuevos: number; importados: number; dias_importacion: { fecha: string; cant: number }[];
    compraron: number; nuevos_que_compraron: number;
  };
  top_clientes: { id: string; nombre: string; apellido: string | null; razon_social: string | null; monto: number; cant_ops: number }[];
  top_familias: { familia: string; unidades: number; monto: number }[];
  top_productos: { producto_id: string; nombre: string; unidades: number; monto: number }[];
  vendedores: { usuario_id: string; nombre: string; presupuestos: number; vendidos: number; vendidos_monto: number }[];
  visitas: { total: number; convertidas: number; cobradas: number; bonificadas: number; sin_cargo: number; monto_cobrado: number };
  compras: { oc_cant: number; oc_total: number; facturas_cant: number; facturas_total: number; deuda_actual: number };
  postventa: {
    seguimientos: number; respondidos: number;
    prom_productos: number | null; prom_entrega: number | null; prom_atencion: number | null;
  };
}
interface Balance {
  anio: number; hoy: string; primer_dato: string | null;
  actual: BalanceAnio; anterior: BalanceAnio;
  pendiente_cobro_total: { cant: number; monto: number };
}

type SegmentoRecuperar = 'con_interes' | 'sin_respuesta' | 'vencidos' | 'rechazados' | 'sin_enviar';
interface ParaRecuperar {
  por_segmento: Record<SegmentoRecuperar, { cantidad: number; monto: number }>;
  total: { cantidad: number; monto: number };
  motivos_rechazo: { motivo: string; cantidad: number; monto: number }[];
  visitas_sin_presupuesto: number;
  clientes_multiples: number;
}

const SEGMENTOS_RECUPERAR: { clave: SegmentoRecuperar; label: string; color: string }[] = [
  { clave: 'con_interes', label: 'Con interés (el cliente respondió)', color: 'bg-green-500' },
  { clave: 'sin_respuesta', label: 'Sin respuesta', color: 'bg-amber-400' },
  { clave: 'vencidos', label: 'Vencidos', color: 'bg-orange-500' },
  { clave: 'rechazados', label: 'Rechazados', color: 'bg-red-400' },
  { clave: 'sin_enviar', label: 'Sin enviar', color: 'bg-gray-400' },
];
const URL_RECUPERAR = '/presupuestos?tab=recuperar';

const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const $ = (n: number) => formatCurrency(n);
const nombreCliente = (c: { nombre: string; apellido: string | null; razon_social: string | null }) =>
  c.razon_social || `${c.apellido ?? ''} ${c.nombre}`.trim();
const fechaLarga = (iso: string) => {
  const d = new Date(iso.slice(0, 10) + 'T12:00:00');
  return `${d.getDate()} de ${MESES[d.getMonth()].toLowerCase()} de ${d.getFullYear()}`;
};

// ── Piezas ────────────────────────────────────────────────────────────────────

/** Variación contra el año anterior; no se muestra si el anterior no tiene datos o vale 0. */
function Variacion({ cur, prev, mostrar, malaSiSube }: { cur: number; prev: number; mostrar: boolean; malaSiSube?: boolean }) {
  if (!mostrar || prev <= 0) return null;
  const pct = Math.round(((cur - prev) / prev) * 100);
  if (pct === 0) return <span className="text-xs text-gray-500">igual que el año anterior</span>;
  const sube = pct > 0;
  const bueno = malaSiSube ? !sube : sube;
  return (
    <span className={`inline-flex items-center gap-0.5 text-xs font-medium ${bueno ? 'text-green-600' : 'text-red-500'}`}>
      {sube ? <TrendingUp size={11} /> : <TrendingDown size={11} />}
      {sube ? '+' : ''}{pct}% vs año ant.
    </span>
  );
}

function Kpi({ icon, color, label, value, sub, variacion }: {
  icon: ReactNode; color: string; label: string; value: string; sub?: ReactNode; variacion?: ReactNode;
}) {
  return (
    <div className="bg-white rounded-2xl border border-gray-400 shadow-lg p-4 flex flex-col gap-1.5 min-w-0 break-inside-avoid">
      <div className={`w-9 h-9 rounded-xl ${color} flex items-center justify-center`}>{icon}</div>
      <div className="text-[11px] font-medium text-gray-600 uppercase tracking-wide mt-0.5">{label}</div>
      <div className="text-xl sm:text-2xl font-bold text-gray-900 leading-tight break-words">{value}</div>
      {sub && <div className="text-xs text-gray-600">{sub}</div>}
      {variacion}
    </div>
  );
}

function Tarjeta({ titulo, children, className = '' }: { titulo: string; children: ReactNode; className?: string }) {
  return (
    <section className={`bg-white rounded-2xl border border-gray-400 shadow-lg p-4 min-w-0 break-inside-avoid ${className}`}>
      <h2 className="text-sm font-bold text-gray-800 mb-3">{titulo}</h2>
      {children}
    </section>
  );
}

function Fila({ label, valor, sub }: { label: string; valor: ReactNode; sub?: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1.5 border-b border-gray-200 last:border-0 text-sm">
      <span className="text-gray-600 min-w-0">{label}{sub && <span className="block text-xs text-gray-500">{sub}</span>}</span>
      <span className="font-semibold text-gray-900 text-right shrink-0">{valor}</span>
    </div>
  );
}

function Vacio() { return <p className="text-sm text-gray-500">Sin datos en este año.</p>; }

function Barra({ label, cant, monto, max, color, nota }: { label: string; cant: number; monto: number; max: number; color: string; nota?: string }) {
  const pct = max > 0 ? Math.max(cant > 0 ? 2 : 0, Math.round((cant / max) * 100)) : 0;
  return (
    <div className="space-y-1">
      <div className="flex justify-between gap-3 text-sm">
        <span className="text-gray-700 min-w-0">{label}{nota && <span className="text-xs text-gray-500"> · {nota}</span>}</span>
        <span className="font-semibold text-gray-900 text-right shrink-0">{cant} <span className="font-normal text-gray-500">· {$(monto)}</span></span>
      </div>
      <div className="h-2 bg-gray-100 rounded-full overflow-hidden">
        <div className={`h-full rounded-full ${color}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function VentasParaRecuperar({ r }: { r: ParaRecuperar }) {
  const maxMonto = Math.max(1, ...SEGMENTOS_RECUPERAR.map(sg => r.por_segmento[sg.clave]?.monto ?? 0));
  return (
    <Tarjeta titulo="Ventas para recuperar">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3 mb-4">
        <div>
          <div className="text-[11px] font-medium text-gray-600 uppercase tracking-wide">Total en juego</div>
          <div className="text-3xl font-extrabold text-gray-900 leading-tight break-words">{$(r.total.monto)}</div>
          <div className="text-sm text-gray-600">{r.total.cantidad} {r.total.cantidad === 1 ? 'presupuesto' : 'presupuestos'} para recontactar</div>
        </div>
        <Link to={URL_RECUPERAR}
          className="no-imprimir h-11 px-4 rounded-xl text-white text-sm font-bold inline-flex items-center justify-center gap-1.5"
          style={{ backgroundColor: 'var(--accent-reportes-deep)' }}>
          <RotateCcw size={15} /> Ir a la lista para recontactar
        </Link>
      </div>
      <div className="space-y-1">
        {SEGMENTOS_RECUPERAR.map(sg => {
          const v = r.por_segmento[sg.clave] ?? { cantidad: 0, monto: 0 };
          const pct = v.monto > 0 ? Math.max(2, Math.round((v.monto / maxMonto) * 100)) : 0;
          return (
            <Link key={sg.clave} to={`${URL_RECUPERAR}&segmento=${sg.clave}`}
              className="block rounded-lg px-2 py-2 -mx-2 hover:bg-gray-50 min-h-11">
              <div className="flex justify-between gap-3 text-sm">
                <span className="text-gray-700 min-w-0">{sg.label}</span>
                <span className="font-semibold text-gray-900 text-right shrink-0">{v.cantidad} <span className="font-normal text-gray-500">· {$(v.monto)}</span></span>
              </div>
              <div className="h-2 bg-gray-100 rounded-full overflow-hidden mt-1">
                <div className={`h-full rounded-full ${sg.color}`} style={{ width: `${pct}%` }} />
              </div>
            </Link>
          );
        })}
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-4">
        <div>
          <h3 className="text-xs font-bold text-gray-700 uppercase tracking-wide mb-1">Motivos de rechazo</h3>
          {r.motivos_rechazo.length === 0
            ? <p className="text-sm text-gray-500">Sin rechazos con motivo.</p>
            : r.motivos_rechazo.map(m => <Fila key={m.motivo} label={m.motivo} sub={`${m.cantidad} ${m.cantidad === 1 ? 'presupuesto' : 'presupuestos'}`} valor={$(m.monto)} />)}
        </div>
        <div>
          <h3 className="text-xs font-bold text-gray-700 uppercase tracking-wide mb-1">Otras oportunidades</h3>
          <Link to={`${URL_RECUPERAR}&segmento=visitas`} className="block hover:bg-gray-50 rounded-lg">
            <Fila label="Visitas sin presupuesto" valor={r.visitas_sin_presupuesto} />
          </Link>
          <Link to={`${URL_RECUPERAR}&segmento=clientes`} className="block hover:bg-gray-50 rounded-lg">
            <Fila label="Clientes con varios presupuestos y sin compra" valor={r.clientes_multiples} />
          </Link>
        </div>
      </div>
      <p className="text-xs text-gray-500 mt-3">Es una foto de hoy (últimos 12 meses), no del año elegido.</p>
    </Tarjeta>
  );
}

// ── Página ────────────────────────────────────────────────────────────────────

export function BalanceAnual({ selectorVista }: { selectorVista: ReactNode }) {
  const anioActual = Number(fechaDiaAR(new Date()).slice(0, 4));
  const [anio, setAnio] = useState(anioActual);
  const [data, setData] = useState<Balance | null>(null);
  const [error, setError] = useState('');
  const [cargando, setCargando] = useState(true);
  const [intento, setIntento] = useState(0);
  const [recuperar, setRecuperar] = useState<ParaRecuperar | null>(null);

  // Foto de hoy, no depende del año. Si el endpoint falla o no existe, la tarjeta simplemente no se muestra.
  useEffect(() => {
    let vivo = true;
    api.get<{ resumen?: ParaRecuperar }>('/operaciones/para-recuperar?resumen=1')
      .then(d => { if (vivo && d?.resumen?.por_segmento && d.resumen.total) setRecuperar(d.resumen); })
      .catch(() => { /* sin tarjeta */ });
    return () => { vivo = false; };
  }, []);

  useEffect(() => {
    let vivo = true;
    api.get<Balance>(`/informes/balance?anio=${anio}`)
      .then(d => { if (vivo) { setData(d); setError(''); } })
      .catch(() => { if (vivo) setError('No se pudo cargar el balance'); })
      .finally(() => { if (vivo) setCargando(false); });
    return () => { vivo = false; };
  }, [anio, intento]);

  const anios = useMemo(() => Array.from({ length: Math.min(8, anioActual - 2020 + 1) }, (_, i) => anioActual - i), [anioActual]);

  const a = data?.actual;
  const p = data?.anterior;
  const conAnt = !!p?.tiene_datos;

  const exportarCSV = () => {
    if (!data || !a) return;
    const rows: (string | number)[][] = [
      ['BALANCE ANUAL', a.anio],
      ['Datos desde', data.primer_dato ?? ''],
      [],
      ['PRESUPUESTOS', 'Cantidad', 'Monto'],
      ['Emitidos', a.presupuestos.emitidos, a.presupuestos.emitidos_monto],
      ['Vendidos', a.presupuestos.vendidos, a.presupuestos.vendidos_monto],
      ['Rechazados', a.presupuestos.rechazados, a.presupuestos.rechazados_monto],
      ['Anulados', a.presupuestos.anulados, a.presupuestos.anulados_monto],
      ['Pendientes', a.presupuestos.pendientes, a.presupuestos.pendientes_monto],
      ['  de ellos vencidos', a.presupuestos.pendientes_vencidos, ''],
      ['En curso (vendidos sin entregar)', a.presupuestos.en_curso, a.presupuestos.en_curso_monto],
      ['Entregados', a.presupuestos.entregados, a.presupuestos.entregados_monto],
      ['Conversión por cantidad %', a.presupuestos.conversion_cant_pct],
      ['Conversión por monto %', a.presupuestos.conversion_monto_pct],
      ['Ticket promedio', a.presupuestos.ticket_promedio],
      ['Venta rápida', a.venta_rapida.cant, a.venta_rapida.monto],
      ['Ventas total', '', a.ventas_total],
      ['Devoluciones', a.devoluciones.cant, a.devoluciones.monto],
      ['Reintegros', a.reintegros.cant, a.reintegros.monto],
      ['Ventas netas', '', a.ventas_netas],
      ['Cobrado', '', a.cobrado.total],
      ['Pendiente de cobro hoy (ventas del año)', a.pendiente_cobro.cant, a.pendiente_cobro.monto],
      ['Clientes nuevos', a.clientes.nuevos],
      ['Clientes importados', a.clientes.importados],
      ['Clientes que compraron', a.clientes.compraron],
      ['Nuevos que compraron', a.clientes.nuevos_que_compraron],
      [],
      ['MES A MES', 'Presupuestos', 'Vendidos', 'Monto vendido', 'Venta rápida', 'Entregas', 'Cobrado', 'Clientes nuevos'],
      ...a.meses.map(m => [MESES[m.mes - 1], m.presupuestos, m.vendidos, m.vendidos_monto, m.venta_rapida_monto, m.entregas, m.cobrado, m.nuevos]),
      [],
      ...(recuperar ? [
        ['VENTAS PARA RECUPERAR (foto de hoy, últimos 12 meses)', 'Cantidad', 'Monto'],
        ...SEGMENTOS_RECUPERAR.map(sg => [sg.label, recuperar.por_segmento[sg.clave]?.cantidad ?? 0, recuperar.por_segmento[sg.clave]?.monto ?? 0]),
        ['Total en juego', recuperar.total.cantidad, recuperar.total.monto],
        ['Motivos de rechazo', 'Cantidad', 'Monto'],
        ...recuperar.motivos_rechazo.map(m => [m.motivo, m.cantidad, m.monto]),
        ['Visitas sin presupuesto', recuperar.visitas_sin_presupuesto, ''],
        ['Clientes con varios presupuestos y sin compra', recuperar.clientes_multiples, ''],
        [],
      ] as (string | number)[][] : []),
      ['COBRADO POR MEDIO', 'Monto'],
      ...a.cobrado.por_medio.map(m => [m.forma_pago, m.monto]),
      [],
      ['TOP CLIENTES', 'Monto', 'Operaciones'],
      ...a.top_clientes.map(c => [nombreCliente(c), c.monto, c.cant_ops]),
      [],
      ['TOP FAMILIAS', 'Unidades', 'Monto'],
      ...a.top_familias.map(f => [f.familia, f.unidades, f.monto]),
      [],
      ['TOP PRODUCTOS', 'Unidades', 'Monto'],
      ...a.top_productos.map(f => [f.nombre, f.unidades, f.monto]),
      [],
      ['VENDEDORES', 'Presupuestos', 'Vendidos', 'Monto vendido'],
      ...a.vendedores.map(v => [v.nombre, v.presupuestos, v.vendidos, v.vendidos_monto]),
    ];
    descargarCsv(`balance_${a.anio}.csv`, armarCsv(rows, { bom: true, escapar: true }));
  };

  const hero = (
    <SectionHero
      section="reportes"
      icon={BarChart3}
      title="Balance anual"
      sub="El año completo: qué se presupuestó, vendió, cobró y quedó pendiente"
      actions={<>
        <select value={anio} onChange={e => { setCargando(true); setAnio(Number(e.target.value)); }}
          aria-label="Año"
          className="h-11 sm:h-9 text-base sm:text-sm border border-gray-300 rounded-lg px-3 bg-white font-semibold">
          {anios.map(y => <option key={y} value={y}>{y}</option>)}
        </select>
        <button onClick={() => window.print()} disabled={!data}
          className="h-11 sm:h-9 flex items-center gap-1.5 px-3 border border-red-200 text-red-600 bg-white/70 hover:bg-red-50 rounded-lg text-xs font-medium disabled:opacity-50">
          <FileText size={13} /> Imprimir / PDF
        </button>
        <button onClick={exportarCSV} disabled={!data}
          className="h-11 sm:h-9 flex items-center gap-1.5 px-3 border border-green-200 text-green-700 bg-white/70 hover:bg-green-50 rounded-lg text-xs font-medium disabled:opacity-50">
          <Download size={13} /> CSV
        </button>
      </>}
    />
  );

  return (
    <div className="p-3 sm:p-4 lg:p-6 space-y-5 max-w-[1440px] mx-auto" data-section="reportes">
      <style>{`
        @media print {
          @page { size: A4; margin: 10mm; }
          body * { visibility: hidden; }
          #balance-imprimible, #balance-imprimible * { visibility: visible; }
          #balance-imprimible { position: absolute; left: 0; top: 0; width: 100%; background: #fff; }
          #balance-imprimible .no-imprimir { display: none !important; }
          #balance-imprimible section, #balance-imprimible tr { break-inside: avoid; }
          #balance-imprimible * { box-shadow: none !important; }
        }
      `}</style>
      <div className="no-print">{hero}</div>
      <div className="no-print">{selectorVista}</div>

      {error && (
        <div className="p-8 text-center bg-white rounded-2xl border border-gray-400">
          <AlertTriangle size={32} className="text-red-400 mx-auto mb-2" />
          <p className="text-gray-600 text-sm">{error}</p>
          <button onClick={() => { setCargando(true); setIntento(i => i + 1); }} className="mt-3 h-11 text-sm text-blue-600 hover:underline">Reintentar</button>
        </div>
      )}

      {!error && (cargando || !data || !a || !p) && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {Array.from({ length: 8 }).map((_, i) => <div key={i} className="bg-white rounded-2xl border border-gray-200 h-28 animate-pulse" />)}
        </div>
      )}

      {!error && !cargando && data && a && p && (
        <div id="balance-imprimible" className="space-y-5">
          <h2 className="hidden print:block text-xl font-extrabold text-gray-900">Balance anual {a.anio}</h2>

          {data.primer_dato && data.primer_dato > `${a.anio}-01-01` && (
            <div className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800">
              <Info size={16} className="mt-0.5 shrink-0" />
              <span>
                {data.primer_dato.slice(0, 4) > String(a.anio)
                  ? <>El sistema tiene datos desde el <b>{fechaLarga(data.primer_dato)}</b>: no hay información de {a.anio}.</>
                  : <>El sistema tiene datos desde el <b>{fechaLarga(data.primer_dato)}</b>: los meses anteriores de {a.anio} figuran en cero.</>}
              </span>
            </div>
          )}
          {a.clientes.importados > 0 && (
            <div className="flex items-start gap-2 rounded-xl border border-blue-200 bg-blue-50 p-3 text-sm text-blue-800">
              <Info size={16} className="mt-0.5 shrink-0" />
              <span>
                Se detectó una importación masiva de <b>{a.clientes.importados}</b> clientes
                ({a.clientes.dias_importacion.map(d => fechaLarga(d.fecha)).join(', ')}): no se suman a los clientes nuevos.
              </span>
            </div>
          )}

          {/* KPIs */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Kpi icon={<FileSpreadsheet size={16} className="text-purple-600" />} color="bg-purple-100" label="Presupuestado"
              value={$(a.presupuestos.emitidos_monto)} sub={`${a.presupuestos.emitidos} presupuestos emitidos`}
              variacion={<Variacion cur={a.presupuestos.emitidos_monto} prev={p.presupuestos.emitidos_monto} mostrar={conAnt} />} />
            <Kpi icon={<DollarSign size={16} className="text-green-600" />} color="bg-green-100" label="Vendido"
              value={$(a.presupuestos.vendidos_monto)}
              sub={<>{a.presupuestos.vendidos} vendidos · conversión <b>{a.presupuestos.conversion_cant_pct}%</b> ({a.presupuestos.conversion_monto_pct}% del monto)
                {a.venta_rapida.cant > 0 && <> · + venta rápida {$(a.venta_rapida.monto)}</>}</>}
              variacion={<Variacion cur={a.presupuestos.vendidos_monto} prev={p.presupuestos.vendidos_monto} mostrar={conAnt} />} />
            <Kpi icon={<Wallet size={16} className="text-emerald-600" />} color="bg-emerald-100" label="Cobrado"
              value={$(a.cobrado.total)} sub="Caja real, sin saldo a favor"
              variacion={<Variacion cur={a.cobrado.total} prev={p.cobrado.total} mostrar={conAnt} />} />
            <Kpi icon={<Receipt size={16} className="text-red-600" />} color="bg-red-100" label="Pendiente de cobro hoy"
              value={$(a.pendiente_cobro.monto)}
              sub={<>{a.pendiente_cobro.cant} ventas de {a.anio} con saldo · en total hoy: {$(data.pendiente_cobro_total.monto)}</>}
              variacion={<Variacion cur={a.pendiente_cobro.monto} prev={p.pendiente_cobro.monto} mostrar={conAnt} malaSiSube />} />
            <Kpi icon={<Ticket size={16} className="text-blue-600" />} color="bg-blue-100" label="Ticket promedio"
              value={$(a.presupuestos.ticket_promedio)} sub="Monto vendido / cantidad vendida"
              variacion={<Variacion cur={a.presupuestos.ticket_promedio} prev={p.presupuestos.ticket_promedio} mostrar={conAnt} />} />
            <Kpi icon={<Users size={16} className="text-cyan-600" />} color="bg-cyan-100" label="Clientes nuevos"
              value={String(a.clientes.nuevos)} sub={a.clientes.importados > 0 ? `+ ${a.clientes.importados} importados (aparte)` : 'Altas del año'}
              variacion={<Variacion cur={a.clientes.nuevos} prev={p.clientes.nuevos} mostrar={conAnt} />} />
            <Kpi icon={<Users size={16} className="text-indigo-600" />} color="bg-indigo-100" label="Clientes que compraron"
              value={String(a.clientes.compraron)} sub={`${a.clientes.nuevos_que_compraron} de ellos son nuevos`}
              variacion={<Variacion cur={a.clientes.compraron} prev={p.clientes.compraron} mostrar={conAnt} />} />
            <Kpi icon={<DollarSign size={16} className="text-gray-700" />} color="bg-gray-100" label="Ventas netas"
              value={$(a.ventas_netas)} sub={`Vendido + venta rápida − devoluciones (${$(a.devoluciones.monto)})`}
              variacion={<Variacion cur={a.ventas_netas} prev={p.ventas_netas} mostrar={conAnt} />} />
          </div>

          {/* Embudo */}
          <Tarjeta titulo="Embudo de presupuestos">
            {a.presupuestos.emitidos === 0 ? <Vacio /> : (
              <div className="space-y-3">
                <Barra label="Emitidos" cant={a.presupuestos.emitidos} monto={a.presupuestos.emitidos_monto} max={a.presupuestos.emitidos} color="bg-purple-500" />
                <Barra label="Vendidos" cant={a.presupuestos.vendidos} monto={a.presupuestos.vendidos_monto} max={a.presupuestos.emitidos} color="bg-green-500" />
                <div className="pl-4 space-y-3 border-l-2 border-gray-200">
                  <Barra label="En curso (sin entregar)" cant={a.presupuestos.en_curso} monto={a.presupuestos.en_curso_monto} max={a.presupuestos.emitidos} color="bg-sky-400" />
                  <Barra label="Entregados" cant={a.presupuestos.entregados} monto={a.presupuestos.entregados_monto} max={a.presupuestos.emitidos} color="bg-emerald-600" />
                </div>
                <Barra label="Rechazados" cant={a.presupuestos.rechazados} monto={a.presupuestos.rechazados_monto} max={a.presupuestos.emitidos} color="bg-red-400" />
                <Barra label="Anulados" cant={a.presupuestos.anulados} monto={a.presupuestos.anulados_monto} max={a.presupuestos.emitidos} color="bg-gray-400" />
                <Barra label="Pendientes de respuesta" cant={a.presupuestos.pendientes} monto={a.presupuestos.pendientes_monto} max={a.presupuestos.emitidos} color="bg-amber-400"
                  nota={`${a.presupuestos.pendientes_vencidos} vencidos`} />
              </div>
            )}
          </Tarjeta>

          {recuperar && <VentasParaRecuperar r={recuperar} />}

          {/* Mes a mes */}
          <Tarjeta titulo="Mes a mes">
            <div className="h-60 mb-4">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={a.meses.map(m => ({ mes: MESES[m.mes - 1].slice(0, 3), Vendido: m.vendidos_monto + m.venta_rapida_monto, Cobrado: m.cobrado }))}
                  margin={{ left: 0, right: 8, top: 4, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="mes" tick={{ fontSize: 11 }} />
                  <YAxis width={48} tick={{ fontSize: 11 }} tickFormatter={(v: number) => (v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `${Math.round(v / 1e3)}K` : String(v))} />
                  <Tooltip formatter={(v) => $(Number(v))} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Bar dataKey="Vendido" fill="#22c55e" radius={[3, 3, 0, 0]} isAnimationActive={false} />
                  <Bar dataKey="Cobrado" fill="#3b82f6" radius={[3, 3, 0, 0]} isAnimationActive={false} />
                </BarChart>
              </ResponsiveContainer>
            </div>

            {/* Desktop: tabla · mobile: tarjetas (mismo componente) */}
            <table className="hidden sm:table w-full text-sm">
              <thead>
                <tr className="text-left text-[11px] uppercase tracking-wide text-gray-500 border-b border-gray-300">
                  <th className="py-2 pr-2 font-medium">Mes</th>
                  <th className="py-2 px-2 font-medium text-right">Presup.</th>
                  <th className="py-2 px-2 font-medium text-right">Vendidos</th>
                  <th className="py-2 px-2 font-medium text-right">Monto vendido</th>
                  <th className="py-2 px-2 font-medium text-right">Venta rápida</th>
                  <th className="py-2 px-2 font-medium text-right">Entregas</th>
                  <th className="py-2 px-2 font-medium text-right">Cobrado</th>
                  <th className="py-2 pl-2 font-medium text-right">Clientes nuevos</th>
                </tr>
              </thead>
              <tbody>
                {a.meses.map(m => (
                  <tr key={m.mes} className="border-b border-gray-200 last:border-0">
                    <td className="py-1.5 pr-2 font-medium text-gray-800">{MESES[m.mes - 1]}</td>
                    <td className="py-1.5 px-2 text-right">{m.presupuestos}</td>
                    <td className="py-1.5 px-2 text-right">{m.vendidos}</td>
                    <td className="py-1.5 px-2 text-right">{$(m.vendidos_monto)}</td>
                    <td className="py-1.5 px-2 text-right">{$(m.venta_rapida_monto)}</td>
                    <td className="py-1.5 px-2 text-right">{m.entregas}</td>
                    <td className="py-1.5 px-2 text-right">{$(m.cobrado)}</td>
                    <td className="py-1.5 pl-2 text-right">{m.nuevos}</td>
                  </tr>
                ))}
                <tr className="font-bold text-gray-900 border-t-2 border-gray-400">
                  <td className="py-2 pr-2">Total</td>
                  <td className="py-2 px-2 text-right">{a.presupuestos.emitidos}</td>
                  <td className="py-2 px-2 text-right">{a.presupuestos.vendidos}</td>
                  <td className="py-2 px-2 text-right">{$(a.presupuestos.vendidos_monto)}</td>
                  <td className="py-2 px-2 text-right">{$(a.venta_rapida.monto)}</td>
                  <td className="py-2 px-2 text-right">{a.entregas.remitos}</td>
                  <td className="py-2 px-2 text-right">{$(a.cobrado.total)}</td>
                  <td className="py-2 pl-2 text-right">{a.clientes.nuevos}</td>
                </tr>
              </tbody>
            </table>
            <div className="sm:hidden space-y-2">
              {a.meses.map(m => (
                <div key={m.mes} className="rounded-xl border border-gray-200 p-3">
                  <div className="font-semibold text-gray-800 mb-1">{MESES[m.mes - 1]}</div>
                  <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs text-gray-600">
                    <span>Presupuestos: <b className="text-gray-900">{m.presupuestos}</b></span>
                    <span>Vendidos: <b className="text-gray-900">{m.vendidos}</b></span>
                    <span className="col-span-2">Monto vendido: <b className="text-gray-900">{$(m.vendidos_monto)}</b></span>
                    <span className="col-span-2">Venta rápida: <b className="text-gray-900">{$(m.venta_rapida_monto)}</b></span>
                    <span>Entregas: <b className="text-gray-900">{m.entregas}</b></span>
                    <span>Nuevos: <b className="text-gray-900">{m.nuevos}</b></span>
                    <span className="col-span-2">Cobrado: <b className="text-gray-900">{$(m.cobrado)}</b></span>
                  </div>
                </div>
              ))}
            </div>
            <p className="text-xs text-gray-500 mt-2">Entregas: {a.entregas.remitos} remitos entregados, por {$(a.entregas.operaciones_monto)} de presupuestos.</p>
          </Tarjeta>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <Tarjeta titulo="Cobrado por medio de pago">
              {a.cobrado.por_medio.length === 0 ? <Vacio /> : a.cobrado.por_medio.map(m => (
                <Fila key={m.forma_pago} label={m.forma_pago}
                  valor={<>{$(m.monto)} <span className="font-normal text-gray-500">({a.cobrado.total > 0 ? Math.round((m.monto / a.cobrado.total) * 100) : 0}%)</span></>} />
              ))}
            </Tarjeta>

            <Tarjeta titulo="Top 10 clientes por monto vendido">
              {a.top_clientes.length === 0 ? <Vacio /> : a.top_clientes.map((c, i) => (
                <Fila key={c.id} label={`${i + 1}. ${nombreCliente(c)}`} sub={`${c.cant_ops} ${c.cant_ops === 1 ? 'operación' : 'operaciones'}`} valor={$(c.monto)} />
              ))}
            </Tarjeta>

            <Tarjeta titulo="Familias de producto">
              {a.top_familias.length === 0 ? <Vacio /> : a.top_familias.map(f => (
                <Fila key={f.familia} label={f.familia} sub={`${f.unidades} u.`} valor={$(f.monto)} />
              ))}
            </Tarjeta>

            <Tarjeta titulo="Top 10 productos">
              {a.top_productos.length === 0 ? <Vacio /> : a.top_productos.map(f => (
                <Fila key={f.producto_id} label={f.nombre} sub={`${f.unidades} u.`} valor={$(f.monto)} />
              ))}
            </Tarjeta>

            {a.vendedores.length > 0 && (
              <Tarjeta titulo="Por vendedor">
                {a.vendedores.map(v => (
                  <Fila key={v.usuario_id} label={v.nombre} sub={`${v.presupuestos} presupuestos · ${v.vendidos} vendidos`} valor={$(v.vendidos_monto)} />
                ))}
              </Tarjeta>
            )}

            <Tarjeta titulo="Visitas de relevamiento">
              <Fila label="Visitas del año" valor={a.visitas.total} />
              <Fila label="Convertidas en presupuesto" valor={a.visitas.convertidas} />
              <Fila label="Cobradas" valor={a.visitas.cobradas} sub={`Monto cobrado: ${$(a.visitas.monto_cobrado)}`} />
              <Fila label="Bonificadas" valor={a.visitas.bonificadas} />
              <Fila label="Sin cargo" valor={a.visitas.sin_cargo} />
            </Tarjeta>

            <Tarjeta titulo="Compras">
              <Fila label="Órdenes de compra" valor={a.compras.oc_cant} sub={`Total: ${$(a.compras.oc_total)}`} />
              <Fila label="Facturas de proveedores" valor={a.compras.facturas_cant} sub={`Total: ${$(a.compras.facturas_total)}`} />
              <Fila label="Deuda actual a proveedores (hoy)" valor={$(a.compras.deuda_actual)} />
            </Tarjeta>

            <Tarjeta titulo="Post venta">
              <Fila label="Seguimientos" valor={a.postventa.seguimientos} />
              <Fila label="Respondidos" valor={a.postventa.respondidos} />
              <Fila label="Puntaje productos" valor={a.postventa.prom_productos ?? '—'} />
              <Fila label="Puntaje entrega" valor={a.postventa.prom_entrega ?? '—'} />
              <Fila label="Puntaje atención" valor={a.postventa.prom_atencion ?? '—'} />
            </Tarjeta>

            <Tarjeta titulo="Devoluciones y reintegros">
              <Fila label="Devoluciones emitidas" valor={a.devoluciones.cant} sub={`Valor: ${$(a.devoluciones.monto)}`} />
              <Fila label="Reintegros en dinero" valor={a.reintegros.cant} sub={`Monto: ${$(a.reintegros.monto)}`} />
              <Fila label="Ventas netas" valor={$(a.ventas_netas)} />
            </Tarjeta>
          </div>
          <p className="no-imprimir text-xs text-gray-500">Qué cuenta cada número: Ayuda → Manuales → Balance anual.</p>
        </div>
      )}
    </div>
  );
}
