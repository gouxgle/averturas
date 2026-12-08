# Pagos con Mercado Pago en proformas aprobadas online

Estado y guía para retomar la integración. Última actualización: 2026-12-08.

## Estado

| Parte | Estado |
|---|---|
| Análisis y decisiones del negocio | ✅ Cerrado (2026-12-07) |
| Etapa 1 — recibos reutilizables (`lib/recibos.ts`: `crearRecibo`, `generarYEnviarReciboWhatsapp`, `registrarActividadSistema`) | ✅ Hecho, commit `f9f4602`, sin cambio de comportamiento |
| Etapa 2 — backend MP (tabla, preferencia, webhook, recibo automático, notificación, config) | 🔨 En desarrollo (ver "Seguimiento" abajo) |
| Etapa 2 — frontend (botones en la proforma, retorno de MP, panel en Configuración, pagos en el detalle, avisos, manual) | 🔨 En desarrollo |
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

1. Terminar, revisar y deployar a test la Etapa 2 (queda apagada).
2. **Test**: cargar `MP_ACCESS_TOKEN` (de prueba) y `MP_WEBHOOK_SECRET` en `/opt/docker/aberturas-test/.env` (600) y
   recrear el contenedor. Nunca imprimir las claves.
3. Activar en Configuración → Mercado Pago (test) y probar con las **tarjetas de prueba** de MP: seña, total, cuotas,
   rechazo, retorno sin webhook (pago-confirmar), webhook repetido, devolución.
4. **Prod** (solo con OK del usuario): `MP_ACCESS_TOKEN` de producción y `MP_WEBHOOK_SECRET` en el compose del host
   (`/opt/docker/cesarbritez/docker-compose.yml`, servicio `aberturas-app`, permisos 600) → recrear → activar desde
   Configuración → un pago real chico de punta a punta → listo.
5. El firewall ya permite el 443, que es lo único que necesita el webhook. No hace falta abrir nada.

## Seguimiento

- Trabajo de la Etapa 2 hecho en paralelo por dos agentes (backend y frontend) sobre el contrato de arriba; al cerrarlo,
  completar acá los commits y el resultado de los tests (`mercadopago.db.test.ts` con un Mercado Pago simulado).
- Pendiente menor: `visitasTecnicas.ts` y `serviciosTecnicos.ts` importan `nextNumeroRecibo` /
  `cerrarCompromisosSiSaldado` desde `routes/recibos.ts` (re-export); conviene importarlos de `lib/recibos.ts`.
