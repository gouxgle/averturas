import { armarCsv, celdaNumero, type CeldaCsv } from './csv';

export const COLUMNAS_PRESUPUESTOS_CSV = [
  'Número', 'Fecha de creación', 'Cliente', 'Teléfono', 'Estado', 'Total', 'Cobrado', 'Descuentos', 'Saldo',
  'Válido hasta', 'Respuesta del cliente', 'Último contacto', 'Visto',
];

export interface FilaPresupuestoCsv {
  numero: string;
  fechaCreacion: string;
  cliente: string;
  telefono: string | null;
  estado: string;
  total: number;
  cobrado: number;
  /** Bonificaciones y descuentos (vista operacion_cobranza). */
  descuentos: number;
  /** Saldo de la vista operacion_cobranza: única definición. */
  saldo: number;
  /** 'AAAA-MM-DD...' o null */
  validezIso: string | null;
  respuesta: string;
  /** Canal del último contacto con el cliente; no es el canal de envío de la proforma. */
  ultimoContacto: string;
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
      celdaNumero(p.total), celdaNumero(p.cobrado), celdaNumero(p.descuentos), celdaNumero(p.saldo),
      ddmmaaaa(p.validezIso), p.respuesta, p.ultimoContacto, p.visto,
    ]),
  ];
}

/** Excel AR: separador `;`, BOM, celdas escapadas. */
export function csvPresupuestos(lista: FilaPresupuestoCsv[]): string {
  return armarCsv(filasPresupuestosCsv(lista), { sep: ';', bom: true, escapar: true });
}
