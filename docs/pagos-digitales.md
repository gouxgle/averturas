# Portal de pago para el cliente (Mercado Pago + transferencia con comprobante)

Plan de diseño — 2026-12-18. Estado: **propuesta, pendiente de decisiones del usuario** (ver al final).
Se apoya en lo ya construido para Mercado Pago (`docs/mercadopago.md`, apagado hasta tener credenciales).

## Objetivo

Que el cliente, después de aceptar el presupuesto, pueda **pagar solo** desde su celular:
- eligiendo **cuánto** (seña o total del saldo) y **cómo** (Mercado Pago o transferencia bancaria);
- con **Mercado Pago**: todos los medios que ofrece MP (tarjeta de crédito en cuotas, débito, dinero en cuenta, efectivo en
  Rapipago/Pago Fácil, transferencia vía MP) → al aprobarse el pago se registra **solo** como pagado (recibo automático);
- con **transferencia**: ve los datos bancarios, transfiere, y **envía el comprobante** → un operador lo **verifica** en el
  homebanking y recién ahí se registra como pagado.

## Relevamiento (qué hay y qué falta)

Hay (reutilizable):
- MP completo pero apagado: preferencia con monto calculado en el servidor, webhook firmado, recibo automático idempotente
  (`lib/mercadopago.ts`, `pagos_online`, `crearRecibo`), notificación `pago_online`, tarjeta de pago en la proforma tras aprobar.
- `crearRecibo()` usable sin usuario (`lib/recibos.ts`), pipeline de imágenes con sharp, notificaciones por fuente, plantillas
  de WhatsApp editables, `enviarWhatsapp`/`enviarWhatsappPdf`, rate limit en `/pub`.

Falta:
- **Datos bancarios** de la empresa (CBU, alias, banco, titular, CUIT): no existen en la base ni se muestran en ningún lado.
- **Carga pública de comprobantes**: el único upload de comprobantes exige login.
- **Estado "pago informado / a verificar"**: no existe; tampoco una cola para el operador.
- **WhatsApp entrante**: el sistema solo envía; no recibe mensajes (y test y prod comparten el mismo número de Evolution).
- **Descuento por forma de pago validado en el servidor**: hoy el `descuento_pct` del recibo lo manda el navegador y el
  servidor no lo contrasta con las alternativas del presupuesto (riesgo de descuentos indebidos, independiente de este plan).
- Detalles de MP: un pago `en_proceso` (ej. efectivo en Rapipago sin pagar) se muestra en la tarjeta como hecho; un
  `en_proceso` puede quedar huérfano si el cupón vence sin aviso de MP.

## Diseño

### Experiencia del cliente — "Pagá tu pedido"
Se llega desde: la pantalla de "¡Gracias!" al aprobar la proforma, el mismo link de la proforma ya aprobada, y un
**link de pago** que el operador puede mandar por WhatsApp desde el presupuesto ("Enviar link de pago").

