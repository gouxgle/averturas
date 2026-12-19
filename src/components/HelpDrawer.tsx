import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { X, BookOpen, ChevronRight, ExternalLink } from 'lucide-react';
import { cn } from '@/lib/utils';

// ── Tipos de contenido ────────────────────────────────────────────────────────

type HelpStep = { text: string; note?: string };
type HelpSection = {
  id: string;
  title: string;
  emoji: string;
  intro?: string;
  steps?: HelpStep[];
  table?: { label: string; value: string; color?: string }[];
  warning?: string;
  tip?: string;
};
type HelpTopicData = { label: string; color: string; sections: HelpSection[] };
export type HelpTopic = 'presupuestos' | 'recibos' | 'remitos' | 'stock' | 'circuito' | 'compras' | 'facturacion' | 'agenda' | 'precios' | 'devoluciones' | 'postventa' | 'vencimientos' | 'cobros-online';

/** Temas que además tienen manual completo en Manuales del sistema (`/ayuda/:slug`). */
const MANUAL_DE_TEMA: Partial<Record<HelpTopic, string>> = {
  presupuestos: 'presupuestos',
  compras: 'compras',
  precios: 'precios',
  devoluciones: 'devoluciones',
  postventa: 'postventa',
  'cobros-online': 'cobros-online',
};

// ── Contenido de ayuda ────────────────────────────────────────────────────────

