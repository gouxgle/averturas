# Pagos con Mercado Pago en proformas aprobadas online

Estado y guía para retomar la integración. Última actualización: 2026-12-08.

## Estado

| Parte | Estado |
|---|---|
| Análisis y decisiones del negocio | ✅ Cerrado (2026-12-07) |
| Etapa 1 — recibos reutilizables (`lib/recibos.ts`: `crearRecibo`, `generarYEnviarReciboWhatsapp`, `registrarActividadSistema`) | ✅ Hecho, commit `f9f4602`, sin cambio de comportamiento |
| Etapa 2 — backend MP (tabla, preferencia, webhook, recibo automático, notificación, config) | ✅ Hecho y probado con un Mercado Pago simulado (`mercadopago.db.test.ts`, 11 casos) |
| Etapa 2 — frontend (botones en la proforma, retorno de MP, panel en Configuración, pagos en el detalle, avisos, manual) | ✅ Hecho; tarjeta revisada a 375 y 1366 con datos locales |
| Cuenta y credenciales de Mercado Pago | ⏳ **Falta del lado del usuario** (ver "Puesta en marcha") |
| Pruebas con pagos de prueba en test | ⏳ Necesita las credenciales de prueba |
| Producción | ⏳ Necesita credenciales de producción y OK del usuario |

La función nace **apagada** (`empresa.mp_habilitado = false`) y **sin credenciales no hace nada**: se puede
deployar a test y prod sin que cambie lo que ve nadie.

## Decisiones del negocio (2026-12-07)

- El cliente **elige**: **señar** (porcentaje configurable, por defecto **50 %**) o **pagar el total** (el saldo).
  Puede señar y después pagar el resto desde el mismo link.
- Se cobra el **precio de lista**: el saldo de `operacion_cobranza` (que ya incluye la bonificación del presupuesto).
  **No** se aplican los descuentos de las formas de pago alternativas (efectivo, etc.).
- **Hasta 3 cuotas sin interés**. La comisión de MP y el costo de las cuotas los **absorbe el negocio**.
- Tarifas de referencia Checkout Pro Argentina (sin costo fijo; confirmar en "Comisiones y cargos" de la cuenta):
  al instante 6,29 % + IVA · 10 días 4,39 % + IVA · 18 días 3,39 % + IVA · 35 días 1,49 % + IVA. Las cuotas sin
  interés tienen un costo adicional.

## Cómo funciona

1. El cliente aprueba la proforma por el link (`/p/:token`), como siempre.
2. Ve "Pagá online con Mercado Pago" con **Señar $X** y **Pagar el total $Y** (hasta 3 cuotas sin interés).
3. `POST /api/pub/presupuesto/:token/pagar {tipo}` → el **servidor calcula el monto** (nunca lo manda el navegador),
   crea un registro en `pagos_online` y una **preferencia** de Checkout Pro; el cliente va a Mercado Pago y paga.
4. MP avisa por **webhook** (`POST /api/pub/mp/webhook`): se valida la firma (`x-signature`, HMAC-SHA256 con la clave
   secreta) y se **consulta el pago a la API de MP** antes de confiar en él.
5. Pago aprobado → **recibo automático** con `crearRecibo` (forma de pago "Mercado Pago", referencia = número de pago
   de MP), baja el saldo, **reserva el stock** si es el primer pago, cierra compromisos, notificación emergente
   "Pago online recibido" y (opcional) el recibo en PDF al cliente por WhatsApp.
6. Al volver de MP el cliente ve "Estamos confirmando tu pago…"; como respaldo si el webhook se demora, la página llama
   `POST /api/pub/presupuesto/:token/pago-confirmar {payment_id}` (también consulta a MP; es seguro).

Reglas:
- **Idempotente**: el mismo pago avisado varias veces crea **un solo** recibo (`pagos_online.mp_payment_id` único +
  `FOR UPDATE`).
- Pago rechazado o cancelado: no genera nada.
- **Devolución o contracargo** de un pago ya acreditado: el pago queda `reembolsado`/`contracargo`, aviso al local y una
  **tarea interna de prioridad alta**. **Nunca se anula el recibo solo** (puede haber mercadería entregada).
- Pago mayor al saldo (por ejemplo, dos pagos simultáneos): se registra igual y queda a la vista para revisar.
- Link vencido (30 días) o saldo en cero: no ofrece pagar.

## Contrato de API

Públicas (sin login):
- `GET /api/pub/presupuesto/:token` agrega `pago_online`: `null` (apagado, sin credenciales o no aprobado) o
  `{ disponible, motivo?, saldo, cobrado, sena_pct, sena_monto|null, total_monto, cuotas_max, pagos[] }`.
