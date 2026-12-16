import { armarCsv, numeroExcelAR, type CeldaCsv } from './csv';

export const COLUMNAS_PRESUPUESTOS_CSV = [
  'Número', 'Fecha de creación', 'Cliente', 'Teléfono', 'Estado', 'Total', 'Cobrado', 'Saldo',
  'Válido hasta', 'Respuesta del cliente', 'Enviado por', 'Visto',
];

export interface FilaPresupuestoCsv {
  numero: string;
  fechaCreacion: string;
  cliente: string;
  telefono: string | null;
  estado: string;
  total: number;
  cobrado: number;
  /** 'AAAA-MM-DD...' o null */
  validezIso: string | null;
  respuesta: string;
  canal: string;
  visto: string;
}

function ddmmaaaa(iso: string | null): string {
  if (!iso) return '';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return y && m && d ? `${d}/${m}/${y}` : '';
}

export function filasPresupuestosCsv(lista: FilaPresupuestoCsv[]): CeldaCsv[][] {
  return [
    COLUMNAS_PRESUPUESTOS_CSV,
    ...lista.map(p => [
      p.numero, p.fechaCreacion, p.cliente, p.telefono ?? '', p.estado,
      numeroExcelAR(p.total), numeroExcelAR(p.cobrado), numeroExcelAR(Math.max(0, p.total - p.cobrado)),
      ddmmaaaa(p.validezIso), p.respuesta, p.canal, p.visto,
    ]),
  ];
}

/** Excel AR: separador `;`, BOM, celdas escapadas. */
export function csvPresupuestos(lista: FilaPresupuestoCsv[]): string {
  return armarCsv(filasPresupuestosCsv(lista), { sep: ';', bom: true, escapar: true });
}