const HELP_CONTENT: Record<HelpTopic, HelpTopicData> = {

  circuito: {
    label: 'Circuito comercial',
    color: 'text-violet-600',
    sections: [
      {
        id: 'flujo',
        emoji: '🔄',
        title: 'Flujo completo',
        intro: 'El ciclo de trabajo completo en el sistema sigue este orden:',
        steps: [
          { text: 'Crear presupuesto → enviarlo al cliente' },
          { text: 'Cliente aprueba (online por link o manualmente)' },
          { text: 'Registrar recibo de pago (total o parcial)' },
          { text: 'Emitir remito de entrega cuando el producto esté listo' },
          { text: 'Cliente confirma recepción por link público' },
        ],
      },
      {
        id: 'estados',
        emoji: '📊',
        title: 'Estados de una operación',
        table: [
          { label: 'Presupuesto', value: 'Borrador, no enviado al cliente', color: 'bg-gray-100 text-gray-700' },
          { label: 'Enviado', value: 'Cliente tiene el presupuesto, esperando respuesta', color: 'bg-blue-100 text-blue-700' },
          { label: 'Aprobado', value: 'Cliente aceptó — se puede cobrar y fabricar', color: 'bg-emerald-100 text-emerald-700' },
          { label: 'En producción', value: 'Pedido al proveedor o en fabricación', color: 'bg-amber-100 text-amber-700' },
          { label: 'Listo', value: 'Producto listo para entregar', color: 'bg-teal-100 text-teal-700' },
          { label: 'Entregado', value: 'Remito entregado al cliente', color: 'bg-slate-100 text-slate-700' },
        ],
        tip: 'El estado de cobro (Sin cobrar / Seña / Cobrado) es independiente del estado de la operación.',
      },
    ],
  },

  presupuestos: {
    label: 'Presupuestos',
    color: 'text-violet-600',
    sections: [
      {
        id: 'crear',
        emoji: '📝',
        title: 'Crear un presupuesto',
        steps: [
          { text: 'Ir a Presupuestos → Nuevo presupuesto' },
          { text: 'Seleccionar cliente (buscador por nombre)' },
          { text: 'Agregar ítems desde la galería de productos o manualmente' },
          { text: 'Configurar forma de envío y pago' },
          { text: 'Guardar como borrador o generar proforma directamente' },
        ],
        tip: 'Los ítems "a medida" no tienen precio fijo — ingresás el precio manualmente al agregar.',
      },
      {
        id: 'exportar',
        emoji: '📊',
        title: 'Exportar la lista a Excel',
        steps: [
          { text: 'En Presupuestos, elegir la pestaña, buscar y ordenar como quieras' },
          { text: 'Tocar "Exportar" (junto al buscador)' },
          { text: 'Se baja un CSV con todas las filas de esa lista, que abre en Excel' },
        ],
      },
      {
        id: 'compartir',
        emoji: '📤',
        title: 'Compartir con el cliente',
        steps: [
          { text: 'Abrir el modal del presupuesto (click en la fila)' },
          { text: 'Hacer click en "Compartir"' },
          { text: 'Se genera un link único — el mensaje se copia automáticamente' },
          { text: 'Enviar por WhatsApp o copiar el link manualmente' },
          { text: 'El cliente abre el link y puede aprobar o rechazar' },
        ],
        warning: 'Si el presupuesto está vencido (fecha de validez pasada), no se puede generar link. Editarlo para actualizar la fecha.',
      },
      {
        id: 'anular',
        emoji: '🚫',
        title: 'Anular un presupuesto',
        intro: 'Para un presupuesto cargado por error (cliente equivocado, duplicado, armado por fuera de la visita).',
        steps: [
          { text: 'Abrir el presupuesto → "Anular presupuesto" (abajo)' },
          { text: 'Elegir el motivo y escribir el detalle (con "Otro motivo" es obligatorio)' },
          { text: 'Queda "Anulado" con quién, cuándo y por qué; la visita de relevamiento vuelve a quedar libre' },
        ],
        warning: 'Con recibos, pedidos al proveedor, remitos o facturas no se anula: primero anular esos documentos.',
      },
      {
        id: 'bonificacion',
        emoji: '🎁',
        title: 'Bonificar un presupuesto',
        intro: 'Opcional. Un descuento que se ve destacado en la proforma para que el cliente note el esfuerzo de la empresa.',
        steps: [
          { text: 'En el resumen del presupuesto, tildar "Aplicar bonificación"' },
          { text: 'Elegir % (5, 7, 10, 15 u otro) o monto fijo, y un motivo opcional' },
          { text: 'La proforma muestra el precio de lista tachado, la bonificación y el total final' },
          { text: 'Al hacer el recibo, la bonificación llega ya cargada y se imprime también ahí' },
        ],
        warning: 'Cambiar la bonificación de un presupuesto ya enviado genera una revisión nueva de la proforma. Se calcula solo sobre productos, no sobre instalación ni envío.',
      },
      {
        id: 'mercadopago',
        emoji: '💳',
        title: 'Cobro online con Mercado Pago',
        intro: 'Si está activado, el cliente que aprueba la proforma puede señar o pagar el total desde el mismo link.',
        steps: [
          { text: 'Activarlo en Configuración → Mercado Pago (solo admin) y elegir % de seña y cuotas' },
          { text: 'El cliente aprueba y toca "Señar" o "Pagar el total"; paga en Mercado Pago' },
          { text: 'Al acreditarse se crea el recibo solo, se le manda por WhatsApp y llega un aviso al local' },
          { text: 'En el detalle del presupuesto, "Pagos online" muestra cada pago, su comisión y el recibo' },
        ],
        warning: 'Un reembolso o contracargo genera una tarea y un aviso, pero NO anula el recibo solo: hay que revisarlo a mano.',
      },
      {
        id: 'cobro',
        emoji: '💰',
        title: 'Estado de cobro',
        intro: 'En la lista de presupuestos aprobados se muestra el estado de pago:',
        table: [
          { label: '○ Sin cobrar', value: 'No se registró ningún recibo' },
          { label: '◑ Señado $X', value: 'Pago parcial registrado, hay saldo pendiente' },
          { label: '● Pago total', value: 'El total fue cobrado completamente' },
        ],
        tip: 'Desde el modal del presupuesto aprobado, el botón "Registrar cobro" abre el formulario de recibo pre-cargado.',
      },
    ],
  },

  recibos: {
    label: 'Recibos',
    color: 'text-emerald-600',
    sections: [
      {
        id: 'tipos',
        emoji: '🧾',
        title: 'Tipos de pago',
        table: [
          { label: 'Pago total', value: 'Cubre el saldo completo pendiente. El sistema calcula el monto automáticamente.' },
          { label: 'Pago parcial', value: 'Se ingresa un monto menor. El saldo restante queda como pendiente.' },
        ],
        tip: 'Un recibo siempre está asociado a un presupuesto aprobado. No se pueden crear recibos sobre presupuestos en borrador o enviados.',
      },
      {
        id: 'bonificacion',
        emoji: '🎁',
        title: 'Bonificación en el recibo',
        intro: 'Si el presupuesto tiene una bonificación, el recibo la trae ya cargada en la sección "Bonificación del presupuesto". Se aplica sobre los productos, NO sobre instalación ni envío.',
        steps: [
          { text: 'Revisar la bonificación acordada: se puede cambiar (%, monto fijo) o quitar' },
          { text: 'El primer recibo la toma completa, aunque sea una seña; los siguientes no la repiten' },
          { text: 'Si la forma de pago tiene su propio descuento (ej.: contado), aparece aparte y se calcula sobre lo ya bonificado' },
          { text: 'El recibo impreso muestra la bonificación acordada en el presupuesto y el total que paga' },
        ],
        tip: 'Si se cambia la bonificación al cobrar, el presupuesto queda con la nueva y se anota en Actividad.',
      },
      {
        id: 'verificar',
        emoji: '🏦',
        title: 'Pagos a verificar (transferencias)',
        intro: 'Cuando un cliente informa una transferencia (desde el link de la proforma, o la registra un operador desde WhatsApp) queda en la pestaña "Pagos a verificar". No cuenta como cobrado hasta que un administrador lo confirma.',
        steps: [
          { text: 'Abrí "Ver comprobante" y compará con el homebanking: monto, fecha y N° de operación' },
          { text: '"Confirmar pago" (solo administradores): ajustá el monto si llegó distinto y confirmá. Se crea el recibo y se avisa al cliente por WhatsApp' },
          { text: '"Rechazar": elegí el motivo; el cliente recibe el aviso con un link para reintentar' },
          { text: 'Si el comprobante dice "repetido", ya se usó en otro pago: no lo confirmes sin revisar' },
        ],
        warning: 'Si el monto supera el saldo del presupuesto, el sistema pide confirmar el excedente y deja una tarea para devolver la diferencia.',
        tip: 'Si el comprobante te llegó por WhatsApp: en el presupuesto aprobado, "Registrar pago informado".',
      },
      {
        id: 'saldo',
        emoji: '⏳',
        title: 'Cobrar saldo pendiente',
        steps: [
          { text: 'En la lista de Recibos, los pagos parciales muestran "Saldo: $X" en la columna Estado' },
          { text: 'El botón "Cobrar saldo" abre el formulario pre-cargado con el monto y concepto correctos' },
          { text: 'También se puede acceder desde el modal del presupuesto → botón "Registrar cobro"' },
        ],
        tip: 'Los compromisos de pago (fecha de vencimiento) se crean al guardar un recibo parcial si se activa esa opción.',
      },
      {
        id: 'saldo-favor',
        emoji: '💜',
        title: 'Pagar con saldo a favor',
        intro: 'Si el cliente devolvió mercadería ya pagada, le queda saldo a favor (se ve en su ficha y en el estado de cuenta).',
        steps: [
          { text: 'Al elegir el cliente aparece el aviso con lo que tiene a favor' },
          { text: 'Elegir «Saldo a favor» como forma de pago (botón "Usar"); si no alcanza, "Dividir en varios medios" y completar con otro' },
          { text: 'Al anular ese recibo, el saldo vuelve al cliente' },
        ],
        warning: 'El saldo a favor no es dinero que entra a caja: los informes lo muestran aparte. Un recibo pagado con saldo a favor no se edita, se anula y se hace otro.',
        tip: 'Para devolverle el saldo en dinero (efectivo o transferencia): Estado de cuenta del cliente → "Devolver en dinero". Se le avisa al administrador.',
      },
    ],
  },

  remitos: {
    label: 'Remitos',
    color: 'text-sky-600',
    sections: [
      {
        id: 'flujo',
        emoji: '📦',
        title: 'Flujo del remito',
        steps: [
          { text: 'Crear remito desde una operación aprobada' },
          { text: 'Estado "Borrador" — se puede editar libremente' },
          { text: 'Emitir → descuenta el stock automáticamente (movimiento egreso_remito)' },
          { text: '"Entregar y firmar" cuando el cliente lo recibe (desde el celular, en el lugar)' },
          { text: 'Opcional: compartir link público para que el cliente confirme recepción' },
        ],
        warning: 'Si se cancela un remito ya emitido, el sistema revierte el egreso de stock automáticamente.',
      },
      {
        id: 'firma',
        emoji: '✍️',
        title: 'Entrega en el lugar con firma',
        steps: [
          { text: 'Remito existente: botón verde "Entregar" en la lista o "Entregar y firmar" en el detalle' },
          { text: 'Remito nuevo en el lugar: cargarlo y tocar "Crear y entregar ahora"' },
          { text: 'Completar quién recibe (aclaración y DNI) y que el cliente firme con el dedo' },
          { text: '"Confirmar entrega": si estaba en borrador se emite (descuenta stock) y queda entregado' },
          { text: 'Si el sistema no tiene stock registrado avisa al armar el remito ("Cargar ingreso" lo corrige ahí mismo). Si igual falta al entregar, "Entregar igual" registra la entrega y deja en la Agenda un recordatorio de prioridad alta para revisar el stock' },
        ],
        tip: 'La firma, la aclaración, el DNI y la hora salen impresos en el remito.',
        warning: 'Se puede entregar sin firma, pero hay que indicar el motivo y el remito queda marcado "Sin firma". La firma se puede agregar después desde el detalle.',
      },
      {
        id: 'confirmacion',
        emoji: '✅',
        title: 'Confirmación del cliente',
        intro: 'El link público del remito permite al cliente registrar la recepción:',
        table: [
          { label: 'Conforme', value: 'Recibió todo correctamente' },
          { label: 'Con observaciones', value: 'Recibió pero hay algo a revisar' },
          { label: 'No conforme', value: 'Hay un problema con la entrega' },
        ],
        tip: 'La confirmación del cliente queda registrada con fecha y hora en el remito.',
      },
    ],
  },

  stock: {
    label: 'Stock',
    color: 'text-amber-600',
    sections: [
      {
        id: 'formula',
        emoji: '📐',
        title: 'Cómo se calcula el stock',
        intro: 'El stock se calcula en tiempo real y tiene tres números:',
        steps: [
          { text: 'Físico: lo que hay en el depósito (stock inicial + entradas − salidas). Es el que se ve como "Stock".' },
          { text: 'Señado: lo reservado por ventas que ya tienen un pago. No baja el físico.' },
          { text: 'Disponible = físico − señado: lo que se puede vender a otro cliente (venta rápida, presupuestos).' },
          { text: 'El stock mínimo genera alertas cuando el físico ≤ mínimo' },
        ],
        tip: 'Si el stock muestra un número incorrecto, revisar los movimientos del producto en la pantalla de Stock.',
      },
      {
        id: 'movimientos',
        emoji: '↕️',
        title: 'Tipos de movimiento',
        table: [
          { label: 'ingreso', value: 'Entrada de mercadería (lote de compra)' },
          { label: 'egreso_remito', value: 'Salida por entrega en remito (automático al emitir)' },
          { label: 'egreso_retiro', value: 'Salida por retiro directo en local' },
          { label: 'devolucion', value: 'Reingreso por cancelación de remito (también salidas manuales por falla)' },
          { label: 'devolucion_cliente', value: 'Mercadería que vuelve de un cliente por una devolución (Devoluciones)' },
          { label: 'reserva', value: 'Reserva por el primer pago de una venta (no baja el físico; se ajusta al entregar y se libera al anular)' },
          { label: 'ajuste', value: 'Corrección manual de inventario' },
        ],
      },
    ],
  },

  devoluciones: {
    label: 'Devoluciones',
    color: 'text-amber-600',
    sections: [
      {
        id: 'registrar',
        emoji: '↩️',
        title: 'Registrar una devolución',
        steps: [
          { text: 'Desde el remito (o el presupuesto entregado) → "Registrar devolución", o Devoluciones → "Nueva devolución"' },
          { text: 'Elegir qué ítems y cuántas unidades vuelven: "Vuelve a stock" o "No reingresa" (pérdida, con motivo)' },
          { text: '¿Se lleva otro producto? Solo devolución, o cambio por uno con stock' },
          { text: 'Ver el resultado, cargar el motivo y confirmar' },
        ],
        tip: 'Una devolución no modifica el remito ni el recibo originales: queda como un comprobante DEV- aparte.',
      },
      {
        id: 'ciclo',
        emoji: '🔄',
        title: 'Ciclo de vida',
        table: [
          { label: 'Devolución (DEV-)', value: 'Emitida → (si hubo error) Anulada por un administrador' },
          { label: 'Stock', value: 'Vuelve a Existencias o queda como pérdida si "No reingresa"' },
          { label: 'Deuda', value: 'Primero baja lo que el cliente debía de esa compra' },
          { label: 'Plata que sobra', value: 'Saldo a favor, dinero devuelto (REI-) o paga un cambio' },
          { label: 'Saldo a favor', value: 'Se gasta como forma de pago, o se devuelve en dinero' },
        ],
        tip: 'Todo se registra junto o no se registra nada. Los reintegros de dinero le avisan siempre al administrador.',
      },
      {
        id: 'plata',
        emoji: '💰',
        title: 'Qué pasa con la plata',
        table: [
          { label: 'Primero', value: 'Baja lo que el cliente todavía debía de esa compra' },
          { label: 'Lo que sobra', value: 'Es plata que ya había pagado: queda a favor o se devuelve en dinero' },
          { label: 'Bonificación', value: 'No se devuelve lo que el cliente no pagó' },
          { label: 'Instalación y envío', value: 'No se devuelven' },
        ],
        warning: 'Lo que se devuelve en dinero o queda a favor nunca supera lo que el cliente pagó. Un ítem a medida solo lo devuelve un administrador.',
      },
      {
        id: 'cambio',
        emoji: '🔁',
        title: 'Cambio de producto',
        table: [
          { label: 'Cuesta más', value: 'Paga la diferencia (medio a elección) o queda para cobrar después' },
          { label: 'Cuesta menos', value: 'Lo que sobra queda a favor o se devuelve en dinero' },
        ],
        tip: 'El producto nuevo se entrega en el momento y debe tener stock. Un cambio no se anula: se devuelve el producto nuevo.',
      },
      {
        id: 'anular',
        emoji: '🚫',
        title: 'Anular (solo administrador)',
        steps: [
          { text: 'Devoluciones → abrir la devolución → "Anular devolución" con el motivo' },
          { text: 'Se revierte el stock y el saldo a favor; la deuda de la venta vuelve a ser la de antes' },
        ],
        warning: 'Si el saldo a favor ya se usó, salió dinero, fue un cambio o la mercadería ya se vendió, el sistema dice qué hay que deshacer primero.',
      },
    ],
  },
  postventa: {
    label: 'Post venta',
    color: 'text-rose-600',
    sections: [
      {
        id: 'como-funciona',
        emoji: '💬',
        title: 'Cómo funciona',
        steps: [
          { text: 'Al entregar un pedido (remito entregado) se crea solo un seguimiento para unos días después' },
          { text: 'Post venta → "Para contactar": revisá el mensaje (plantilla editable) y tocá "Enviar WhatsApp"' },
          { text: 'El mensaje lleva un link a una encuesta de 3 preguntas; la respuesta queda guardada sola' },
          { text: 'Si el cliente contestó por chat o teléfono, usá "Cargar respuesta"' },
        ],
        tip: 'Aparece también en la Agenda del día. No sale nada automático: siempre lo mandás vos.',
      },
      {
        id: 'respuestas',
        emoji: '⭐',
        title: 'Las respuestas',
        table: [
          { label: 'Producto, entrega, atención', value: 'Tres notas de 1 a 5 y un comentario opcional' },
          { label: 'Nota baja (2 o menos)', value: 'Avisa como "cliente insatisfecho" (campanita y cartel) para llamarlo' },
          { label: 'Sin respuesta', value: 'Queda en "Sin respuesta": podés reenviar el mensaje' },
        ],
        warning: 'Cliente sin teléfono cargado: no se crea el seguimiento. Cargá el teléfono en su ficha.',
      },
      {
        id: 'visita-domicilio',
        emoji: '🛠️',
        title: 'Visita en el domicilio (celular)',
        steps: [
          { text: 'Post venta → Garantías y servicios → abrí la ficha: arriba están Llamar, WhatsApp y Mapa' },
          { text: '"Iniciar visita": tildá las tareas hechas, sumá repuestos y fotos, y tocá Siguiente' },
          { text: 'Contá cómo quedó (resuelto, otra visita o falta repuesto) y si es con o sin cargo' },
          { text: 'El cliente marca conforme, aclara nombre y firma con el dedo; "Confirmar visita" y listo' },
        ],
        tip: 'Después de confirmar podés mandarle el comprobante por WhatsApp. Si no puede firmar, tocá "El cliente no puede firmar".',
      },
      {
        id: 'servicios',
        emoji: '🔧',
        title: 'Garantías y servicios',
        steps: [
          { text: 'Abrir: "Nuevo servicio", ⋮ de la ficha del cliente, "Generar servicio" en un remito, presupuesto o seguimiento' },
          { text: 'Elegí el producto entregado, el tipo (garantía, reparación con cargo, mantenimiento), el problema y fotos o videos' },
          { text: 'Asigná responsable y fecha: la visita va a la Agenda (reprogramable desde ahí)' },
          { text: '"Registrar visita" → "Firmar ahora": conforme o con observaciones, firma en el celular; después Ver PDF / Enviar por WhatsApp' },
          { text: 'Con cargo: "Cobrar" (recibo directo) o "Armar presupuesto". Falla de fábrica: "Reclamar al proveedor"' },
        ],
        tip: 'Firmada, la visita no se modifica. Al finalizar se agenda volver a consultar al cliente.',
      },
      {
        id: 'ajustes',
        emoji: '⚙️',
        title: 'Ajustes',
        steps: [
          { text: 'Los días entre la entrega y el contacto se cambian arriba en Post venta (administrador)' },
          { text: 'El texto del mensaje: Configuración → Mensajes → "Post venta: consulta de satisfacción"' },
          { text: 'Reprogramar mueve la fecha; Descartar saca el seguimiento (con motivo)' },
        ],
      },
    ],
  },
  vencimientos: {
    label: 'Vencimientos de la plataforma',
    color: 'text-red-700',
    sections: [
      {
        id: 'cargar',
        emoji: '📅',
        title: 'Cargar el vencimiento',
        intro: 'Solo lo ve y lo gestiona el administrador. Sirve para no olvidarte de renovar el servidor, el dominio o el sistema.',
        steps: [
          { text: 'En el Inicio, tarjeta "Vencimientos de la plataforma" → "Agregar"' },
          { text: 'Indicá qué se renueva, el proveedor, la fecha del próximo vencimiento y cada cuántos meses se renueva' },
          { text: 'Podés cargar uno por cada servicio (hosting, dominio, sistema…); el lápiz los edita o los da de baja' },
        ],
      },
      {
        id: 'renovar',
        emoji: '🔄',
        title: 'Renovar',
        steps: [
          { text: 'Al pagar, tocá "Registrar renovación"' },
          { text: 'Confirmá la fecha de pago y el monto; el nuevo vencimiento se calcula solo (el anterior + los meses del período) y lo podés corregir' },
          { text: 'Los avisos pendientes se dan por leídos y vuelve a empezar el conteo' },
        ],
        tip: '"Historial" muestra cada aviso que se generó y cada renovación registrada, con quién la hizo y cuánto se pagó.',
      },
      {
        id: 'avisos',
        emoji: '🔔',
        title: 'Qué avisos llegan',
        table: [
          { label: '10 días antes', value: 'Aviso ámbar en la campanita y cartel emergente; la tarjeta pasa arriba de todo en el Inicio', color: 'text-amber-700' },
          { label: '3 días antes', value: 'Aviso rojo: hay que tomar acción ya', color: 'text-red-700' },
          { label: 'Vencido', value: 'Aviso rojo "VENCIDO — renovar ya" hasta que se registre la renovación', color: 'text-red-700' },
        ],
        warning: 'Los avisos le llegan solo al administrador. Cada nivel se avisa una vez por vencimiento; queda guardado en el historial.',
      },
    ],
  },
  'cobros-online': {
    label: 'Cobros online',
    color: 'text-sky-700',
    sections: [
      {
        id: 'resumen',
        emoji: '🏦',
        title: 'Cobros online',
        intro: 'El cliente con la proforma aprobada paga solo desde el link ("Pagá tu pedido"): seña o total, por transferencia con comprobante o por Mercado Pago.',
        steps: [
          { text: 'Configuración → Cobros online (solo admin): panel "Transferencia bancaria" (banco, titular, CUIT, CBU, alias, descuento general, "Aceptar pagos por transferencia") y panel "Mercado Pago" (% de seña, que vale para ambos medios)' },
          { text: 'Transferencia: el cliente ve el monto exacto y los datos, transfiere y sube el comprobante (foto o PDF, hasta 10 MB)' },
          { text: 'Llega el aviso "Transferencia informada": entrá a Recibos → Pagos a verificar' },
          { text: 'Mirá el comprobante, comprobá la plata en el homebanking y tocá "Confirmar pago" (se crea el recibo y se avisa por WhatsApp) o "Rechazar" con el motivo' },
          { text: 'Si el comprobante te llegó por WhatsApp: en el presupuesto, "Registrar pago informado". Para cobrar el saldo: "Enviar link de pago"' },
          { text: 'Mercado Pago (cuando se active) se acredita y genera el recibo solo' },
        ],
        warning: 'Una transferencia informada NO cuenta como cobrada hasta que un administrador la confirma. Verificá siempre en el banco. El descuento por transferencia solo aplica al pagar el total, sobre los productos.',
        tip: 'Solo los administradores confirman o rechazan. Vendedores: registrar pago informado y enviar link de pago.',
      },
    ],
  },
  precios: {
    label: 'Revisión integral de precios',
    color: 'text-sky-700',
    sections: [
      {
        id: 'analisis',
        emoji: '🔎',
        title: 'Cómo analiza cada producto',
        intro: 'Compara el costo cargado con la lista vigente del proveedor y con la última compra, el recargo actual con el objetivo, y el dólar blue del día en que se actualizó el precio con el de hoy. La inflación se muestra como referencia.',
        table: [
          { label: 'Renovar validez', value: 'Nada se movió más que el umbral (3 % por defecto): se renueva la fecha sin tocar el precio', color: 'text-sky-700' },
          { label: 'Actualizar', value: 'Subió la lista, la última compra o el dólar, o el recargo quedó bajo el objetivo', color: 'text-orange-700' },
          { label: 'Al día', value: 'Renovado hace pocos días', color: 'text-emerald-700' },
          { label: 'Sin datos', value: 'Falta el costo del producto', color: 'text-gray-700' },
        ],
        tip: 'El precio sugerido mantiene el recargo sobre el costo de reposición (o lo lleva al objetivo si estaba por debajo), o sigue al dólar: el mayor de los dos, no los suma. Nunca propone bajar un precio solo.',
      },
      {
        id: 'planilla',
        emoji: '📊',
        title: 'Planilla Excel por proveedor',
        steps: [
          { text: 'Productos → "Exportar planilla de precios" → elegir proveedor → Descargar Excel' },
          { text: 'Completar solo la columna amarilla "Nuevo precio de lista (costo)"; las vacías no se modifican' },
          { text: 'Revisión de precios → Lista del proveedor → subir el mismo archivo' },
          { text: 'Revisar la vista previa (precio de venta recalculado) y "Aplicar"' },
        ],
        warning: 'No cambies la primera columna (ID): es la que identifica cada producto.',
      },
      {
        id: 'listas-subidas',
        emoji: '📋',
        title: 'Listas subidas y revertir',
        steps: [
          { text: 'Revisión de precios → pestaña "Listas subidas": cada lista aplicada con antes → después de cada producto' },
          { text: 'Los cambios raros salen en amarillo con el motivo ("Solo cambios raros" los filtra)' },
          { text: 'En el detalle del producto, "Precios y listas" muestra su lista vigente, las últimas subidas y el historial' },
          { text: 'Un administrador puede "Revertir esta lista": solo toca lo que sigue como lo dejó la lista' },
        ],
        tip: 'Al cargar una lista, "Cambiar columnas" permite elegir a mano cuál es el código y el precio si el sistema detectó mal.',
      },
      {
        id: 'renovar-rapido',
        emoji: '🔄',
        title: 'Renovar validez desde Productos',
        steps: [
          { text: 'En la tarjeta del producto, si el precio está en amarillo o rojo, tocá "Renovar"' },
          { text: 'O abrí el detalle: "Validez del precio" → "Renovar validez"' },
          { text: 'Y al editar el costo o el precio de un producto, la validez se renueva sola' },
        ],
        tip: 'Renovar no cambia el precio: solo la fecha, y el producto vuelve a verde. En Productos también podés filtrar por proveedor con el selector de arriba.',
      },
      {
        id: 'actualizar',
        emoji: '📈',
        title: 'Actualizar precios',
        steps: [
          { text: 'Agrupá por familia, línea, proveedor o por m² para ver dónde subió más el costo.' },
          { text: 'Ordená por prioridad: primero lo que más se vende con el precio más viejo.' },
          { text: 'Marcá y tocá "Actualizar precios": elegí el criterio (sugerido, %, dólar, costo + recargo o % por grupo) y el redondeo.' },
          { text: 'En la vista previa podés corregir cada precio. Los de "precio manual" quedan afuera salvo que los marques.' },
        ],
        warning: 'Las proformas ya enviadas no cambian: guardan su propio precio.',
      },
      {
        id: 'formula',
        emoji: '🧮',
        title: 'Por fórmula (productos estándar)',
        intro: 'Precio = (costo ÷ 0,60 + 15 %) + 12 % del costo, redondeado hacia arriba terminado en 900. Ej.: costo $ 100.000 → $ 203.900.',
        steps: [
          { text: 'Mirá los grupos: debajo, en la fórmula, encima, posible error de carga y sin fórmula.' },
          { text: 'Se marcan solos los de abajo con un aumento entre el mínimo y el tope; marcá o desmarcá lo que quieras.' },
          { text: '"Detalle" muestra la cuenta paso a paso. Tocá "Vista previa y aplicar" para confirmar.' },
        ],
        tip: 'Los números de la fórmula se cambian arriba y se ve el efecto en vivo; para aplicar hay que guardarla (administrador). Se pueden crear excepciones por familia o proveedor.',
        warning: 'Un precio encima de la fórmula nunca baja solo: si lo marcás, se pide confirmación.',
      },
      {
        id: 'proveedor',
        emoji: '📄',
        title: 'Lista de un proveedor',
        steps: [
          { text: 'Elegí el proveedor y cargá su lista en Excel (.xlsx) o CSV, con código y precio; o un porcentaje.' },
          { text: 'Se analizan solo los productos de ese proveedor: qué sube, qué baja y qué no cambió.' },
          { text: 'Los códigos que no están enlazados se pueden enlazar a un producto y volver a analizar.' },
          { text: 'Al aplicar se guarda la lista, se actualizan costos y precios, y se renueva la validez de lo que no cambió.' },
        ],
      },
    ],
  },

  agenda: {
    label: 'Agenda del día',
    color: 'text-orange-700',
    sections: [
      {
        id: 'aviso',
        emoji: '📅',
        title: 'El aviso de cada día',
        intro: 'Al entrar al sistema aparece "Tu agenda de hoy" con todo lo pendiente del día y lo que quedó atrasado: llamados, recotizaciones, visitas, entregas, oportunidades y tareas internas.',
        steps: [
          { text: 'Hecho: la tarea queda resuelta para todos.' },
          { text: 'Leído: te la vuelvo a mostrar en 1 hora.' },
          { text: 'Recordar: elegís en 30 min, 1, 2 o 4 horas, o a una hora exacta (por ejemplo 12:30).' },
          { text: 'Reprogramar: la pasás a otro día. Si es una oportunidad, una entrega o una visita, también cambia su fecha.' },
          { text: 'Ir: abre el cliente, la proforma, el remito o la visita.' },
        ],
        tip: '"Seguir trabajando" cierra el aviso: lo que no tocaste vuelve en 1 hora. La pastilla de abajo a la izquierda lo abre cuando quieras.',
      },
      {
        id: 'acumulacion',
        emoji: '🧘',
        title: 'Sin avisos encimados',
        steps: [
          { text: 'Si el sistema se abre horas después, aparece un solo aviso con todo junto, no uno por cada hora.' },
          { text: 'Si mientras está abierto vence otro recordatorio, se suma a la lista con la marca "Nuevo".' },
          { text: 'Si estás escribiendo, el recordatorio espera a que termines.' },
          { text: 'Cada uno maneja sus recordatorios: si vos posponés una tarea, a tus compañeros les sigue avisando.' },
        ],
      },
      {
        id: 'recotizar',
        emoji: '📝',
        title: 'Recotizar una proforma',
        intro: 'Es revisar una proforma y adecuarla a lo que pidió el cliente.',
        steps: [
          { text: 'Se agenda sola cuando el cliente responde "quiero modificar" desde el link de la proforma.' },
          { text: 'A mano: en el detalle de la proforma, "Agendar recotización".' },
          { text: '"Ir" abre la proforma para editar. Al guardar, el sistema pregunta si quedó lista.' },
        ],
      },
      {
        id: 'internas',
        emoji: '🏢',
        title: 'Cargar una tarea',
        intro: 'Para la empresa (comprar insumos, llamar a un proveedor, pagar un servicio) o para un cliente (llamarlo, visitarlo, mandarle un WhatsApp).',
        steps: [
          { text: 'Agenda → "Nueva tarea" (o el + junto a la pastilla) y elegí "La empresa" o "Un cliente".' },
          { text: 'El cliente y el proveedor se buscan en la agenda de contactos (nombre, DNI o teléfono): no se escriben a mano. Si el cliente no existe, cargalo antes en Clientes.' },
          { text: 'Si se repite (cada semana, cada mes o cada tantos días), al marcarla hecha se agenda sola la próxima.' },
          { text: 'Las tareas cargadas a mano se pueden editar o borrar con "Editar"; las que nacen solas (entregas, visitas, post venta…) se cambian desde su origen.' },
        ],
      },
    ],
  },

  facturacion: {
    label: 'Facturación',
    color: 'text-fuchsia-700',
    sections: [
      {
        id: 'como',
        emoji: '🧾',
        title: 'Cómo se factura',
        intro: 'Cada factura se autoriza en el momento con ARCA (CAE). Se puede facturar de tres maneras:',
        steps: [
          { text: 'Por cada cobro: pestaña "Por facturar" → Cobros sin facturar → Facturar. Sirve también para las señas.' },
          { text: 'Por la venta completa: "Presupuestos aprobados sin facturar" → Facturar (por ejemplo, al entregar).' },
          { text: 'A mano: "Nueva factura" → elegir cliente → cargar ítems → revisar → emitir.' },
        ],
        tip: 'El sistema descuenta lo ya facturado de cada recibo y presupuesto: si te pasás, avisa y hay que confirmarlo.',
      },
      {
        id: 'letra',
        emoji: '🔤',
        title: '¿A o B?',
        table: [
          { label: 'Factura A', value: 'Responsable inscripto o monotributista (necesita CUIT)' },
          { label: 'Factura B', value: 'Consumidor final, exento y el resto' },
        ],
        tip: 'La letra sale sola de la condición de IVA del cliente. Con el CUIT cargado, "Traer de ARCA" la completa.',
        warning: 'Desde $ 10.000.000 el consumidor final tiene que estar identificado con DNI o CUIT.',
      },
      {
        id: 'precios',
        emoji: '💲',
        title: 'Precios e IVA',
        steps: [
          { text: 'Los precios se cargan finales, con IVA incluido. El sistema separa neto e IVA.' },
          { text: 'Si hay instalación u otro servicio, hay que indicar el período del servicio y el vencimiento del pago.' },
        ],
      },
      {
        id: 'estados',
        emoji: '🚦',
        title: 'Estados',
        table: [
          { label: 'Borrador', value: 'Guardado, todavía no se mandó a ARCA', color: 'text-gray-700' },
          { label: 'Autorizado', value: 'Tiene CAE: es la factura válida', color: 'text-emerald-700' },
          { label: 'Rechazado', value: 'ARCA dijo que no; se corrige y se vuelve a emitir', color: 'text-red-700' },
          { label: 'Sin confirmar', value: 'ARCA no respondió a tiempo; el sistema lo verifica solo', color: 'text-amber-700' },
        ],
        warning: 'Un comprobante "Sin confirmar" NO se vuelve a emitir: se podría duplicar la factura.',
      },
      {
        id: 'anular',
        emoji: '↩️',
        title: 'Corregir o anular',
        steps: [
          { text: 'Una factura autorizada no se borra ni se modifica.' },
          { text: 'Se corrige con una nota de crédito: abrir la factura → "Nota de crédito" (total o parcial).' },
          { text: 'Para cobrar un recargo o una diferencia a favor del local: "Nota de débito" sobre la factura.' },
        ],
      },
      {
        id: 'enviar',
        emoji: '📤',
        title: 'PDF y envío',
        steps: [
          { text: 'Desde la factura: "Ver PDF", "Imprimir" (original y duplicado) o "Enviar al cliente" por WhatsApp o mail.' },
          { text: 'Si un envío falla, el sistema lo reintenta solo. El historial queda en la factura.' },
        ],
      },
      {
        id: 'contingencia',
        emoji: '🛟',
        title: 'Si ARCA no responde',
        steps: [
          { text: 'Si al emitir ARCA no contesta, aparece "Emitir en contingencia": la factura sale con el CAEA de la quincena y es válida.' },
          { text: 'Hay que escribir la causa (por ejemplo "ARCA caído" o "sin internet"). Queda registrada con fecha, hora y usuario.' },
          { text: 'Cuando ARCA vuelve, el sistema la informa solo (pestaña Contingencia).' },
        ],
        warning: 'El CAEA es SOLO para contingencias (RG 5852). Con ARCA funcionando, el sistema no deja usarlo.',
      },
      {
        id: 'libro',
        emoji: '📒',
        title: 'Libro IVA para el contador',
        steps: [
          { text: 'Pestaña "Libro IVA": elegir el mes → "Descargar para el contador (CSV)".' },
          { text: '"Controlar con ARCA" verifica que cada factura del mes esté en ARCA con los mismos datos.' },
        ],
      },
    ],
  },

  compras: {
    label: 'Compras',
    color: 'text-lime-700',
    sections: [
      {
        id: 'circuito',
        emoji: '🛒',
        title: 'El circuito de una compra',
        intro: 'Cada compra deja su historia completa: qué se necesitó, a quién se cotizó, qué se eligió y qué se pidió.',
        steps: [
          { text: 'Solicitud (SC-): qué hace falta y para quién. Se arma sola desde una venta, un relevamiento o el catálogo.' },
          { text: 'Cotización (PC-): opcional. Se invita a uno o varios proveedores, se cargan sus respuestas y se comparan.' },
          { text: 'Orden de compra (OC-): lo que se le pide al proveedor, con precios neto + IVA y flete. Se envía en PDF por WhatsApp o email.' },
          { text: 'Seguimiento: confirmación del proveedor, en qué anda, y aviso automático cuando se pasa de la fecha prometida.' },
          { text: 'Recepción: ítem por ítem. Entra a stock solo lo que llegó conforme; lo que llegó con problema abre un reclamo (REC-).' },
          { text: 'Factura, pagos y cierre: la compra queda saldada y archivada, y el saldo del proveedor se actualiza solo.' },
        ],
        tip: 'Una compra normal es: solicitud → orden → recibir. La cotización, el seguimiento y los reclamos aparecen solo cuando los necesitás.',
      },
      {
        id: 'solicitud',
        emoji: '📝',
        title: 'Crear una solicitud',
        steps: [
          { text: 'Compras → Nueva solicitud → elegir el origen (venta, relevamiento, reposición de stock, producción propia…)' },
          { text: 'Los ítems se autocompletan con su ficha técnica (medidas, color, vidrio, apertura, herrajes)' },
          { text: 'Revisar cantidades y fichas, adjuntar fotos o planos' },
          { text: 'Abertura a medida: el configurador pide tipo y tipología y muestra solo lo que corresponde, con el esquema al lado' },
          { text: '¿El cliente cambió algo después de cotizar? "Nueva versión" en el ítem: la anterior queda con lo que se cotizó' },
          { text: '"¿Cómo seguimos?": pedir cotización, comprar directo o solo guardar' },
        ],
        tip: 'Desde un presupuesto aprobado o el kanban, "Pedido al proveedor" ya trae la solicitud armada con lo que falta comprar.',
      },
      {
        id: 'cotizacion',
        emoji: '⚖️',
        title: 'Cotizar y comparar',
        steps: [
          { text: 'Enviar el pedido de cotización a cada proveedor (PDF por WhatsApp/email, o marcar "ya enviada")' },
          { text: 'Cargar la respuesta: un solo total, o precio por ítem. Neto, descuento, IVA, flete, plazo, forma de pago, validez.' },
          { text: 'La comparativa marca en verde el mejor valor de cada columna y el menor costo final' },
          { text: '"Elegir" genera la orden de compra con los precios cotizados; "Cerrar sin comprar" libera los ítems' },
        ],
        warning: 'Se compara por TOTAL FINAL (neto − descuento + IVA + flete). Un neto más barato con IVA 21% puede salir más caro que otro con 10,5%.',
      },
      {
        id: 'orden',
        emoji: '📦',
        title: 'Orden de compra',
        table: [
          { label: 'Borrador', value: 'Se puede editar precios, flete y condiciones', color: 'bg-amber-100 text-amber-800' },
          { label: 'Enviada', value: 'El proveedor la recibió (WhatsApp / email / marcada a mano)', color: 'bg-sky-100 text-sky-800' },
          { label: 'Recibida', value: 'Mercadería ingresada al stock; se puede armar el remito', color: 'bg-emerald-100 text-emerald-800' },
          { label: 'Cancelada', value: 'Los ítems de la solicitud vuelven a quedar pendientes', color: 'bg-gray-100 text-gray-700' },
        ],
        tip: '"Consolidar" arma una sola orden con ítems de varios clientes al mismo proveedor: cada ítem sabe de quién es y el flete se prorratea por monto.',
      },
      {
        id: 'recepcion',
        emoji: '📥',
        title: 'Recibir la mercadería',
        intro: 'En la orden, "Registrar recepción" abre la lista de ítems. Cada uno se marca con un botón:',
        table: [
          { label: '✓ Llegó bien', value: 'Entra a stock la cantidad conforme', color: 'bg-emerald-100 text-emerald-700' },
          { label: '⚠ Con problema', value: 'Se abre un reclamo (REC-) con foto y detalle. NO entra a stock.', color: 'bg-amber-100 text-amber-800' },
          { label: '✗ No vino', value: 'Queda pendiente para la próxima entrega', color: 'bg-gray-100 text-gray-700' },
        ],
        tip: 'Se pueden ajustar las cantidades a mano: si de 5 llegaron 3 y 1 roto, la orden queda "recibida parcial" y podés registrar otra entrega después.',
        warning: 'Al stock entra SOLO lo conforme. Antes se ingresaba la cantidad pedida entera al marcar "recibido", aunque faltara o viniera roto.',
      },
      {
        id: 'reclamos',
        emoji: '🛠️',
        title: 'Reclamos al proveedor',
        steps: [
          { text: 'El reclamo se abre solo al marcar un ítem con problema — no hay que ir a buscarlo' },
          { text: 'Cargar la foto y el detalle, y reclamar por WhatsApp o email (las fotos van adjuntas)' },
          { text: 'Registrar qué contestó: repone, cambia el vidrio, manda el herraje, hace un descuento, nota de crédito, o no se hace cargo' },
          { text: 'Si repone, se agrega un ítem de reposición a la orden sin costo; cuando llega conforme el reclamo se cierra solo' },
        ],
        tip: 'La franja "Calidad" de la orden muestra si hay reclamos abiertos; la pestaña Reclamos los lista todos con contador.',
      },
      {
        id: 'demoras',
        emoji: '⏰',
        title: 'Demoras',
        intro: 'Si pasa la fecha prometida y la mercadería no llegó, el sistema avisa solo:',
        steps: [
          { text: 'Aparece un aviso en la campanita y una tarjeta que no se va hasta aceptarla' },
          { text: 'La orden se marca "Demorada N días" en rojo en la lista y en el Dashboard' },
          { text: 'Con "Registrar contacto" se anota qué dijo el proveedor y la fecha nueva' },
          { text: 'Al poner una fecha nueva, la orden deja de figurar demorada hasta que se pase otra vez' },
        ],
      },
      {
        id: 'plata',
        emoji: '💰',
        title: 'Factura, pagos y cuenta corriente',
        steps: [
          { text: 'En la orden: "Cargar factura" con número, neto, IVA y el PDF' },
          { text: 'Si el total no coincide con la orden, el sistema pide el motivo (flete, aumento, IVA, adicional, error)' },
          { text: '"Pagar" registra el pago y lo reparte entre las órdenes que estás cancelando' },
          { text: 'Lo que pagues de más queda como saldo a favor y se aplica después a otra orden' },
          { text: 'Notas de crédito y débito ajustan la cuenta (una nota de crédito por un reclamo lo cierra)' },
        ],
        tip: 'La pestaña "Cuenta corriente" muestra el saldo de cada proveedor, su libro mayor completo, y permite mandarle el estado de cuenta en PDF por WhatsApp.',
        warning: 'La "Deuda actual" que antes se cargaba a mano en la ficha del proveedor ya no se escribe: el saldo sale solo de las facturas, pagos y notas. El saldo que había quedó cargado como "Saldo inicial migrado".',
      },
      {
        id: 'cierre',
        emoji: '🔒',
        title: 'Cerrar una compra',
        intro: 'La orden junta sola su carpeta: la orden en PDF al enviarla, el remito al recibir, la factura y los comprobantes de pago al cargarlos.',
        table: [
          { label: 'Mercadería recibida', value: 'Todos los ítems llegaron (o su falta quedó saldada por un reclamo)', color: 'bg-emerald-100 text-emerald-700' },
          { label: 'Sin reclamos abiertos', value: 'Ningún REC- pendiente', color: 'bg-emerald-100 text-emerald-700' },
          { label: 'Control realizado', value: 'Alguien revisó la compra contra la factura', color: 'bg-emerald-100 text-emerald-700' },
          { label: 'Saldo en cero', value: 'Facturado = pagado + créditos', color: 'bg-emerald-100 text-emerald-700' },
          { label: 'Documentación completa', value: 'Orden, factura y remito archivados', color: 'bg-emerald-100 text-emerald-700' },
        ],
        tip: 'Con los tres primeros ya se puede cerrar la compra; cuando además está todo pagado y archivado, la orden queda con el sello "Cerrada totalmente".',
      },
      {
        id: 'legado',
        emoji: '🕘',
        title: 'Los pedidos PED- anteriores',
        intro: 'Los pedidos viejos siguen en la pestaña Órdenes tal cual estaban. "Pedido rápido" es el formulario de siempre; ahora también deja una solicitud y una recepción registradas para que todo quede trazado.',
      },
    ],
  },
};