1. **Cuánto**: Seña ({%}) o Total del saldo. Montos siempre calculados en el servidor (`calcularOpciones`).
2. **Cómo**:
   - **Mercado Pago** — "Tarjeta (hasta N cuotas sin interés), débito, dinero en cuenta o efectivo en Rapipago/Pago Fácil".
     Precio de lista. Redirige a MP; al volver: "Pago aprobado" / "Pago pendiente de acreditación (ej. efectivo)" / "No se completó".
   - **Transferencia bancaria** — muestra banco, titular, CUIT, **CBU y alias con botón "Copiar"** y el **monto exacto**
     (con el descuento por transferencia si se decide tenerlo). Después: **"Ya transferí"** →
     - **Subir el comprobante** (foto o PDF, desde la cámara o la galería) + N° de operación (opcional) → "Recibimos tu
       comprobante, lo estamos verificando. Te avisamos por WhatsApp."
     - Alternativa: **"Enviarlo por WhatsApp"** (abre WhatsApp al número del local con el texto "Pago de la proforma PRO-xxx
       por $X" listo). Ese comprobante lo registra el operador (ver abajo), porque el sistema no lee WhatsApp entrante.
3. Si ya hay un pago **informado en verificación**, el portal lo muestra ("Tu transferencia de $X está en verificación")
   y solo ofrece pagar lo que falte por encima.

Mobile-first (es lo que va a usar el cliente), botones grandes, y sin datos personales en la página pública.

### Modelo de datos
- `empresa`: `pago_transf_habilitado`, `banco`, `titular_cuenta`, `cuit_cuenta`, `cbu`, `alias_cbu` (+ validación de CBU con
  dígitos verificadores y alias 6-20 caracteres).
- `pagos_online` pasa a ser **el registro único de pagos del portal**: se agrega `medio` (`mercadopago` | `transferencia`),
  estados nuevos `informado` (comprobante enviado, a verificar) y `verificado`/`rechazado` por operador, `comprobantes`
  (archivos), `comprobante_hash` (detectar el mismo comprobante usado dos veces), `nro_operacion`, `verificado_por`,
  `verificado_at`, `motivo_rechazo`, `origen` (`portal` | `whatsapp_operador`).
- Lo **informado NO cuenta como cobrado** (el saldo de `operacion_cobranza` solo suma recibos emitidos): se cobra recién
  al verificar.

### Cola del operador — "Pagos a verificar"
- Pestaña nueva en **Recibos** ("Pagos a verificar", con contador) + **notificación emergente** "Transferencia informada:
  $X — PRO-xxx" + tarea en la agenda.
- Cada pago muestra: cliente, proforma, monto informado vs. monto esperado, comprobante (visor de imagen/PDF), N° de
  operación, fecha, aviso si el comprobante ya se usó antes.
- Acciones:
  - **Confirmar pago** (el operador lo verificó en el banco): crea el recibo con `crearRecibo` (forma "Transferencia",
    referencia = N° de operación, comprobante adjunto), permite ajustar el monto si llegó distinto, cierra compromisos,
    reserva stock (primer pago) y manda al cliente "Pago confirmado" + recibo PDF por WhatsApp.
  - **Rechazar** con motivo (no llegó, monto distinto, comprobante ilegible…): WhatsApp al cliente con el motivo y el link
    para volver a intentarlo.
- **Registrar pago informado** desde el detalle del presupuesto: para cuando el comprobante llegó por WhatsApp (el operador
  sube la foto y queda en la misma cola, con origen `whatsapp_operador`).
- Todo queda en Actividad (quién confirmó o rechazó y cuándo).

### Mercado Pago (completar lo existente)
- Activarlo con credenciales (pendiente del usuario, ver `docs/mercadopago.md`).
- Aceptar todos los medios de MP (hoy no se excluye ninguno; verificar en sandbox efectivo/Rapipago y transferencia MP).
- `en_proceso` se muestra como "pendiente de acreditación", no como pagado; vencer los `en_proceso` huérfanos.
- Al aprobarse: recibo automático (ya hecho) + WhatsApp "Pago recibido" con el recibo.

### Mensajes al cliente (plantillas editables en Configuración → Mensajes)
`pago_informado_recibido`, `pago_confirmado`, `pago_rechazado`, `link_de_pago`.

### Seguridad (implementación profesional)
- Montos SIEMPRE calculados por el servidor (seña/total/descuento); el navegador solo elige opción y medio.
- Upload público atado al token de la proforma: rate limit propio, tope 10 MB, validación por contenido (magic bytes:
  JPG/PNG/WEBP/HEIC→webp, PDF), nombres aleatorios, **guardado fuera de `/uploads` público** y servido solo con sesión.
- Hash del comprobante para detectar reutilización; un solo pago informado vigente por operación a la vez.
- Datos bancarios visibles solo si la transferencia está habilitada; ningún dato personal del cliente en la página pública.
- Validar en el servidor el `descuento_pct` de los recibos contra las alternativas del presupuesto (cierra un hueco actual).
- Webhook de MP firmado (ya hecho); auditoría en Actividad de cada paso.

## Etapas

1. **Base** — datos bancarios y configuración (Configuración → "Cobros online": MP + transferencia), modelo
   (`pagos_online` extendido), validación del descuento en el servidor, ajustes de MP (`en_proceso`, huérfanos).
2. **Portal del cliente** — "Pagá tu pedido": monto, medio, MP, transferencia con datos y subida de comprobante, estados de
   retorno; "Enviar link de pago" desde el presupuesto.
3. **Verificación del operador** — cola "Pagos a verificar", visor, confirmar/rechazar, registrar pago informado por
   WhatsApp, notificaciones, mensajes automáticos al cliente.
4. **Puesta en marcha** — pruebas de punta a punta en test (MP sandbox con credenciales de prueba; transferencia simulada),
   manuales (Presupuestos, Recibos), changelog, revisión cruzada, prod con OK.
5. *(Opcional, después)* **WhatsApp entrante automático**: leer los comprobantes que el cliente manda por WhatsApp y
   ponerlos solos en la cola. Requiere configurar el webhook de Evolution y resolver que test y prod comparten número.

## Decisiones pendientes del usuario
1. ¿La transferencia tiene **descuento** (y de cuánto) o va a precio de lista como Mercado Pago?
2. ¿Quién puede **confirmar** pagos: solo admin, o admin y vendedor?
3. Datos bancarios a mostrar: banco, titular, CUIT, CBU y alias (los carga el usuario en Configuración).
4. Credenciales de Mercado Pago (ver `docs/mercadopago.md`) para activar MP; la transferencia funciona sin ellas.