- `POST /api/pub/presupuesto/:token/pagar` `{ tipo: 'sena'|'total' }` → `{ url }` (503 si no está disponible, 409 si no corresponde).
- `POST /api/pub/presupuesto/:token/pago-confirmar` `{ payment_id }` → `{ estado }`.
- `POST /api/pub/mp/webhook` (lo llama Mercado Pago; firma inválida → 401).

Con login:
- `GET|PUT /api/mercadopago/config` → `{ habilitado, sena_pct, cuotas_max, enviar_recibo_whatsapp, credenciales: { configuradas, modo, webhook_secret } }`
  (PUT solo admin, regla en `middleware/roles.ts`).
- `GET /api/operaciones/:id` agrega `pagos_online[]` (tipo, monto, estado, medio, cuotas, comisión, neto, recibo).
- `/api/notificaciones`: fuente `pago_online` (aprobado, reembolsado, contracargo).

Datos: migración `20261208000001_pagos_online_mp.sql` → columnas `empresa.mp_habilitado`, `mp_sena_pct`, `mp_cuotas_max`,
`mp_enviar_recibo` y tabla `pagos_online` (estado `pendiente|aprobado|en_proceso|rechazado|cancelado|reembolsado|contracargo`,
`mp_preference_id`, `mp_payment_id` único, montos pagado/neto/comisión, cuotas, medio, `recibo_id`, `notif_leida`).

Credenciales: **solo variables de entorno**, nunca en el código ni en la base:
`MP_ACCESS_TOKEN` (`TEST-…` = modo prueba, `APP_USR-…` = producción), `MP_WEBHOOK_SECRET`, y `MP_API_URL` (solo para tests).

## Puesta en marcha (lo que falta)

### 1. Del lado del usuario, en la cuenta de César Britez

1. mercadopago.com.ar/developers → **Tus integraciones** → **Crear aplicación** → tipo **Checkout Pro**.
2. **Credenciales de prueba** → copiar el **Access Token** (`TEST-…`). Para prod, el **de producción** (`APP_USR-…`).
3. En la aplicación → **Webhooks** → **Configurar notificaciones**:
   - URL modo prueba: `https://test.cesarbritez.com.ar/api/pub/mp/webhook`
   - URL modo producción: `https://aberturas.cesarbritez.com.ar/api/pub/mp/webhook`
   - Evento: **Pagos**. Guardar y copiar la **clave secreta**.
4. En la cuenta → **Cuotas sin interés**: activar **3 cuotas** (si no, MP las cobra con interés al cliente).
5. Elegir el **plazo de acreditación** (define la comisión).
6. Dejar las claves en la PC, **no en el chat**: `~/.config/mercadopago.txt` (`chmod 600`):
   ```
   ACCESS_TOKEN_TEST=TEST-...
   ACCESS_TOKEN_PROD=APP_USR-...
   WEBHOOK_SECRET=...
   ```

### 2. Del lado técnico (Claude)

1. ~~Terminar, revisar y deployar a test la Etapa 2~~ (hecho; está en test, apagada).
2. **Test**: cargar `MP_ACCESS_TOKEN` (de prueba) y `MP_WEBHOOK_SECRET` en `/opt/docker/aberturas-test/.env` (600) y
   recrear el contenedor. Nunca imprimir las claves.
3. Activar en Configuración → Mercado Pago (test) y probar con las **tarjetas de prueba** de MP: seña, total, cuotas,
   rechazo, retorno sin webhook (pago-confirmar), webhook repetido, devolución.
4. **Prod** (solo con OK del usuario): `MP_ACCESS_TOKEN` de producción y `MP_WEBHOOK_SECRET` en el compose del host
   (`/opt/docker/cesarbritez/docker-compose.yml`, servicio `aberturas-app`, permisos 600) → recrear → activar desde
   Configuración → un pago real chico de punta a punta → listo.
5. El firewall ya permite el 443, que es lo único que necesita el webhook. No hace falta abrir nada.

## Dónde está el código

