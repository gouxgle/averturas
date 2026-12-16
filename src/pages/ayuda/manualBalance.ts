import { BarChart3, Target, Wallet, Users, RotateCcw } from 'lucide-react';
import type { SeccionManual } from './tipos';

/** Manual del Balance anual (Reportes). Ver `tipos.ts` para el formato de los bloques. */
export const MANUAL_BALANCE: SeccionManual[] = [
  {
    id: 'que-es',
    titulo: 'Qué es el Balance anual',
    corto: 'Qué es',
    icono: BarChart3,
    bloques: [
      { t: 'p', texto: 'En **Reportes → Balance anual** (o directo desde el menú, **Sistema → Balance anual**) se ve el año completo de un vistazo, mes por mes, comparado con el año anterior. El año se elige arriba; se puede **imprimir / guardar en PDF** o bajar en **CSV**.' },
      { t: 'aviso', tono: 'regla', texto: '**Vendido** significa un presupuesto aprobado que sigue en pie: aprobado, en producción, listo, instalado o entregado. Un presupuesto **rechazado** o **anulado** nunca cuenta como vendido.' },
      { t: 'aviso', tono: 'info', texto: 'Si el sistema empezó a usarse a mitad de año, arriba aparece "El sistema tiene datos desde…" y los meses anteriores salen en cero. La variación contra el año anterior solo se muestra si ese año tiene datos.' },
    ],
  },
  {
    id: 'ventas',
    titulo: 'Presupuestos y ventas',
    corto: 'Ventas',
    icono: Target,
    bloques: [
      {
        t: 'tabla',
        cols: ['Número', 'Qué cuenta', 'Con qué fecha'],
        filas: [
          ['Presupuestado / emitidos', 'Todos los presupuestos del año (sin venta rápida), con su monto', 'Fecha en que se creó el presupuesto'],
          ['Vendido', 'Presupuestos aprobados y vigentes (ver regla de arriba)', 'Fecha de creación del presupuesto'],
          ['Conversión', 'Vendidos ÷ emitidos, por cantidad y por monto', 'Fecha de creación'],
          ['Ticket promedio', 'Monto vendido ÷ cantidad de presupuestos vendidos', 'Fecha de creación'],
          ['Rechazados / Anulados', 'El cliente dijo que no / se anuló el presupuesto', 'Fecha de creación'],
          ['Pendientes', 'Presupuestos sin respuesta (presupuesto o enviado); "vencidos" son los que pasaron su fecha de validez', 'Fecha de creación'],
          ['En curso', 'Vendidos que todavía no se entregaron', 'Fecha de creación'],
          ['Entregados', 'Vendidos ya entregados o instalados', 'Fecha de creación'],
          ['Venta rápida', 'Ventas de mostrador, aparte de los presupuestos', 'Fecha de la venta'],
          ['Entregas', 'Remitos entregados; el monto es el del presupuesto, una sola vez aunque tenga varios remitos', 'Fecha real de entrega'],
          ['Ventas netas', 'Vendido + venta rápida − devoluciones', 'Cada una con su fecha'],
        ],
      },
    ],
  },
  {
    id: 'plata',
    titulo: 'Cobrado, pendiente, devoluciones y compras',
    corto: 'Plata',
    icono: Wallet,
    bloques: [
      {
        t: 'tabla',
        cols: ['Número', 'Qué cuenta', 'Con qué fecha'],
        filas: [
          ['Cobrado', 'Plata que entró por recibos emitidos, por medio de pago. **No incluye** lo pagado con saldo a favor (esa plata ya se había cobrado antes) ni recibos anulados', 'Fecha del recibo'],
          ['Pendiente de cobro hoy', 'Saldo que todavía deben las ventas de ese año (solo saldos de más de $1). Es una **foto de hoy**, no del año. Abajo se muestra el total de todos los años', 'Hoy'],
          ['Devoluciones', 'Valor de las devoluciones emitidas', 'Fecha de la devolución'],
          ['Reintegros', 'Dinero devuelto al cliente (no anulados)', 'Fecha del reintegro'],
          ['Órdenes de compra', 'OC no canceladas y su total', 'Fecha de creación'],
          ['Facturas de proveedores', 'Cantidad y total cargados en el año', 'Fecha de la factura'],
          ['Deuda a proveedores', 'Lo que se debe hoy (foto actual)', 'Hoy'],
        ],
      },
    ],
  },
  {
    id: 'recuperar',
    titulo: 'Ventas para recuperar',
    corto: 'Recuperar',
    icono: RotateCcw,
    bloques: [
      { t: 'p', texto: 'La tarjeta **Ventas para recuperar** (debajo del embudo) junta los presupuestos de los **últimos 12 meses** que no se vendieron y todavía se pueden recontactar, con el monto que está en juego. Es una **foto de hoy**: no cambia con el año que elegiste arriba.' },
      {
        t: 'tabla',
        cols: ['Grupo', 'Qué es'],
        filas: [
          ['Con interés', 'El cliente respondió desde el link (pidió más tiempo, consultó, pidió una llamada o una modificación)'],
          ['Sin respuesta', 'Se envió y el cliente no contestó'],
          ['Vencidos', 'Pasó la fecha de validez sin respuesta'],
          ['Rechazados', 'El cliente dijo que no; abajo se ve el motivo más frecuente'],
          ['Sin enviar', 'Quedaron armados pero nunca se mandaron al cliente'],
        ],
      },
      { t: 'p', texto: 'Cada fila lleva a la lista de **Presupuestos → Recuperar** ya filtrada por ese grupo. También se cuentan las **visitas sin presupuesto** y los **clientes con varios presupuestos y sin compra**. El botón **Ir a la lista para recontactar** abre la lista completa.' },
      { t: 'aviso', tono: 'info', texto: 'Para llegar rápido: en el menú lateral, **Sistema → Balance anual**, o la pestaña grande "Balance anual" dentro de Reportes. La tarjeta también sale en el PDF y en el CSV.' },
    ],
  },
  {
    id: 'clientes',
    titulo: 'Clientes, ranking y otros',
    corto: 'Clientes',
    icono: Users,
    bloques: [
      {
        t: 'tabla',
        cols: ['Número', 'Qué cuenta', 'Con qué fecha'],
        filas: [
          ['Clientes nuevos', 'Altas de clientes. Si un día entran más de 500 de golpe se considera una **importación** y se muestra aparte, sin sumarlo a los nuevos', 'Fecha de alta'],
          ['Clientes que compraron', 'Clientes distintos con al menos un presupuesto vendido o venta rápida', 'Fecha de creación de la operación'],
          ['Top clientes / familias / productos', 'Los 10 que más monto vendido sumaron (familia = tipo de abertura)', 'Fecha de creación'],
          ['Por vendedor', 'Presupuestos y vendidos por usuario; solo aparece si el sistema sabe quién hizo la mayoría', 'Fecha de creación'],
          ['Visitas de relevamiento', 'Visitas del año, cuántas se convirtieron en presupuesto, cuántas se cobraron o bonificaron y el monto cobrado', 'Fecha de creación de la visita'],
          ['Post venta', 'Seguimientos del año, cuántos respondieron y el puntaje promedio (1 a 5)', 'Fecha de creación del seguimiento'],
        ],
      },
      { t: 'aviso', tono: 'ojo', texto: 'Las fechas se toman en horario de Argentina. Un presupuesto creado en diciembre y entregado en enero cuenta como **vendido en diciembre** y como **entrega de enero**.' },
    ],
  },
];