// ── Props ─────────────────────────────────────────────────────────────────────

interface HelpDrawerProps {
  topic: HelpTopic;
  onClose: () => void;
  onChangeTopic?: (topic: HelpTopic) => void;
}

// ── Componente ────────────────────────────────────────────────────────────────

export function HelpDrawer({ topic, onClose, onChangeTopic }: HelpDrawerProps) {
  const navigate = useNavigate();
  const [activeSection, setActiveSection] = useState<string | null>(null);
  const data = HELP_CONTENT[topic];

  // Activar primera sección al montar o cambiar de topic
  useEffect(() => {
    if (data.sections.length > 0) setActiveSection(data.sections[0].id);
  }, [topic, data.sections]);

  const section = data.sections.find(s => s.id === activeSection) ?? data.sections[0];

  return (
    <>
      {/* Overlay */}
      <div className="fixed inset-0 z-40 bg-black/30" onClick={onClose} />

      {/* Drawer */}
      <div className="fixed right-0 top-0 bottom-0 z-50 w-[440px] max-w-full bg-white shadow-2xl flex flex-col">

        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-gray-200 bg-gray-50">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-violet-100 flex items-center justify-center">
              <BookOpen size={16} className="text-violet-600" />
            </div>
            <div>
              <p className="text-[10px] text-gray-600 uppercase tracking-wider font-semibold">Ayuda</p>
              <p className="text-sm font-bold text-gray-900">{data.label}</p>
            </div>
          </div>
          <button onClick={onClose} className="p-1.5 hover:bg-gray-200 rounded-lg transition-colors">
            <X size={16} className="text-gray-600" />
          </button>
        </div>

        {/* Este panel es el resumen para consultar mientras se trabaja; el manual
            completo del tema vive en Manuales del sistema. */}
        {MANUAL_DE_TEMA[topic] && (
          <button
            onClick={() => { onClose(); navigate(`/ayuda/${MANUAL_DE_TEMA[topic]}`); }}
            className="flex items-center justify-between gap-2 px-5 py-2.5 border-b border-violet-200 bg-violet-50 text-left hover:bg-violet-100 transition-colors">
            <span className="text-xs font-semibold text-violet-900">Ver el manual completo de {data.label}</span>
            <ExternalLink size={13} className="text-violet-700 shrink-0" />
          </button>
        )}

        {/* Nav de secciones (solo si hay más de una) */}
        {data.sections.length > 1 && (
          <div className="flex gap-1 px-4 py-2.5 border-b border-gray-200 overflow-x-auto">
            {data.sections.map(s => (
              <button key={s.id} onClick={() => setActiveSection(s.id)}
                className={cn(
                  'flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap transition-all shrink-0',
                  activeSection === s.id
                    ? 'bg-violet-600 text-white'
                    : 'text-gray-600 hover:bg-gray-100'
                )}>
                <span>{s.emoji}</span>
                <span>{s.title}</span>
              </button>
            ))}
          </div>
        )}

        {/* Contenido */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">

          {/* Título de sección */}
          <div>
            <div className="flex items-center gap-2 mb-1">
              <span className="text-xl">{section.emoji}</span>
              <h3 className="text-base font-bold text-gray-900">{section.title}</h3>
            </div>
            {section.intro && (
              <p className="text-sm text-gray-600 leading-relaxed">{section.intro}</p>
            )}
          </div>

          {/* Pasos numerados */}
          {section.steps && section.steps.length > 0 && (
            <div className="space-y-2">
              {section.steps.map((step, i) => (
                <div key={i} className="flex gap-3 items-start">
                  <span className="w-5 h-5 rounded-full bg-violet-100 text-violet-700 text-[10px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                    {i + 1}
                  </span>
                  <div>
                    <p className="text-sm text-gray-800">{step.text}</p>
                    {step.note && <p className="text-xs text-gray-600 mt-0.5">{step.note}</p>}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Tabla */}
          {section.table && section.table.length > 0 && (
            <div className="rounded-xl border border-gray-200 overflow-hidden">
              {section.table.map((row, i) => (
                <div key={i} className={cn(
                  'flex gap-3 px-3 py-2.5 text-sm',
                  i % 2 === 0 ? 'bg-gray-50' : 'bg-white',
                  i < section.table!.length - 1 && 'border-b border-gray-200'
                )}>
                  <span className={cn(
                    'shrink-0 text-[11px] font-semibold px-2 py-0.5 rounded-full h-fit mt-0.5',
                    row.color ?? 'bg-gray-100 text-gray-700'
                  )}>
                    {row.label}
                  </span>
                  <span className="text-gray-600 text-xs leading-relaxed">{row.value}</span>
                </div>
              ))}
            </div>
          )}

          {/* Advertencia */}
          {section.warning && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 text-xs text-amber-800 leading-relaxed">
              <span className="font-bold">⚠️ Atención: </span>{section.warning}
            </div>
          )}

          {/* Tip */}
          {section.tip && (
            <div className="bg-sky-50 border border-sky-100 rounded-xl px-4 py-3 text-xs text-sky-800 leading-relaxed">
              <span className="font-bold">💡 </span>{section.tip}
            </div>
          )}
        </div>

        {/* Footer — otros temas */}
        <div className="border-t border-gray-200 px-5 py-3">
          <p className="text-[10px] text-gray-600 font-semibold uppercase tracking-wider mb-2">Otros temas</p>
          <div className="flex flex-wrap gap-1.5">
            {(Object.keys(HELP_CONTENT) as HelpTopic[]).filter(k => k !== topic).map(k => (
              <button key={k} onClick={() => onChangeTopic?.(k)}
                className="flex items-center gap-1 text-[11px] text-gray-600 hover:text-violet-600 px-2 py-1 rounded-lg hover:bg-violet-50 transition-colors border border-gray-200 hover:border-violet-200">
                {HELP_CONTENT[k].label}
                <ChevronRight size={10} />
              </button>
            ))}
          </div>
        </div>
      </div>
    </>
  );
}