| Pieza | Archivo |
|---|---|
| Recibo reutilizable / envío por WhatsApp | `server/src/lib/recibos.ts` (`crearRecibo`, `ReciboError`, `generarYEnviarReciboWhatsapp`) |
| Cliente MP, firma, cálculo de seña, procesamiento idempotente | `server/src/lib/mercadopago.ts` (`credencialesMP`, `crearPreferencia`, `obtenerPago`, `validarFirmaWebhook`, `calcularOpciones`, `procesarPago`) |
| Rutas públicas (`pago_online` en el GET, `/pagar`, `/pago-confirmar`, `/mp/webhook`) | `server/src/routes/pub.ts` |
| Configuración (solo admin) | `server/src/routes/mercadopago.ts` + regla `/mercadopago/**` en `middleware/roles.ts` |
| Pagos en el detalle del presupuesto | `GET /operaciones/:id` → `pagos_online` (`routes/operaciones.ts`) |
| Notificación | fuente `pago_online` en `routes/notificaciones.ts` |
| Migración | `supabase/migrations/20261208000001_pagos_online_mp.sql` |
| Tarjeta del cliente y retorno de MP | `src/components/PagoOnline.tsx`, `src/lib/pagoOnline.ts` (`useRetornoMercadoPago`), en `VistaPublicaPresupuesto.tsx` |
| Panel de configuración | `src/pages/PanelMercadoPago.tsx` (grupo "Cobros online" de Configuración) |
| Avisos | `AvisosEmergentes.tsx`, `NotificationBell.tsx` (tipo `pago_online`) |
| Manual | sección "Cobro online con Mercado Pago" en `manualPresupuestos.ts` + tema en `HelpDrawer.tsx` |
| Tests | `server/src/__tests__/mercadopago.db.test.ts` (servidor falso de MP), `crearRecibo.db.test.ts` |

Comportamientos a saber:
- La seña se ofrece solo si lo cobrado todavía no llega al porcentaje: con más de la mitad pagada, solo aparece "Pagar el total".
- Un **segundo pago aprobado** para la misma preferencia no crea otro recibo: deja una tarea alta de "cobro doble" para revisar.
- La notificación de prueba del panel de MP (id inexistente) responde 200 para que MP no reintente para siempre.
- Si MP falla al crear la preferencia, el intento queda `cancelado` y el cliente ve el error (502).
- La comisión guardada es lo que paga el negocio (`fee_details` con `fee_payer` ≠ `payer`), incluido el costo de las cuotas.
- **Ambas credenciales son obligatorias**: `pagoOnlineActivo()` exige `MP_ACCESS_TOKEN` y `MP_WEBHOOK_SECRET` (sin la clave, MP cobraría y el aviso daría 401). El switch del panel queda deshabilitado si falta alguna y `PUT /mercadopago/config` con `habilitado=true` responde 409.
- **Pagos simultáneos**: `POST /pagar` bloquea la operación (`FOR UPDATE`) y crea la preferencia dentro de la transacción. Si ya hay un pago `pendiente`/`en_proceso` de la misma operación, tipo y **monto** cuya preferencia sigue vigente (creado hace menos de `PREFERENCIA_VIGENCIA_HORAS` = 48 h, lo mismo que dura la preferencia en MP), devuelve la misma URL (`pagos_online.mp_url`, migración `20261208000002`).
- **Preferencias que ya no sirven**: si no hay nada reutilizable (cambió el saldo, el tipo, o pasaron las 48 h), antes de crear la nueva se vencen las pagos `pendiente` anteriores de la operación: `vencerPreferencia()` hace `PUT /checkout/preferences/{id}` con `expires: true` (best-effort: si MP falla se sigue igual) y el pago queda `cancelado`. Si igual llega un pago por una preferencia vencida, `procesarPago` lo procesa normal (si excede el saldo, genera la tarea de excedente).
- **Pool de conexiones**: mientras una transacción tiene un client tomado (`POST /pagar`, `procesarPago`), toda consulta va por ese client (`calcularOpciones(id, client)`); usar `db` ahí agota el pool (máx. 10) con pagos simultáneos. Lo posterior al COMMIT (WhatsApp, actividad) sí usa `db`.
- **Excedente**: al acreditar, `procesarPago` lee el saldo antes de crear el recibo. Si lo cobrado lo supera, el recibo se crea igual (la plata ya entró), `pagos_online.datos.excedente` guarda la diferencia y queda una tarea alta "Pago online de OP-x excede el saldo…" para devolver o dejar a favor.
- **Tareas sin duplicar**: las tareas internas de MP (cobro doble, devolución, contracargo, excedente) no se crean si ya hay una no completada con la misma descripción y notas (que incluyen el id del pago): reenviar el webhook no las repite.
- El mensaje de éxito al volver de MP es neutral ("Ya quedó registrado en tu proforma"): no promete WhatsApp, que puede estar apagado o el cliente no tener teléfono.
- **Al activarlo**: cargar el changelog para los usuarios (`npm run changelog:add`), no se cargó a propósito mientras está apagado.

## Pendientes menores

- `visitasTecnicas.ts` y `serviciosTecnicos.ts` importan `nextNumeroRecibo` / `cerrarCompromisosSiSaldado` desde
  `routes/recibos.ts` (re-export); conviene importarlos de `lib/recibos.ts`.
- El título de la preferencia y el concepto del recibo usan `OP-xxxxx`; si se prefiere `PRO-` es un cambio chico en `lib/mercadopago.ts`.
