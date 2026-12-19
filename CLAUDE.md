# Aberturas — CRM / ERP de gestión para local de aberturas

Local de venta e instalación de aberturas (ventanas, puertas, etc.). Productos estándar (stock
propio), a medida (fabricados por proveedor) y fabricación propia.
Flujo: presupuesto → aprobación → recibo de pago → remito de entrega.

- GitHub `git@github.com:gouxgle/averturas.git`, rama `main`.
- Documentación larga que NO hace falta cada sesión: `docs/backups.md` (cron, rclone y su
  historial de fallos), `docs/compras-plan.md` (plan completo del módulo Compras y
  Proveedores — ver "Pendientes" abajo), `docs/pedidos-rediseno-pendiente.md` (diseño
  anterior de pedidos, superado por `compras-plan.md`; queda por las ideas descartadas),
  `docs/catalogo-web.md` (contrato de datos para el sitio web público).
- **Pagos con Mercado Pago** (proformas aprobadas online): estado, decisiones, contrato y puesta en marcha en
  `docs/mercadopago.md`. Apagado hasta tener credenciales (`MP_ACCESS_TOKEN`, `MP_WEBHOOK_SECRET`) y activarlo en Configuración.
- **Portal de pago del cliente** (MP + transferencia con comprobante verificada por un operador): diseño y etapas en
  `docs/pagos-digitales.md` (2026-12-19: etapas 1-4 hechas y en test — config `/api/cobros-online/config` + `lib/portalPago.ts`; portal
  público `?pagar=1` (`PortalPago.tsx`, `POST /pub/presupuesto/:token/transferencia`, bodyLimit 10 MB, comprobantes privados en `lib/archivosPrivados.ts`,
  hash repetido ignora los rechazados); verificación del admin, ver abajo. Falta prod y que el admin cargue los datos bancarios).
- **Verificación de transferencias (etapa 3, `routes/pagosOnline.ts` en `/api/pagos-online`, `lib/verificacionPagos.ts`)**: `GET /a-verificar[?historial=1]`
  (informados + monto esperado recalculado + alerta de hash repetido), `GET /:id/comprobante/:n` (archivo privado, solo con sesión, `Cache-Control: private, no-store`;
  rutas validadas con `rutaPrivadaAbsoluta`, sin path traversal), `POST /:id/confirmar` y `/rechazar` (**SOLO ADMIN**, regla en `roles.ts`),
  `POST /operacion/:id/informar` (multipart: pago informado que llegó por WhatsApp, admin y vendedor, origen `whatsapp_operador`) y
  `POST /operacion/:id/link-de-pago` (plantilla `link_de_pago` con `/p/<token>?pagar=1`; 409 si la revisión no es vigente). **Confirmar** = una transacción con
  `FOR UPDATE` del pago y de la operación, saldo recalculado de `operacion_cobranza`; si el monto supera el saldo → 409 `excede_saldo` salvo `aceptar_excedente`
  (recibo igual + tarea interna alta deduplicada, `tareaInternaMP`); `crearRecibo` con forma «Transferencia» (descuento por transferencia conservado
  con su alternativa para pasar `validarDescuentoDelRecibo`); después cierra compromisos, Actividad y WhatsApp (plantilla `pago_confirmado` + PDF del recibo,
  best-effort → `enviado|fallo|sin_telefono`). El comprobante NO se copia a `recibos.comprobantes` (se sirve público): queda en `pagos_online.comprobantes`.
  Notificación `transferencia_informada` (solo admin; `pagos_online.notif_leida`; "marcar leídas" de un no-admin no la toca). UI: Recibos → pestaña «Pagos a verificar»
  (`?tab=verificar`, `components/pagos/`), `PagosDelPresupuesto` en el detalle del presupuesto. NuevoRecibo oculta el descuento manual a no-admin. Test `pagosOnlineVerificacion.db.test.ts`.

## Pendientes y estado al 2026-09-23 (leer al empezar una sesión)

- **Módulo "Compras y Proveedores" — COMPLETO** (`docs/compras-plan.md`, las 3 etapas hechas y
  en test): SC → PC → comparativa → OC (1), confirmación / seguimiento / demora automática /
  recepción por ítem / reclamos `REC-` (2), y facturas / cuenta corriente / pagos / cierre (3).
  Lo que quedó explícitamente fuera de alcance: cola automática por proveedor, aprender precios
  al recibir, parser de WhatsApp, historial de `proveedor_precios`, exclusividad de proveedores
  por producto y upload de video.
- **Prod atrasado respecto a test**: prod está en `5be8dbd`; en GitHub y test están además
  `bfe0bcd`, `6e18888`, `eeef084` y las tres etapas de Compras (migraciones grandes: tablas
  `compras_*`, `proveedor_*` y columnas nuevas en `pedidos`/`pedido_items`/`proveedores`).
  **Antes de ir a prod**: correr el `SELECT` de control de la migración de saldos (ver abajo)
  y revisar el módulo entero en test. Deploy solo cuando el usuario lo pida (backup previo +
  `bash deploy-env.sh prod -y`).

## Ambientes

| Ambiente | URL | Notas |
|---|---|---|
| Local | `http://localhost:3000` (contenedor) · `:5173`+`:3001` (nativo) | DB en `127.0.0.1:5434` |
| Test | `https://test.cesarbritez.com.ar` — mismo VPS que prod (`179.43.120.103:5912`) | Desde 2026-10-29. Compose propio en `/opt/docker/aberturas-test` (contenedor `aberturas-test-app`, `127.0.0.1:3001`, `mem_limit 512m`, `.env` ahí). Base **`aberturas_test`** dentro del `aberturas-db` de prod, rol `aberturas_test` (sin acceso a la base `postgres`). WhatsApp por el `evolution_api` de prod, **mismo número: lo que se prueba le llega al cliente**. El test viejo (`aberturas.solucionesgps.com.ar`) está apagado desde 2026-10-30 (`docker compose stop app db` en `/etc/docker/averturas`, datos intactos; nginx en `/etc/docker/nginx/aberturas.conf.apagado-20261030`) |
| Prod | `https://aberturas.cesarbritez.com.ar` — `179.43.120.103:5912` | Repo en `/opt/docker/cesarbritez/aberturas`; **el compose real es `/opt/docker/cesarbritez/docker-compose.yml`, fuera del repo** — toda env var nueva para `aberturas-app`/`aberturas-db` va ahí a mano |

- **Seguridad del VPS (2026-11-29)**: SSH **solo con clave** y solo por el **5912** (puerto 22 cerrado; drop-in
  `/etc/ssh/sshd_config.d/01-endurecido.conf`; los accesos de DonWeb — claves, CA `80-step.conf` y `00-0-trusted-ca.conf` — están
  quitados/desactivados, copias en `/root/ssh-backup-*` y `authorized_keys.bak_donweb_*`). Emergencia: consola web del panel de DonWeb.
  **Firewall** nft propio (`/etc/nftables.d/firewall.nft`, servicio `firewall-vps`, tabla `inet firewall_vps`, no toca Docker): entra
  solo 80/443/5912 + loopback + redes Docker. Un puerto nuevo hacia afuera hay que abrirlo ahí. Postfix solo en loopback.
  nginx: `X-Forwarded-For $remote_addr` (reemplaza, no agrega: la IP del rate limit no se falsea), HSTS en prod y test, y
  **test pide usuario y clave** (`/etc/nginx/.htpasswd-test`; credencial del usuario en `~/.config/aberturas-test-acceso.txt` de la PC). Desde 2026-12-19, tras una clave correcta nginx deja la cookie
  `acceso_test` (1 año, HttpOnly) y no la vuelve a pedir en ese navegador (maps en `/etc/nginx/conf.d/test-aberturas-acceso.conf`; cambiar el
  secreto ahí invalida todos los navegadores).
- Reverse proxy: nginx del sistema del VPS de prod, `systemctl reload nginx`. Test =
  `/etc/nginx/sites-enabled/test-aberturas.conf` (60M, certbot); prod = `aberturas.conf`.
  Ambos con `client_max_body_size` ≥ 20M. Un "Error al subir imagen" genérico tras una subida
  grande es 413 del proxy, no un bug de la app — mirar el log del proxy, no solo el de la app.
- Timezone: DB y app en `America/Argentina/Buenos_Aires` (migración
  `20260725000003_timezone_argentina.sql` + env `TZ`). En prod `TZ` va en el compose del host.
- `APP_URL` obligatoria en test/prod: arma los links públicos (`/p/:token`) y el badge de
  entorno (`GET /pub/entorno`, que en local no muestra nada).

## Cómo trabajar en este repo (para Claude) — velocidad de iteración

**Equipo de agentes (regla del usuario, 2026-11-29 — SIEMPRE, en cada tarea y cada sesión nueva):**
- **Opus (la sesión principal) orquesta**: entiende el pedido, decide, arma el plan, reparte, revisa lo que vuelve,
  verifica, hace commit/push/deploy y le reporta al usuario. No escribe el código grueso ni barre el proyecto él mismo.
- **`lector` (Haiku, `~/.claude/agents/lector.md`) lee**: toda exploración del código o de la base local (dónde está
  algo, cómo funciona, mapa de lugares a tocar) va a `lector`. Solo lectura.
- **`coder` (Sonnet, `~/.claude/agents/coder.md`) escribe**: la implementación (backend, frontend, migraciones, tests) va a
  `coder` con un plan concreto (qué, dónde, criterio de aceptación). No commitea ni deploya.
- Flujo: `lector` → plan de Opus → `coder` → Opus revisa el diff y verifica (tests, screenshots) → commit → test.
  Tareas independientes se lanzan en paralelo. Un cambio trivial (una línea, un texto) lo puede hacer Opus directo.
- Los agentes viven en `~/.claude/agents/` (no en `.claude/` del repo) porque la sesión arranca en `/home/sistemas`.

El usuario prioriza bajar los tiempos y **no quiere preguntas de confirmación al cierre**
("¿deployo?"): terminar el ciclo — código → verificación → commit → push → **deploy a test**
→ verificación post-deploy → rebuild del `:3000` local — y reportar. **PROD NUNCA se deploya
automáticamente**: lo hace el usuario cuando decide, después de probar en test (regla del
2026-09-17). El reporte final cierra siempre con el estado: commit · GitHub · test ✅ · prod ⏳
pendiente (`bash deploy-env.sh prod -y`, hace el backup solo). Preguntar solo ante algo
irreversible o ambiguo con impacto real distinto. Ante ambigüedad menor, decidir lo más
consistente con el código y mencionarlo en el resumen.

**Todo corre NATIVO en el host (Node 24). Docker solo para la DB y el chequeo final
pre-deploy.** `node_modules` debe ser del usuario (`sistemas`); si aparece `EACCES` en
`node_modules`, es que volvió a quedar de root: `docker run --rm -v "$PWD":/w alpine chown -R
1000:1000 /w/node_modules /w/server/node_modules` (Docker corre como root, sin sudo).

```bash
npm run typecheck        # tsc -b frontend — 1.4 s incremental
npm run typecheck:all    # + backend
npm run test:all         # vitest front (110) + back (179) — ~8 s
npm run check            # typecheck:all + test:all
npm run test:e2e         # Playwright nativo, Chrome del host, 54 tests en ~65 s
npm run dev:api          # backend nativo en :3001 con recarga (tsx watch)
npm run dev              # Vite en :5173, proxea /api y /uploads a :3001
cd server && npm run migrate   # lee server/.env
```

- **Backend nativo**: `server/.env` (ignorado por git; recrear copiando `POSTGRES_PASSWORD` y
  `JWT_SECRET` del `.env` raíz) con `DATABASE_URL=postgres://postgres:...@127.0.0.1:5434/postgres`,
  `PORT=3001`, `CHROMIUM_PATH=/usr/bin/google-chrome`, `LOGIN_RATE_LIMIT=500`, `TZ`. `index.ts`
  carga `dotenv/config` (no-op en el contenedor). `server/uploads` es symlink a `../uploads`
  para que `serveStatic` (cwd=`server/`) sirva las imágenes. PDFs con puppeteer funcionan
  nativos. **Un cambio en `server/` no necesita rebuild para probarse.**
- **Vite**: `API_URL=http://localhost:3000 npm run dev` apunta al contenedor.
- **Playwright**: `channel: 'chrome'`, carga `tests/.env.e2e` solo, login por API con token
  inyectado (`addInitScript`) y **un solo login por corrida** (`tests/global-setup.ts`) —
  varios workers logueándose pisan el rate limit de `/api/auth/*` (10/min) y caen en 429. No
  volver al login por formulario (3-5 s por test y flake del `waitForURL`). Apunta a `:3000`;
  `E2E_BASE_URL=http://localhost:5173` para Vite+nativo. Usuario fijo `e2e@local.test` solo en
  la DB local (ver `tests/README.md`). **Si un test crea recibos/operaciones, borrarlos al
  final**: re-correr sobre la misma operación cambia el escenario.
- **Typecheck frontend = `tsc -b`, NUNCA `tsc --noEmit`**: el `tsconfig.json` raíz tiene
  `files: []` y `--noEmit` revisa cero archivos y sale 0. El `.tsbuildinfo` vive en
  `node_modules/.tmp/`; si no es escribible, `tsc -b` revisa todo cada vez (22 s).
- **El usuario prueba en `:3000` (contenedor local).** Después de cada commit con cambios de
  código, reconstruir esa imagen o va a ver código viejo (pasó 2026-09-17: reportó un
  "bug" sobre una imagen de 34 h atrás). Los builds para test usan otra etiqueta
  (`deploy-test`) y NO actualizan `:3000`. Comando:
  `docker build -t aberturas-app:latest --build-arg SRC_HASH=$(git rev-parse HEAD:src) --build-arg SERVER_HASH=$(git rev-parse HEAD:server/src) --build-arg VITE_SENTRY_DSN="$(grep ^VITE_SENTRY_DSN= .env | cut -d= -f2-)" . && docker compose up -d app`
- **`docker compose build app` solo para el chequeo final pre-deploy.** El Dockerfile recibe
  `SRC_HASH`/`SERVER_HASH` (hash del árbol git) como cache-buster — el deploy los pasa, así
  una `COPY src` nunca queda `CACHED` con código viejo. Si se buildea a mano sin los args y
  algo parece no reflejarse: `--no-cache`.
- El clasificador de seguridad bloquea contraseñas literales en la línea de comandos:
  `curl -d @archivo.json`, nunca `-d '{"password":...}'`.
- No agregar infraestructura nueva (scripts, perfiles de compose, herramientas) sin que se pida.
- **Permisos**: viven en `~/.claude/settings.json` (usuario), con comodines; la sesión arranca en
  `/home/sistemas`, así que `.claude/settings.json` de este repo no aplica. Si algo pide permiso,
  agregar una regla con comodín ahí, nunca el comando literal. Prod y force push siempre preguntan.
- **Lo que no bloquea el reporte va en segundo plano**: deploy a test, rebuild de `:3000` y e2e
  se lanzan en background mientras se verifica o redacta; no esperar sentado a que terminen.

**Revisión cruzada con Codex (siempre, regla del 2026-10-27)**: al terminar cada tarea, después del deploy a test,
correr en segundo plano `~/bin/codex-revision.sh <repo> <rango> <contexto.md>` (Codex revisa el diff y corre las pruebas sin
tocar archivos); verificar sus hallazgos, corregir lo real y reportar el veredicto.

**Calibrar la verificación al tamaño del cambio** — elegir UN nivel, una sola pasada al final:

| Cambio | Verificación suficiente |
|---|---|
| Texto, label, copy, reordenar JSX, renombrar | `npm run typecheck` |
| UI sin layout nuevo (colores, badges, campos de un form existente) | `npm run typecheck` + `npx vite build` (3 s) |
| Layout / responsive / pantalla nueva / modal anidado | + screenshot Playwright (spec descartable `tests/_verify-*.spec.ts`, borrarlo después); verificar **1366×768** (notebook del usuario) y 375px |
| Query, endpoint, migración, cualquier cosa con plata o stock | + `curl` al backend nativo o `SELECT` en la DB local |

Changelog obligatorio para cambios visibles: `cd server && npm run changelog:add -- "Título"
"Descripción" [feature|fix|mejora]` genera una migración `*_changelog_*.sql`; se aplica con
`npm run migrate` y viaja sola a test/prod. No para refactors internos ni cambios de este archivo.

**Infra / SSH:**
- Comandos para el usuario van en el texto de la respuesta, nunca dentro de un `echo`/tool call.
- Acceso nuevo a un servidor → pedir que agreguen `~/.ssh/id_ed25519.pub`. Nunca automatizar
  login por contraseña (el clasificador lo bloquea).
- Wizards de credenciales/OAuth (`rclone config update/reconnect`) se cuelgan esperando un
  navegador: editar el archivo de config directo.
- **Deploy (desde 2026-11-14, por registro)**: `bash deploy-env.sh test` y `bash deploy-env.sh prod -y`.
  La imagen se buildea en la PC (~30 s con caché) y viaja por un **registro privado en el VPS** (contenedor
  `registry`, `127.0.0.1:5000`, datos en `/var/lib/docker-data/registry`) mediante un túnel SSH que abre el
  script: `docker push` sube **solo las capas nuevas** (~6 MB por un cambio de código; Chromium y node_modules ya
  están allá). Etiqueta = commit completo. **Prod usa la misma imagen que test** (si el commit ya está en el
  registro no se buildea): sin build en el servidor. Prod hace **backup automático** antes de migrar (aborta si
  sale chico; guarda los 10 últimos `aberturas_predeploy_*`). Las migraciones corren en paralelo con el `docker pull`;
  el repo del servidor (`git reset --hard <sha>`) queda solo para leer `supabase/migrations`. Composes: test
  `image: aberturas-app:test`, prod `image: aberturas-app:prod` (antes `build: ./aberturas`; copia
  `docker-compose.yml.bak_registry_*`). El `deploy.sh` del servidor quedó desactivado (sale con aviso).
  Migraciones de test con `-U aberturas_test -d aberturas_test` (una que necesite superusuario: a mano como
  `postgres -d aberturas_test`). Guardas: test aborta si apunta a `postgres`/`aberturas-app`. **Prod solo a pedido
  explícito del usuario.** Sentry: el DSN va horneado igual en las dos; el `environment` sale del dominio (`main.tsx`).

## Seguridad de la app (Etapa 2, 2026-11-30)

- **Login**: IP = `x-real-ip` (nginx la pone; `getIp()` de `middleware/rateLimit.ts`). Límite 5/15 min por IP y 10 fallos/15 min por
  email (nunca bloqueo permanente: un atacante no puede dejar afuera a un admin). Hash falso si el email no existe (mismo tiempo).
  bcrypt costo 12; los hashes viejos se re-hashean solos al loguear. JWT HS256 de 12 h; sin `JWT_SECRET` el server no arranca.
- **Sesión verificada contra la base** (`middleware/auth.ts`, caché 30 s): rol y nombre salen de `usuarios`, no del token; usuario
  desactivado → 401 al instante. Al editar un usuario llamar `invalidarCacheUsuario(id)`.
- **2FA opcional (TOTP, `otplib`)**: columnas `usuarios.totp_*` (migración `20261130000001`). Se activa en Configuración →
  "Seguridad de mi cuenta" (QR + 8 códigos de recuperación de un uso); un admin lo quita con `POST /usuarios/:id/2fa/reset`. Sin 2FA
  el login responde igual que siempre. **Nunca hacerlo obligatorio sin avisar**: deja usuarios afuera.
- **Roles en escrituras** (`middleware/roles.ts`, tabla declarativa, montado tras `authMiddleware`): GET siempre; `consulta` solo
  lectura (salvo `POST /agenda/recordar` y `POST /comentarios`; marcar notificaciones le responde OK sin cambiar los flags globales); `vendedor` todo menos empresa, configuración, usuarios,
  backups, DELETE de productos/clientes/proveedores/localidades/transportistas/tablas de catálogo, importar clientes y `POST /stock/ajustar`; admin todo. Un
  endpoint nuevo solo-admin se agrega a esa tabla. `bodyLimit` 60 MB en `/api`.
- **PDF server-side**: todo valor va por `esc()`; Chromium sin JavaScript y sin red (solo `data:`/`file:`). Links públicos sin DNI ni
  email del cliente (`sinDatosPersonales()` en `pub.ts`; el snapshot y su hash no se tocan). PDF de OC con nombre `numero-uuid.pdf`.

## Pagos online con Mercado Pago (apagado hasta tener credenciales)

- Detalle completo y puesta en marcha: `docs/mercadopago.md`. Credenciales SOLO por env (`MP_ACCESS_TOKEN` `TEST-`/`APP_USR-`,
  `MP_WEBHOOK_SECRET`; `MP_API_URL` solo tests). Config en `empresa.mp_*` (Configuración → Mercado Pago, solo admin).
- El monto lo calcula SIEMPRE el servidor (`calcularOpciones`: seña % sobre saldo + cobrado, o saldo); el webhook valida la
  firma y consulta el pago a MP; `procesarPago` es idempotente (`pagos_online.mp_payment_id` único + `FOR UPDATE`) y crea el
  recibo con `crearRecibo` (`lib/recibos.ts`, usable sin usuario). Devolución/contracargo → tarea alta, nunca anula el recibo.

## Stack

- **Frontend**: React 19 + TypeScript + Vite + Tailwind (componentes propios, sin shadcn), React
  Router v7, TanStack Query v5, Zod, Sonner, Recharts, Lucide (sin React Hook Form ni Radix: se
  quitaron en la revisión del 2026-09-25 porque nada los importaba). Alias `@/` →
  `src/`. Cliente HTTP propio `src/lib/api.ts` (no axios): `api.get<T>(path)` devuelve `T`
  directo, sin `.data`; query params con `?${new URLSearchParams(...)}`; token en
  `sessionStorage` (`aberturas_token`) y header `Authorization`.
- **Backend**: Hono v4 sobre Node (`@hono/node-server`), PostgreSQL con `pg` (pool directo, sin
  ORM), JWT + bcryptjs, Zod en todos los bodies (`server/src/lib/schemas.ts`, incl.
  `ProductoSchema`). Un solo proceso sirve `/api/*` y el frontend estático desde `./public/`.
  `/uploads/*` se sirve **sin auth** (imágenes de productos, comprobantes, firmas).
  - **CORS** acotado a `APP_URL` + `FRONTEND_URL` + `ORIGENES_EXTRA` (coma-separados; agregar
    ahí el sitio web si algún día llama a la API) y, fuera de producción, localhost. Nada de la
    app es cross-origin, así que esto no afecta al sistema.
  - **Cabeceras de seguridad** con `hono/secure-headers` (X-Frame-Options SAMEORIGIN, nosniff,
    Referrer-Policy). Sin CSP ni COEP/COOP/CORP a propósito (romperían PDFs inline y las
    imágenes cross-origin al sitio); HSTS lo pone nginx en prod.
  - **Links públicos vencen a los 30 días** del envío (`PUB_LINK_DIAS`; decisión de negocio
    2026-09-17), tanto proformas (`operacion_revisiones.enviada_at`) como remitos
    (`token_acceso_at`). Vencido → 404 y la página pública pide que lo vuelvan a enviar.
    Cada apertura del link se registra (`primera_vista_at`/`ultima_vista_at`/`vistas` en
    revisiones, `link_*` en remitos) y se muestra como "Visto hace X" / "Sin abrir" en
    Presupuestos (fila, modal y revisiones) y Remitos.
  - **Regla de cobertura de ítems** (¿está en pedido? ¿hay stock? ¿es servicio?) vive SOLO en
    `server/src/lib/coverage.ts` (`sqlItemsCubiertos`, `sqlItemsPendientes`,
    `sqlStockCubreTodo`, `sqlItemsEnPedidoInclReposicion` — esta última es la variante del
    panel de ventas que sí cuenta reposiciones). No volver a copiar el SQL en las rutas.
- **Infra**: Dockerfile multi-stage (server-build → frontend-build → final con chromium para
  PDFs). `.dockerignore` excluye `uploads/`, `supabase/`, `docker/`, `tests/` (son volúmenes).
  El stage frontend copia solo lo que Vite necesita (no `COPY . .`). `COPY --from=server-build`
  fuerza orden secuencial — no romperlo (test tiene poca RAM).
- **Migraciones** en `supabase/migrations/YYYYMMDDNNNNNN_descripcion.sql`, cada una termina con
  `INSERT INTO schema_migrations (filename) VALUES ('...') ON CONFLICT DO NOTHING;`.
  `docker/initdb/01_schema.sh` las corre todas en una DB vacía (no tocarlo). Runner:
  `npm run migrate` / `migrate:list` / `migrate:dry`, transacción por migración.
- Números correlativos `PREFIJO-YYYYMM-NNNN` (`REC-`, `R-`, `VT-`, `SC-`/`PC-`/`OC-`/`REC-`
  de compras): **siempre `siguienteNumero(client, tabla, prefijo)`** de
  `server/src/lib/numeracion.ts`, con el client **después del BEGIN** y el INSERT en la misma
  transacción. Toma un advisory lock hasta el COMMIT, así dos altas simultáneas no leen el
  mismo MAX. Usa MAX del sufijo, **nunca `COUNT(*)`** (regenera números borrados). Test de
  concurrencia contra la DB: `DATABASE_URL=… npx vitest run numeracion` en `server/`.
  Los lotes (`LOT-`) todavía calculan su propio MAX en `stock.ts`.
- **PDFs** (`server/src/lib/pdf.ts`): un solo Chromium compartido, un PDF por vez (cola) y
  cierre tras 5 min sin uso. No volver a lanzar un browser por pedido (≈1 s y ≈150 MB cada uno).
- `crypto.randomUUID()` no existe en HTTP (test): usar el fallback con `Math.random`.
- **"Hoy" y el mes de la numeración, siempre en horario Argentina**: `hoyAR()` / `mesAR()`
  (`server/src/lib/fechas.ts`) en el backend y `fechaDiaAR(new Date())` en el frontend. Nunca
  `new Date().toISOString().slice(0, 10)` ni `.split('T')[0]`: es UTC y desde las 21 h da el día
  siguiente (recibos fechados mañana, números con el mes que viene el último día del mes).
- Una ruta `/api/*` inexistente responde 404 JSON (`app.all('/api/*')` en `index.ts`); antes
  caía en el fallback de la SPA y devolvía `index.html` con 200.
- `/pub/*/:token` valida el formato UUID antes de consultar: un link cortado da 404 ("Link
  inválido o expirado"), no 500.
- `PUT /empresa` es **parcial**: solo toca las columnas que vienen en el body (antes pisaba todo;
  guardar el objetivo desde Reportes renombraba la empresa a "Mi Empresa" y borraba el CUIT).
- `index.html` lleva `lang="es" translate="no"`: sin eso Chrome Android traduce, muta el DOM y
  React 19 rompe con `insertBefore` (pantalla "Algo salió mal"). No cambiarlo.

## Estructura

```
src/pages/          una página por sección (Dashboard, CRM, Presupuestos, NuevoPresupuesto,
                    Operaciones (kanban), Remitos, Recibos, NuevoRecibo, NuevoPedido (flujo
                    viejo de OC), compras/ (Compras + 6 pestañas + detalles SC/PC/OC/REC +
                    NuevaSolicitud + ModalRecepcion/Consolidar/Pago + PanelEconomico),
                    ayuda/ (Manuales del sistema — ver sección propia más abajo),
                    VentaRapida, VisitaTecnica, VisitasTecnicas, CargarVisitaTecnica, Clientes,
                    ClienteDetalle, Productos, NuevoProducto, Stock, Proveedores, EstadoCuenta,
                    Reportes, Actividad, Novedades, Configuracion, VistaPublicaPresupuesto,
                    VistaPublicaRemito) + print/ (ImprimirPresupuesto → ProformaDocumento,
                    ImprimirPresupuestoPublico, ImprimirRecibo, ImprimirRemito,
                    ImprimirVisitaTecnica, ImprimirManual, FormularioCliente)
src/components/     Layout/{AppLayout,Sidebar}, NotificationBell, AvisosEmergentes,
                    EntornoBanner, CentroAlertas, AlertaBackups, SectionHero, CompactStatsBar,
                    ComparadorRevisiones, RevisionesEnviadas, VersionesPresupuesto,
                    TarjetaProductoMosaico, catalogo/{ExploradorCatalogo,GridMosaico}, remitos/,
                    oportunidades/, productos/
src/lib/            api.ts, utils.ts, diffProforma.ts, catalogoFiltros.ts, catalogoCascada.ts,
                    atributosPorTipo.ts, apiError.ts
server/src/routes/  una ruta por módulo (ver tabla abajo); pub.ts = público sin auth
server/src/lib/     pdf.ts (PDFs server-side con puppeteer), schemas.ts (Zod), validate.ts, whatsapp.ts,
                    cotizacionDolar.ts, actividad.ts, oportunidades.ts, remitos.ts, compras.ts
                    (numeración SC/PC/OC, estado legacy, totales, autocompletado de ítems)
server/src/scripts/ migrate.ts, add-changelog.ts, optimizar-imagenes.ts
supabase/migrations/ · docker/initdb/ · docs/ · tests/
```

## Rutas frontend (App.tsx)

Públicas (sin `ProtectedRoute`): `/login`, `/p/:token` (proforma), `/p/:token/imprimir` (PDF
de la proforma), `/r/:token` (remito).
Autenticadas: `/dashboard`, `/crm`, `/presupuestos[/nuevo|/:id/editar|/visita-tecnica|/visitas-tecnicas[/:id]]`,
`/ventas/rapida`, `/operaciones[/nueva|/:id]`, `/remitos[/nuevo|/:id/editar]`,
`/compras[?tab=solicitudes|cotizaciones|ordenes&sc=|pc=|oc=]`, `/compras/nueva-solicitud`,
`/compras/solicitudes/:id/editar`, `/compras/oc[/nueva|/:id/editar]` (flujo viejo; `/pedidos*`
redirige acá), `/recibos[/nuevo|/:id/editar]`,
`/ayuda` (índice de manuales) y `/ayuda/:manual`, `/clientes[/nuevo|/importar|/:id|/:id/editar|/:id/estado-cuenta]`, `/estado-cuenta`,
`/productos[/nuevo|/:id]`, `/stock`, `/proveedores[/:id/precios]`, `/reportes`, `/actividad`,
`/novedades`, `/configuracion`, `/devoluciones`. Impresión (sin AppLayout): `/imprimir/{presupuesto,remito,recibo,devolucion}/:id`,
`/imprimir/visita-tecnica?visita_id=`, `/imprimir/formulario-cliente`, `/imprimir/manual/:manual`
(`/imprimir/manual-compras` redirige al nuevo, por los links viejos guardados).

Sidebar: Dashboard · **Comercial** (CRM, Venta rápida, Presupuestos, Visitas de Relevamiento
de Datos, Operaciones, Remitos, Compras, Recibos, Clientes, Estado de Cuenta) · **Catálogo**
(Productos, Existencias, Proveedores) · **Sistema** (Reportes, Actividad, Novedades,
Manuales del sistema, Configuración). Configuración tiene paneles para tipos de abertura, sistemas, colores,
materiales, líneas, tipos de vidrio, categorías, modelos, servicios, formas de pago, empresa,
usuarios, plantillas de WhatsApp y Backups (solo admin).

## Rutas backend (`/api/`)

Montaje en `server/src/index.ts`: `/pub` y `/auth` en `api` **antes** de `apiAuth`
(`authMiddleware`); rate limit 60/min en `/pub/*` y 10/min en `/auth/*` (en memoria, por
proceso). **Hono matchea en orden de registro: rutas específicas siempre antes de `/:id`.**

| Ruta | Notas |
|---|---|
| `/pub/presupuesto/:token` | GET (snapshot de la revisión + `empresa` viva), `/revisiones/:n`, POST `/aprobar` (solo última revisión y hash vigente, si no 409), `/rechazar` (setea `rechazado_online_at` + `notif_leida=false`), `/responder` |
| `/pub/remito/:token` | GET + POST `/confirmar` |
| `/pub/entorno` | sin token: `test`/`produccion`/`local` según `APP_URL` |
| `/auth` | login (`requiere_2fa` + `desafio` si el usuario tiene 2FA) → `/login/2fa`, me, `/2fa/estado|iniciar|activar|desactivar` |
| `/clientes` | `/validar-dni` antes de `/:id`; `/:id/enviar-estado-cuenta-whatsapp` genera PDF |
| `/productos` | CRUD (sin Zod), `/upload-imagen`, `PATCH /:id/toggle`, `/toggle-salon`, `/toggle-web`, `/disponibilidad`, `/renovar-validez-precios` |
| `/operaciones` | `POST /venta-rapida`, `/:id/generar-link`, `/:id/enviar-whatsapp`, `/:id/enviar-email`, `PATCH /:id/resolver-respuesta`, `GET /:id/revisiones[/:n]`, `/:id/versiones`, `/ventas-panel`, `/tablero` — todo antes de `GET /:id` |
| `/catalogo` | tipos-abertura, sistemas, colores, materiales, lineas, vidrios, categorias, modelos, servicios, formas-pago, proveedores, proveedor-precios; `GET /productos` (solo activos) |
| `/notificaciones` | `GET /` (6 fuentes), `PATCH /vista` (una sola: `{tipo,id}`), `PATCH /marcar-leidas` (todas) |
| `/recibos` | `/tablero` antes de `/:id`; `POST /:id/enviar-whatsapp` (PDF server-side) |
| `/pagos-online` | verificación de transferencias informadas (ver sección de pagos arriba); `/a-verificar` y `/operacion/*` antes de `/:id/*` |
| `/remitos` | `/:id/programar-entrega`, `/:id/plantilla-entrega`, `/:id/recordatorio-whatsapp` antes de `/:id` |
| `/devoluciones` | `GET /preparar?remito_id=\|operacion_id=` (qué se puede devolver, máximos, precios, saldo), `GET /`, `GET /:id`, `POST /` (todo o nada; rol consulta 403) |
| `/pedidos` | flujo viejo de OC: `/operaciones-disponibles` antes de `/:id`; `POST /` numera `OC-` y crea la SC implícita; `PATCH /:id/estado` sincroniza `estado_logistica` |
| `/compras` | `/tablero`, `/adjuntos` (upload imagen→webp o PDF a `uploads/compras`), `/solicitudes[/pendientes-desde-operaciones|/items-pendientes|/preparar|/:id|/:id/estado]`, `/cotizaciones[/:id|/:id/pdf|/:id/mensaje|/:id/enviar|/:id/proveedores/:pid/respuesta|/:id/comparativa|/:id/adjudicar|/:id/cerrar]`, `/ordenes[/directa|/consolidar|/:id|/:id/pdf|/:id/mensaje|/:id/enviar|/:id/confirmacion|/:id/estado-logistica|/:id/seguimientos|/:id/recepciones|/:id/documentos|/:id/control-economico|/:id/cierre|/:id/cerrar]`, `/recepciones`, `/incidencias[/:id|/:id/mensaje|/:id/reclamar|/:id/respuesta]`, `/facturas`, `/pagos[/:id/aplicar]` (aplicar un anticipo a una OC: **sin pantalla todavía**), `/notas`, `/cuenta-corriente`, `/proveedores/:id/estado-cuenta[/pdf|/enviar-whatsapp]` — rutas específicas antes de `/:id` |
| `/visitas-tecnicas` | `/upload-imagen` antes de `/:id`; `PATCH /:id/cobrar`, `/sin-cargo`, `/bonificar`, `/costo-externo` |
| `/oportunidades` | `/resumen`, `/plantilla/:id` antes de `/:id`; `PATCH /:id/posponer`, `/:id/estado`, `POST /:id/contactar` |
| `/tareas` | `PATCH /:id/completar` limpia `respuesta_cliente` de la operación vinculada y sincroniza oportunidad/entrega espejo |
| `/stock` | `/lotes` antes de `/:id` |
| otros | `/dashboard` (`/resumen`), `/interacciones`, `/empresa`, `/usuarios`, `/transportistas`, `/estado-cuenta`, `/informes` (`/resumen` por período; **`GET /balance?anio=YYYY`** = Balance anual de Reportes, año + año anterior, 12 meses siempre; definiciones en el comentario de `balanceDeAnio()`, `lib/informes.ts`; manual `balance`), `/crm`, `/configuracion`, `/localidades`, `/backups` (admin), `/comentarios`, `/changelog`, `/actividad` |

## Base de datos

Tablas: `usuarios` (roles `admin|vendedor|consulta`), `empresa` (**siempre `ORDER BY
updated_at DESC LIMIT 1`** — hay más de una fila en prod), `tipos_abertura`, `sistemas`,
`colores`, `materiales`, `lineas`, `vidrios`, `categorias`, `catalogo_modelos`, `proveedores`,
`proveedor_precios`, `catalogo_productos`, `clientes`, `interacciones`, `tareas`, `operaciones`,
`operacion_items`, `operacion_formas_pago`, `operacion_versiones`, `operacion_revisiones`,
`estados_historial`, `stock_lotes`, `stock_movimientos`, `remitos`, `remito_items`, `recibos`,
`recibo_items`, `recibo_pagos`, `compromisos_pago`, `devoluciones`, `devolucion_items`,
`cliente_saldo_favor_movimientos`, `transportistas`, `pedidos` (= OC), `pedido_items`,
`compras_solicitudes`, `compras_solicitud_items`, `compras_cotizaciones`, `compras_cotizacion_items`,
`compras_cotizacion_proveedores`, `compras_cotizacion_respuesta_items`, `compras_seguimientos`,
`compras_recepciones`, `compras_recepcion_items`, `compras_incidencias`, `compras_documentos`,
`compras_facturas`, `proveedor_pagos`, `proveedor_pago_aplicaciones`, `proveedor_notas`,
`proveedor_cc_movimientos`,
`visitas_tecnicas`, `visita_tecnica_items`, `catalogo_servicios`, `oportunidades`,
`mensajes_plantilla`, `changelog_cambios`, `schema_migrations`. Vistas `catalogo_web`
(+ rol `web_catalogo`, ver `docs/catalogo-web.md`) y `proveedor_saldos` (saldo por proveedor =
SUM de `proveedor_cc_movimientos.monto`; **única fuente de la deuda**).

Enums: `app_role`, `tipo_operacion` (`estandar|a_medida_proveedor|fabricacion_propia`),
`estado_operacion` (`presupuesto|enviado|aprobado|en_produccion|listo|instalado|entregado|cancelado`;
`rechazado` también existe como valor).

**"Vendido" tiene UNA definición**: `ESTADOS_VENDIDOS` / `SQL_ESTADOS_VENDIDOS` en `server/src/lib/informes.ts`
(`aprobado|en_produccion|listo|instalado|entregado`; `rechazado` y `cancelado` NO). Informes, dashboard y balance la usan;
no volver a escribir `estado NOT IN ('presupuesto','enviado','cancelado')` (contaba los rechazados como ventas).

**`operaciones`** — campos clave: `estado`, `forma_pago` (texto libre), `forma_envio`
(`retiro_local|envio_bonificado|envio_destino|envio_empresa`), `costo_envio`, `token_acceso`
(espejo del token de la última revisión), `aprobado_online_at`, `rechazado_online_at`,
`respuesta_cliente` (`mas_tiempo|consulta|llamada|modificar`) + `respuesta_cliente_at`,
`notif_leida`, `motivo_rechazo`, `comentario_rechazo`, `es_venta_rapida`, `fecha_validez`.
`respuesta_cliente_detalle` no es columna: subquery a la última `interaccion` tipo
`respuesta_proforma`.

**`operacion_items`** — `precio_total`, `tipo_abertura_nombre`, `sistema_nombre`, `atributos`
**no son columnas**: calcular `precio_unitario*cantidad + CASE WHEN incluye_instalacion THEN
precio_instalacion*cantidad ELSE 0 END`, JOIN a `tipos_abertura`/`sistemas`, y `atributos`
viene de `catalogo_productos` (JOIN por `producto_id`). `tipo_item`: `estandar` (con
`producto_id`) | `a_medida` (medidas a mano, `calculo_url` como imagen ilustrativa) |
`servicio` (opcional `servicio_id`). **Los servicios nunca requieren pedido al proveedor**
(excluidos en `STOCK_CUBRE_TODO`, `items_cubiertos`, `/operaciones-disponibles`). Miniatura de
ítem en proformas: `producto_imagen_url || calculo_url`.

**`catalogo_productos`** — mezcla datos públicos con críticos (`costo_base`, `margen_venta`,
`margen_tipo`, `precio_manual`, `proveedor_id`, `proveedor_sku`, `codigo`, `stock_*`). Flags:
`activo` (no discontinuado, DEFAULT true), `en_salon` (exhibido con stock verificado; backend
rechaza `true` con `stock_actual < 1` y lo auto-limpia al llegar a 0), `publicado_web` (opt-in
al catálogo del sitio, DEFAULT false, exige imagen) + `nombre_web`. `atributos` JSONB por
familia (puerta / ventana / puerta-balcón / mosquitera, detectada por nombre); `imagenes[]`
(la [0] es la principal, `imagen_url` la espeja), `promocion` JSONB, `etiqueta`
(`mas_vendido|recomendado|nuevo`), `material`/`vidrio`/`color` texto libre alimentado por las
tablas de catálogo (sin FK), `linea_id` (FK). **Stock = funciones SQL `stock_fisico(p)`, `stock_reservado(p, excluir_op)`,
`stock_disponible(p, excluir_op)`** (migración `20261115000004`): físico = `stock_inicial` + movimientos **menos los `reserva`**;
nunca volver a escribir `stock_inicial + SUM(...)` a mano. `stock_actual` en las respuestas = físico (+ `stock_reservado` /
`stock_disponible` en `/productos` y `/stock`); para VENDER se usa el disponible (venta rápida, `faltantesDeStock` con la
reserva propia excluida, coverage, `_prod_stock` del presupuesto); `en_salon` y alertas de mínimo miran el físico.
Contexto real: solo lo `en_salon` tiene stock confiable, el resto está en 0 desde un ajuste
masivo (2026-07).

**Fechas**: `pg` devuelve columnas `DATE` como `Date` → serializan `"YYYY-MM-DDT03:00:00.000Z"`.
Formatear siempre con `new Date(iso.slice(0,10)+'T12:00:00')`; nunca `String(d).slice(0,10)`
ni `new Date(iso)` directo.

## Circuito comercial

**Presupuesto** (`operaciones`). Estado de cobro calculado (`sin_cobrar|seña|cobrado`) en
`GET /operaciones/ventas-panel` y `GET /:id`; `cobrado_total = SUM(recibos.monto_total)
emitidos`. Cada edición (`PUT`, solo si no está aprobado) guarda el estado **anterior** en
`operacion_versiones` (auditoría interna, con costos). Cada **envío** (link/WhatsApp/email)
congela una **revisión** en `operacion_revisiones` con token propio y snapshot **sin costos**
(`proforma_snapshot()`/`proforma_hash()` en SQL); se reutiliza si el contenido no cambió,
`rechazado` + reenvío fuerza revisión nueva y vuelve el estado a `enviado`. El cliente solo
puede aprobar/rechazar/responder la última revisión y solo si coincide con el estado vivo (409
si no). Links viejos siguen abiertos con aviso de "hay una más nueva" y comparador
(`src/lib/diffProforma.ts`). PDF de cualquier revisión: `/imprimir/presupuesto/:id?revision=N`.
**Deshacer una aprobación** (`POST /operaciones/:id/desaprobar`, botón "Deshacer aprobación"
en el modal, 2026-09-24): vuelve a `enviado` si ya se había compartido o `presupuesto` si no,
y limpia `aprobado_online_at` (si no se limpia, la fila sigue mostrando "Aprobado online" con
un estado que ya no es `aprobado` — el bug que motivó separar esto de `PATCH /:id/estado`, que
hace un `UPDATE` plano). Bloqueado con 409 si ya hay recibo emitido, pedido activo o remito no
cancelado sobre la operación — a partir de ahí es una cancelación con pasos propios (nota de
crédito, devolución de stock), no un simple deshacer.
**Anular un presupuesto** (`POST /operaciones/:id/anular {motivo, detalle}`, 2026-11-14): estado `cancelado` (la UI dice
"Anulado") + `anulado_at/por`, `anulacion_motivo` (lista cerrada, `src/lib/anulacion.ts` ↔ `AnularOperacionSchema`),
`anulacion_detalle` (obligatorio con `otro`) y `anulado_desde`. 409 con facturas, recibos del cliente, pedidos activos o
remitos vigentes (el recibo de una visita acreditada no bloquea: se desacredita y la visita vuelve a `relevada` sin presupuesto).
Libera reservas, descarta el post venta y completa las tareas pendientes. Un anulado no se edita, comparte ni cambia de estado
(`estaAnulado()` en PUT, share y `PATCH /estado`). Rol consulta: 403. Test `anularPresupuesto.db.test.ts`.
La proforma numera como `PRO-` (reemplazo visual de `OP-`). Si la visita de relevamiento
vinculada quedó `sin_cargo`, la proforma lo aclara como bonificada. Si quedó `cobrada` o `bonificada`, la proforma
la descuenta como renglón bajo el total (`proforma-visita`) con lo que queda a pagar; el pago de la visita se
acredita con `POST /visitas-tecnicas/:id/bonificar`, nunca como descuento manual del recibo.

**Respuesta intermedia** del link (`POST /pub/.../responder`): no cambia `estado`, guarda
`respuesta_cliente`, crea `interaccion` + `tarea` de seguimiento. Se limpia al reenviar, al
completar la tarea (`PATCH /tareas/:id/completar`) o con `PATCH /operaciones/:id/resolver-respuesta`.
Tab "Seguimiento" en Presupuestos.

**Para recuperar** (tab de Presupuestos, `?tab=recuperar[&segmento=x]`): `GET /operaciones/para-recuperar`
(`lib/recuperar.ts`; `?resumen=1` solo el resumen). Ventana 365 días, excluye `SQL_ESTADOS_VENDIDOS`, venta rápida,
anulados y cambios. Cada presupuesto en UN segmento (prioridad `con_interes` > `sin_respuesta` > `vencidos` > `rechazados` >
`sin_enviar`); los días de envío/contacto son POR OPERACIÓN (`operacion_revisiones.enviada_at`/`enviado_wa_at`,
`interacciones.operacion_id`). `GET /:id/recontactar/mensaje` y `POST /:id/recontactar` mandan WhatsApp con las plantillas
editables `presupuesto_seguimiento` (con `{{link}}`, solo si la proforma está abierta y su revisión es vigente) y
`presupuesto_seguimiento_vencido` (sin link) y registran interacción con `operacion_id`. `en_riesgo_total` de ventas-panel
cuenta cada presupuesto vencido o sin respuesta una sola vez.

**Recibos** — solo sobre operaciones `aprobado`. `total` (toma el saldo) o `parcial` (monto a
mano); **sin preselección**: el formulario obliga a elegir (antes "total" venía marcado y los
recibos salían por el saldo completo por olvido). Enviar por WhatsApp = siempre
`POST /recibos/:id/enviar-whatsapp` (PDF adjunto): desde el diálogo al crear, desde el modal
de detalle y desde la lista — nunca `/clientes/:id/enviar-mensaje-whatsapp` (texto solo). **Medios combinados**: filas en `recibo_pagos` solo cuando hay ≥2 medios (deben sumar
`monto_total`, 422 si no); `recibos.forma_pago` queda `"Pago combinado"`; los informes de caja
leen la vista `recibo_pagos_efectivos`, nunca `forma_pago`. En parcial + combinado el total ES
la suma de los medios. Bonificación: `descuento_pct` sobre productos (no instalación ni
envío); `monto_lista - monto_descuento = monto_total`. **Saldo real = precio_total -
cobrado - total_descuentos** (la bonificación no es deuda). Parcial genera `compromisos_pago`
(se auto-cierran en `cerrarCompromisosSiSaldado`). El PDF del recibo no lista productos: solo
"Detalle de proforma PRO-xxxxx — Rev. N". Concepto sugerido usa `PRO-` y, en parcial, incluye saldo y compromiso. **Comprobantes**: `recibos.comprobantes` JSONB (array de URLs, varios por recibo — uno por cada pago combinado); `comprobante_url` espeja el `[0]`, como `imagenes`/`imagen_url` en productos.

**Remitos** — `borrador → emitido` (descuenta stock: `egreso_remito`) `→ entregado |
cancelado` (revierte con `devolucion`). Link público para confirmar recepción
(`recepcion_estado: conforme|con_observaciones|no_conforme`). Programación de entrega
(`fecha/hora_entrega_est`, tarea espejo `tipo_accion='entrega'`, recordatorios día antes /
hora antes evaluados en cada poll, `recordatorio_*_visto` se resetea al reprogramar; también al
cambiar la fecha en `PUT`). Entregas parciales soportadas. Solo se edita en `borrador`; la cantidad
se valida contra el presupuesto (`validarNoSobreEntrega`) y la operación tiene que ser del cliente.
**Stock al entregar** (2026-11-12, caso Morel): `faltantesDeStock()` en `lib/remitos.ts` es el único
cálculo (stock + reserva de la propia operación). `POST /remitos/verificar-stock` lo usa NuevoRemito
para avisar al armar el remito y ofrecer "Cargar ingreso" (`POST /stock/ajustar`). Al emitir/entregar
sin stock responde 422 `{codigo:'stock_insuficiente', faltantes}`; con `forzar_sin_stock: true`
("Entregar igual" en `EntregaEnSitio`, confirm en ModalEstado) emite igual, el stock queda negativo
y crea una tarea interna `prioridad='alta'` "MUY IMPORTANTE · Revisar stock de…" por producto. La
entrega nunca se traba por un error de carga.

**Devoluciones** (`DEV-`, `server/src/lib/devoluciones.ts`, plan en `~/.claude/plans`): un comprobante
nuevo que **no modifica** remito, recibo ni operación (cuenta contra-documentos). Se devuelve de
líneas de remitos emitidos/entregados (`remito_items`), por ítem y cantidad (tope = entregado − ya
devuelto, 409). Por ítem: `destino='stock'` (movimiento `devolucion_cliente` +) o `'no_reingresa'`
(NO mueve stock: la mercadería ya salió; queda como pérdida con motivo en `devolucion_items`). A medida:
solo admin y siempre no reingresa; servicios no se devuelven. **Valor** = precio × (1 − bonificación /
`precio_total`) por unidad; primero baja la deuda de la operación (`aplicado_a_saldo`), el resto es
plata que ya había puesto → saldo a favor (`credito_monto`), nunca más que lo cobrado. El navegador
solo manda ítems y cantidades: el servidor recalcula todo (`calcularDevolucion`; copia para la vista
previa en `src/lib/devolucion.ts`, con tests de los mismos casos — si cambia una, cambiar la otra).
- **Saldo de una operación = vista `operacion_cobranza`** (cobrado, descuentos, `devuelto_a_saldo`,
  saldo): única definición; no volver a copiar `precio_total − cobrado − descuentos`. `GET /operaciones/:id`
  devuelve `saldo` y `devuelto_a_saldo`.
- **Una operación pasa a `entregado` solo con su remito entregado**: `PATCH /operaciones/:id/estado` responde 409
  sin él, porque el remito es lo que descuenta stock, guarda quién recibió y agenda el post venta.
- **El descuento de un recibo se valida en el servidor** (`validarDescuentoDelRecibo` en `lib/recibos.ts`, 2026-12-18): con
  `forma_pago_alternativa_id` la alternativa debe ser de esa operación (409) y el descuento no puede pasar de su % sobre los productos ya
  bonificados (409 "El descuento no coincide con la forma de pago elegida"), **acumulado por operación**: se resta lo ya descontado por forma de pago en recibos emitidos de esa operación (409 "ya se aplicó en otro recibo"; `crearRecibo` bloquea la operación con `FOR UPDATE`; anular libera el cupo); sin alternativa, un descuento manual (por encima de la
  bonificación del presupuesto) solo lo aplica un admin (403; el admin no tiene tope). `crearRecibo` recibe `opts.userRol`; sin rol (webhook MP) no hay descuentos manuales.
- **Editar un recibo conserva su descuento** (`PUT /recibos/:id` ignora `monto_descuento`, `descuento_pct` y la bonificación que
  mande el navegador y recalcula `monto_lista`). Para cambiarlos: anular y emitir otro. Subir el importe por encima del saldo responde 409.
- **Bonificación del presupuesto** (opcional, % o monto fijo, `operaciones.bonificacion_*`): `precio_total` sigue
  siendo el precio de LISTA; la bonificación se calcula solo sobre productos (sin instalación ni envío), la fija
  el servidor (`lib/bonificacion.ts` → `guardarBonificacion`, espejo en `src/lib/bonificacion.ts`) y sale en la
  proforma (impresa y link público) y en el recibo. `operacion_cobranza.descuentos` = descuentos de recibos +
  `operacion_bonif_pendiente()` (la parte no tomada aún por un recibo), así el saldo ya viene bonificado desde
  el presupuesto. El recibo la trae precargada y la toma con `bonificacion_presupuesto_monto` (el resto de su
  descuento es el de la forma de pago); si quien cobra la cambia, `tomarBonificacionEnRecibo` actualiza la
  operación y deja Actividad. Cualquier SQL que sume `recibos.monto_descuento` por su cuenta debe sumar también
  `operacion_bonif_pendiente(o.id)`. La bonificación entra al hash de la proforma solo si existe.
- **Saldo a favor del cliente** = libro `cliente_saldo_favor_movimientos` (monto con signo; vista
  `cliente_saldo_favor`), escrito SOLO por `asentarSaldoFavor()` (`lib/saldoFavor.ts`), espejo de
  `proveedor_cc_movimientos`. Lo crea la devolución (`credito_devolucion`) y se **gasta como medio de pago**
  «Saldo a favor» (`FORMA_PAGO_SALDO_FAVOR`, nombre reservado): `POST /recibos` bloquea al cliente, valida
  que alcance (409) y asienta `consumo_recibo`; anular el recibo devuelve el crédito (`anulacion`, una vez);
  un recibo pagado con saldo a favor **no se edita** (409). **No es caja**: la vista `recibo_pagos_efectivos`
  trae `es_saldo_favor` y los informes (cobrado, métodos de pago, tablero de recibos) lo excluyen y lo
  muestran aparte (`kpis.saldo_favor_aplicado`). `GET /clientes/:id/saldo-favor` da saldo y movimientos.
- **Reintegros** (`REI-`, `lib/reintegros.ts`, tabla `reintegros`): dinero que sale de caja hacia el cliente. Dos
  orígenes: el excedente de una devolución (`POST /devoluciones` con `reintegro:{monto, forma_pago}`: a favor, en
  dinero o repartido; solo lo que queda a favor entra al libro) o un saldo a favor ya acreditado
  (`POST /clientes/:id/saldo-favor/reintegrar`, valida que alcance y asienta `reintegro`). Formas: Efectivo /
  Transferencia / Otro. **Lo pueden hacer admin y vendedor** (consulta no); `POST /reintegros/:id/anular` es solo
  admin y el dinero vuelve a quedar a favor del cliente (y se corrige el reparto de la devolución). Cada reintegro
  **avisa a los administradores** (fuente `reintegro` de `/notificaciones`, solo se lista a admin; `reintegros.notif_leida`;
  "marcar leídas" de un no-admin no lo toca; el cartel emergente no se le muestra a quien lo hizo, la campanita sí).
  Informes: `kpis.reintegros_periodo`, `reintegros_por_metodo` y `caja_neta = cobrado − reintegros` (Reportes, bajo
  Métodos de pago). Comprobante imprimible del reintegro: `/imprimir/reintegro/:id` (`GET /reintegros/:id`; el cliente firma
  que recibió el dinero; botón en la lista, en el cierre del asistente y en el aviso al devolver un saldo).
- **Cambio** (`lib/cambios.ts`, `POST /devoluciones` con `cambio:{items, pago_diferencia}`): la devolución y la venta del
  producto nuevo son UNA transacción. El producto nuevo es una **operación aparte** (`es_cambio`, `devolucion_origen_id`,
  entregada en el momento con su remito y egreso de stock; la original no se toca). Con E = lo que sobra de la devolución y
  T = total nuevo: **U = min(E, T)** se paga con ese crédito (recibo «Saldo a favor», no es caja), **T − U** lo paga el cliente
  con un recibo del medio elegido (o queda pendiente de cobro), **E − U** sobra → a favor o reintegro (solo ese sobrante
  se puede devolver en dinero). Sin stock del producto nuevo no se registra nada (ni la devolución). Los precios los manda
  el navegador como en la venta rápida. `lib/ventaRapida.ts` comparte con la venta rápida el bloqueo/validación de stock
  (`bloquearYValidarStock`) y el remito de mostrador (`entregarDeMostrador`). Anulación de devoluciones, nota de crédito e
  informes netos: ver más abajo.
- **Dónde se inicia** una devolución: detalle del remito, presupuesto entregado/instalado, sección Devoluciones y **ficha del cliente**
  (menú ⋮ → "Registrar devolución"). `ElegirRemito` (`components/devoluciones/`) lista remitos emitidos/entregados con algo
  para devolver vía `GET /devoluciones/remitos-devolvibles?cliente_id=&q=` (busca en el servidor por remito, cliente, presupuesto
  o producto; antes usaba el tablero de remitos, que trae solo los últimos 300).
- **Anular una devolución** (`POST /devoluciones/:id/anular`, solo admin, motivo): revierte el stock (`devolucion_cliente` −)
  y quita el saldo a favor (`anulacion`); la deuda de la operación vuelve sola (`operacion_cobranza` solo cuenta devoluciones
  emitidas). **409 con el motivo** si: fue un cambio (el producto nuevo ya se entregó: se devuelve ese producto), hay un
  reintegro vigente (anularlo antes), el crédito ya se usó en un recibo, el cliente ya retiró parte del saldo, o lo que volvió
  a stock ya se vendió (quedaría negativo). Lo anulado vuelve a poder devolverse. Los compromisos de pago que la devolución
  había cerrado (`devoluciones.compromisos_cerrados`, lo devuelve `cerrarCompromisosSiSaldado`) se **reabren** si la operación
  vuelve a tener deuda.
- **Nota de crédito**: una devolución con ítems facturados (`facturadoPorItem`) queda `requiere_nc`; `nc_pendiente` (calculado,
  `NC_PENDIENTE` en `routes/devoluciones.ts`) deja de serlo cuando hay una NC autorizada de esa operación posterior a la
  devolución. `GET /devoluciones/:id/facturas` da las facturas a las que acreditar; el detalle ofrece un botón por factura
  (`/facturacion/nueva?factura_id=`). **Nunca se emite sola**; sin facturas (o con la facturación apagada) no aparece.
- **Aviso al admin de devoluciones**: fuente `devolucion` de `/notificaciones` (solo admin; solo las que registra un NO admin;
  `devoluciones.notif_leida`; el cartel no se le muestra a quien la hizo). Igual que reintegros.
- **Informes**: `kpis.devoluciones_periodo`, `ventas_netas` (= ventas − devoluciones), `perdidas_costo_periodo` /
  `perdidas_unidades_periodo` (ítems `no_reingresa` × `costo_base`); el dashboard devuelve `monto_mes` y `ventas_hoy` NETOS de
  devoluciones y `devoluciones_mes`. Manual: `src/pages/ayuda/manualDevoluciones.ts` (+ tema `devoluciones` del HelpDrawer).
- Stock: `devolucion_cliente` es el tipo de lo que vuelve de un cliente; el viejo `devolucion` se usa con 3
  sentidos (cancelar remito +, cancelar OC −, egreso manual −) y no se toca.
- **Reservas (2026-11-14, "lo que no tiene seña no está reservado")**: un presupuesto/aprobado SIN pago no reserva (la aprobación
  online ya no reserva). `sincronizarReserva()` (`lib/reservas.ts`) deja la reserva = lo que falta entregar (ítems estándar −
  remitos emitidos/entregados) hasta lo disponible, si hay un recibo del cliente emitido (el de una visita acreditada no cuenta);
  si no, cero. Se llama al crear y anular recibos y al emitir/cancelar remitos; `POST /recibos` devuelve `reserva {reservado,
  sin_stock}` (NuevoRecibo avisa lo que hay que pedir). Mantiene una tarea "Reserva de stock de OP-x: ¿entregar o liberar?"
  a 30 días. `liberarReservas()` la suelta entera (anular, rechazar, cancelar, deshacer aprobación, `POST /operaciones/:id/liberar-reserva`,
  `PanelReserva` en el detalle). Test `reservaPorPago.db.test.ts`.

**Pedidos a proveedor** — contra-reembolso: `costo_envio` va al transporte, `monto_total =
items + costo_envio`. Coverage stock-aware (`items_cubiertos`): un ítem está cubierto si tiene
`pedido_item` no-reposición en pedido no cancelado **o** hay stock ≥ cantidad. `es_reposicion`
= pedir igual habiendo stock (no cuenta en coverage). `es_stock_propio` = pedido sin cliente
(`operacion_id=NULL`). Al marcar `recibido` y no quedar pedidos activos → `operaciones.estado='listo'`.
Operación 100% en stock (`STOCK_CUBRE_TODO`) va directo a "Lista p/ entregar" sin pedido.

**Compras (módulo completo, 2026-09-23)** — `docs/compras-plan.md`. La **OC es la tabla
`pedidos` extendida** (las nuevas se numeran `OC-`, las viejas `PED-` quedan intactas):
`estado` legacy lo escribe SOLO `sincronizarEstadoLegacy()` (`lib/compras.ts`) a partir de
`estado_logistica`; el flujo viejo (`PATCH /pedidos/:id/estado`) hace la inversa.
`monto_total` es espejo de `total` y `costo_unitario` de `precio_unitario_neto` (los PED-
históricos tienen `iva_pct = 0`).

Circuito: **SC** (`compras_solicitudes`, ficha técnica autocompletada con `armarItemDesde()`)
→ **PC** opcional (comparativa por **total final** = neto − desc + IVA + flete) → **OC**
(`crearOrden()`: directa, adjudicada o consolidada de varios clientes; flete prorrateado al
leer) → **seguimiento** (`compras_seguimientos`, `TRANSICIONES_LOGISTICA`, demora automática)
→ **recepción por ítem** → **reclamos** → **factura, pago y cierre**.

**Recepción — regla central**: `crearRecepcion()` es el **único camino de ingreso a stock**
(lo usan `/compras/ordenes/:id/recepciones` y el flujo viejo). Ingresa **solo la cantidad
conforme**; `stock_movimientos.cantidad` es INT, así que una cantidad decimal en un ítem con
`producto_id` se rechaza con 422 en vez de redondear. `recalcularRecepcionOC()` decide
`recibida` vs `recibida_parcial` contando como saldado lo que cubre un **reclamo cerrado**.
Cancelar una OC recibida devuelve el stock (`revertirStockDeRecepciones`).

**Configurador de aberturas a medida (2026-10-27)**: la ficha de un ítem `abertura_medida` sale de
`lib/configuradorAbertura.ts` (reglas por tipo/tipología, `normalizarFicha`, `detalleFicha`, `diferenciasFicha`) y el esquema de
`lib/esquemaAbertura.ts` (SVG en texto). **Los dos archivos existen idénticos en `src/lib/` y `server/src/lib/`** (test
`configurador-espejo`): si se cambia uno, copiar sobre el otro. Fichas nuevas = `especificaciones.esquema_version: 1`, con claves
viejas derivadas (`apertura`, `vidrio`, `hojas`, `herrajes`, `mosquitero`, `premarco`) para los lectores anteriores. PDF de PC/OC:
`fichaCompraPDF` + `leerAnexosPDF` (planos PDF adjuntos al envío, tope 10 MB). **Versiones**: `compras_solicitud_items.version /
item_origen_id / reemplazado_por_id`; la PC guarda la foto (`compras_cotizacion_items.*_snapshot`) y la OC adjudicada sale de esa
foto; una OC no lleva dos versiones del mismo ítem; con versiones la SC no se edita entera (`POST …/items/:itemId/nueva-version`).
Análisis: `GET /compras/analisis/aberturas?agrupar=` (pestaña Análisis).

**Plata (etapa 3)**: `proveedor_cc_movimientos` es el libro mayor y **la única fuente del
saldo** (vista `proveedor_saldos`); lo escribe SOLO `asentarMovimiento()` en `lib/compras.ts`
— ninguna ruta inserta ahí. Convención: **monto positivo aumenta lo que debemos**, negativo lo
reduce (pago, crédito, anticipo se guardan siempre en negativo). `proveedores.deuda_actual`
**ya no se escribe ni se lee** (queda como respaldo; la migración creó un asiento
`saldo_inicial` por proveedor y el control fue `0 descuadres / 59 proveedores`). Para
re-verificarlo:
`SELECT count(*) FILTER (WHERE abs(s.saldo - p.deuda_actual) > 0.001) FROM proveedores p JOIN proveedor_saldos s ON s.proveedor_id = p.id;`
(sirve solo hasta el primer movimiento nuevo, obviamente).
La compra se asienta al **cargar la factura**, o al recibir si el proveedor tiene
`factura_al_recibir`. Una factura cuyo total no coincide con el de la OC **exige**
`diferencia_motivo` (422). Un pago puede repartirse entre varias OC
(`proveedor_pago_aplicaciones`) y el remanente queda como anticipo aplicable después.
`recalcularEstadoFinanzas()` y `recalcularEstadoDocs()` mantienen las franjas; `registrarDoc()`
refleja en `compras_documentos` (idempotente por `pedido_id + url`) el PDF de la OC al
enviarla, el remito al recibir, las fotos de reclamos, la factura y los comprobantes de pago.
`actualizarCierreTotal()` pone/saca el sello **"cerrada totalmente"** solo cuando no queda nada
pendiente (mercadería, reclamos, control, factura, saldo y documentos).

**Documentación de usuario**: el manual completo (ver "Manuales del sistema") y el **resumen
corto** del panel lateral en `HelpDrawer.tsx`, tema `compras`, para consultar mientras se
trabaja. Si se cambia una pantalla del módulo hay que tocar las dos.

Precios neto + IVA % por línea, IVA ∈ {0, 10.5, 21, 27}. `POST /pedidos` (flujo viejo) sigue
funcionando y crea la SC implícita `con_oc`. PDFs con `generarPDFCompra()` y
`generarPDFEstadoCuentaProveedor()` (`renderPDF()` compartido); envío con `enviarWhatsappPdf()`
/ `enviarImagenWhatsapp()` / `sendCompra()` / `sendReclamo()`; plantillas `compra_cotizacion`,
`compra_orden`, `compra_reclamo`. Frontend en `src/pages/compras/` (`tipos.ts` + `ui.tsx`
compartidos; modales por query param `?sc=|pc=|oc=|rec=`).

**Visitas de relevamiento** — `VT-YYYYMM-NNNN`, `pendiente → relevada → convertida |
cancelada`. Al crear se elige cobrar o no: `cobro_estado` `cobrada` (recibo emitido) |
`sin_cargo` | `pendiente` (solo tras anular el recibo) | `bonificada` (el recibo se acreditó al
presupuesto como pago a cuenta). Ítems en **milímetros**; se convierten a metros (÷1000) solo
al "Avanzar a presupuesto" (`navigate` con `state`). Al guardar el presupuesto queda `convertida`.

**Venta rápida** (`POST /operaciones/venta-rapida`) — mostrador, galería con stock.

**Oportunidades futuras** — intención postergada; tarea espejo `tipo_accion='oportunidad'`
sincronizada en ambos sentidos (`server/src/lib/oportunidades.ts`). Sin cron: la agenda ya
filtra por vencimiento. Entradas: ficha de cliente, presupuesto rechazado/vencido, CRM, y
"necesito más tiempo" del link público.

## Revisión integral de precios (`/productos/precios`)

- Motor en `server/src/lib/precios.ts` (`analizarProducto`, puro, tests en `precios.test.ts`):
  costo de reposición = máx(costo cargado, lista vigente del proveedor, última compra posterior
  a la actualización y "razonable" 0,5×–2×). Precio sugerido = máx(costo rep. × (1 + recargo de
  referencia), precio × variación del dólar blue); **recargo de referencia = el mayor entre el
  actual y el objetivo** (nunca baja el precio). Estados: actualizar (≥ umbral, default 3 %) /
  renovar / al día / sin datos. IPC solo informativo. Parámetros en `precios_config`.
- Endpoints: `GET /productos/revision-precios`, `POST …/previsualizar` y `…/aplicar` (transacción
  + historial), `PUT …/config` (admin), `GET /productos/:id/historial-precios`; lista por
  proveedor `POST /catalogo/proveedor-precios/analizar-lista` y `…/aplicar-lista` (solo toca
  productos de ESE proveedor; SKU por enlace en `proveedor_precios.producto_id` o
  `catalogo_productos.proveedor_sku`; enlaces manuales).
- `producto_precio_historial` se escribe desde la ficha (PUT), renovar validez, la revisión, la
  lista por proveedor y `aplicar-actualizacion` (que ahora renueva `precio_actualizado_at`).
- **Listas subidas** (`listas_precios_importadas` + `lista_precio_import_items`, `routes/listasPrecios.ts` en `/api/listas-precios`):
  `aplicar-lista` guarda la cabecera y una fila por producto (valor leído, costo/precio antes y después) y enlaza el
  historial con `producto_precio_historial.lista_id`. Las subidas anteriores (lista_id NULL, origen `lista_proveedor`) se
  **reconstruyen** del historial agrupando por proveedor + fecha + detalle. `POST /:id/revertir` (solo admin) devuelve costo y precio
  a "antes" solo en los productos que siguen con lo que puso la lista (origen `reversion`, no toca la validez). `motivoCambioRaro()`
  (`lib/precios.ts`) marca la fila "revisar" y la saca de la preselección; la lista del proveedor solo cuenta para el costo de
  reposición si está entre 1/3 y 3× el costo cargado. Validez del precio: un solo cálculo, `src/lib/validezPrecio.ts`
  (días de `precios_config` vía `GET /productos/config-validez`); cualquier cambio de costo/precio renueva `precio_actualizado_at`.
- **Planilla Excel por proveedor**: `GET /productos/planilla-precios?proveedor_id=` da las filas y el navegador arma el `.xlsx`
  (`src/lib/planillaPrecios.ts`, `write-excel-file/universal`; botón en Productos y en la pestaña Lista del proveedor). La columna
  "ID (no modificar)" es el id del producto: `leerPlanilla()` reconoce el archivo por esa columna + "Nuevo precio de lista (costo)"
  y `analizar-lista` acepta `por_producto` (sin códigos que enlazar). Se aplica con `aplicar-lista` (origen `planilla`), que además crea
  el renglón de `proveedor_precios` con código propio `INT-…` a los productos que no tenían.
- **Fórmula de precio** (pestaña "Por fórmula", `TabFormula.tsx`; tabla `formulas_precio`):
  precio = costo ÷ divisor × (1 + recargo) + costo × adicional → `redondearTerminacion` (paso
  1000, termina en 900). Solo `tipo='estandar'` sin `precio_manual`; gana la más específica
  (`elegirFormula`: familia+proveedor > familia > proveedor > general; la general no se borra).
  Es **sugerencia**: se aplica con criterio `{tipo:'formula', base}` en previsualizar/aplicar.
  Nunca baja un precio sin marca explícita (el asistente pide confirmar las bajas).
  `posibleErrorCarga` (precio < 1,2× o > 4× costo, o costo ≤ $10) bloquea la fórmula. Las
  funciones puras están duplicadas en `src/lib/formulaPrecio.ts` (cálculo en vivo al editar).
- Dólar blue diario sin huecos + IPC: `server/src/lib/indices.ts` (arranque + cada 6 h,
  api.argentinadatos.com). Listas en Excel/CSV: `src/lib/listaPrecios.ts` (`read-excel-file`,
  importes "1.234,56").

## Post venta (`/postventa`)

- `postventa_seguimientos` (uno vigente por operación, índice único parcial): lo crea `crearSeguimientoPorEntrega()`
  (`lib/postventa.ts`) desde `aplicarTransicionRemito` (al pasar a entregado) y desde la venta rápida con retiro inmediato,
  dentro de un SAVEPOINT (nunca rompe la entrega). No se crea si el cliente no tiene teléfono. `fecha_contacto` = entrega +
  `empresa.postventa_dias` (3). Tarea espejo `tipo_accion='postventa'` (se completa al enviar, descartar o responder;
  completarla desde la Agenda cuenta como contacto hecho). Cancelar/rechazar la operación lo descarta
  (`descartarSeguimientoDeOperacion`, en `PATCH /operaciones/:id/estado`).
- **No manda nada solo** (sin cron): `GET /:id/mensaje` arma el texto con la plantilla `postventa_satisfaccion`
  (`{{nombre}} {{productos}} {{empresa}} {{link}}`; si falta `{{link}}` se agrega) y `POST /:id/enviar` exige que el mensaje
  lleve el link `/e/:token`, manda por `enviarWhatsapp`, anota la `interaccion` y cierra la tarea. Rol consulta: 403.
- Encuesta pública `GET|POST /pub/encuesta/:token` (página `/e/:token`, `VistaPublicaEncuesta`): solo si ya se envió, vale
  `PUB_LINK_DIAS` desde `enviado_at`, tres notas 1-5 + comentario, una sola respuesta (el UPDATE condicionado a `estado='enviado'`).
  Nota ≤ 2 → fuente `postventa_insatisfecho` de `/notificaciones` (todos los roles; `notif_leida`). Carga manual:
  `POST /:id/respuesta-manual`. Manual: `manualPostventa.ts` (+ tema `postventa` del HelpDrawer).
- **Garantías y servicios técnicos** (`/postventa/servicios[/:id]`, API `/api/servicios-tecnicos`, `lib/serviciosTecnicos.ts`;
  tablas `servicios_tecnicos` (`ST-`) y `servicio_intervenciones`): ficha por reclamo (garantía / reparación / mantenimiento)
  vinculada si existe a `remito_item_id` → operación, ítem y producto. Estados `pendiente_coordinar → visita_programada →
  en_proceso → pendiente_repuesto → finalizado | cancelado`. Responsable = usuario o nombre libre (`GET /usuarios/activos`).
  Tarea espejo `tipo_accion='servicio'` (`sincronizarTareaServicio`): reprogramar desde la Agenda mueve la visita;
  completarla pasa a en proceso; al cargar una visita la tarea queda hecha y se suelta (`tarea_id = NULL`). Cada visita
  se firma (conforme / con observaciones, `FirmaServicio` sobre `FirmaDigital`); **firmada no se modifica** (409) y si
  resolvió el problema finaliza el servicio. **Visita en el domicilio** (`VisitaEnSitio`, tarjeta "En el domicilio" de la ficha
  en celular): 3 pasos (tareas de `TAREAS_SUGERIDAS` / resultado / firma) y `POST /:id/intervenciones/en-sitio` crea y firma
  en una transacción (`crearIntervencion` + `firmarIntervencion`, las mismas de la carga desde la oficina); guarda
  `tareas` jsonb `[{texto}]`, `hora_inicio` (al abrir) y `hora_fin`; una visita necesita tareas o `trabajo_detalle` (si
  falta, el servidor lo arma uniendo las tareas). PDF `generarPDFServicio` (desde la base) + `enviarWhatsappPdf`. Cobro: recibo
  directo (`recibos.servicio_tecnico_id`) o presupuesto precargado (`operaciones.servicio_tecnico_id`, vía `state` como la
  visita de relevamiento). Reclamo al proveedor: incidencia `REC-` sobre el `pedido_item` de la OC original
  (`operacion_item_id`) o SC `origen='garantia'`. Al finalizar, tarea `seguimiento` de reconsulta
  (`recontacto_*`). Adjuntos en `uploads/servicios` (videos hasta 50 MB: **nginx de test/prod necesita
  `client_max_body_size` ≥ 60M**). Adjuntos compartidos: `src/components/Adjuntos.tsx` (Compras los reexporta).

## Notificaciones y avisos

- `GET /notificaciones`: UNION de 6 fuentes no leídas — `presupuesto` (aprobación online,
  **rechazo online**, respuesta del cliente), `remito` (recepción con observaciones/no
  conforme), `oportunidad` (fecha de recontacto vencida), `entrega_dia_antes`,
  `entrega_hora_antes`, `compra_demorada` (OC con `fecha_prometida` vencida y logística no
  terminal; flag `pedidos.demora_notif_leida`, que se resetea al pactar una fecha nueva —
  sin cron: la demora se calcula al leer). `data` JSONB lleva `{telefono, direccion_entrega}` en entregas y
  `{rechazado_online_at, comentario_rechazo}` en rechazos.
- **Vencimientos de la plataforma** (`vencimientos_plataforma`, `vencimiento_renovaciones`, `vencimiento_avisos`; `routes/vencimientos.ts` +
  `lib/vencimientos.ts`; **todo solo admin**, también los GET): fuente `vencimiento_plataforma` de `/notificaciones` (solo admin).
  Sin cron: `sincronizarAvisosVencimientos()` inserta al leer (`/notificaciones`, `GET /vencimientos`) el aviso `10_dias` / `3_dias` /
  `vencido` según los días restantes (hoy AR), único por (vencimiento, vence_el, nivel). `POST /:id/renovar` mueve `vence_el` (+`periodo_meses`
  desde el vencimiento ANTERIOR, editable) y marca leídos los avisos viejos. UI: `VencimientosPlataforma` en el Dashboard (arriba de todo si hay
  alarma, compacto si no) + tema de ayuda `vencimientos`.
- `NotificationBell` (header, poll cada **10 s** + al volver al tab + evento
  `notificaciones:cambiaron`): contador, panel, "marcar leídas" (todas).
- `AvisosEmergentes` (mismo poll): tarjeta abajo a la derecha **que no se va sola** hasta
  "Aceptar" (marca esa sola vía `PATCH /notificaciones/vista`) o "Ver". No bloquea
  (`pointer-events-none` en el contenedor). Emergen presupuesto, remito, entrega-hora-antes y
  compra-demorada (**de a una por vez**: cada OC vencida es un aviso y apilados tapan los
  botones de cualquier modal abierto — el contenedor está en `z-[10000]`); entrega-mañana
  solo como toast; oportunidad ya no (la cubre el aviso de la agenda). No duplicar avisos.
- `EntornoBanner`: franja + badge `TEST`/`PRODUCCIÓN` en `top-2 right-14` (a la izquierda de
  la campanita; en `right-2` la tapaba).
- **Agenda del día** (`AgendaDelDia`, montado en `AppLayout`; API `/api/agenda`,
  `server/src/routes/agenda.ts` + `server/src/lib/tareas.ts`): modal "Tu agenda de hoy" con lo
  pendiente de hoy y lo atrasado de `tareas` (todos ven todo). Al iniciar sesión (marca
  `aberturas_agenda_login` en sessionStorage, por token) se abre con todo; después consulta
  `GET /agenda/hoy` cada 60 s y abre solo lo que tiene `debe_mostrarse` (nunca visto, venció
  su "recordar", o faltan ≤15 min para su `hora`). Hecho / Leído (1 h) / Recordar (min o
  `a_las`, si ya pasó → mañana) / Reprogramar (mueve el origen: oportunidad, entrega o visita)
  / Ir. "Seguir trabajando" = recordar 1 h con `respetar_posterior` (no adelanta lo pospuesto).
  **Sin acumulación**: es una foto al consultar, no hay cron ni cola de avisos; con el modal
  abierto lo que vence se suma ("Nuevo"); entre pestañas `BroadcastChannel('aberturas-agenda')`;
  si hay foco en un input espera; errores de red silenciosos. Recordatorios **por usuario**
  (`tarea_recordatorios`); completar/reprogramar es global y borra los recordatorios.
  Mientras está abierto, `AvisosEmergentes` espera (`useAvisoAgendaAbierto`). Botón con el
  contador en la barra superior (`BotonAgenda`, a la izquierda: a la derecha está el badge
  de entorno). Los e2e lo silencian (`login(page)` pone `aberturas_agenda_silencio`;
  `login(page, { agenda: true })` lo deja).
- **Tareas**: completar SIEMPRE por `completarTarea()` de `lib/tareas.ts` (respuesta del
  cliente, oportunidad espejo, recordatorios, repetición). Internas: `ambito='interna'`, sin
  cliente, con `categoria`, `proveedor_id` y `repetir` (semanal/mensual/dias; al completar se
  crea la siguiente una sola vez, índice único `tarea_anterior_id`; mensual el 31 → fin de
  mes). Pantalla `/agenda`. Desde "Nueva tarea" (`ModalTarea`) también se cargan tareas **de cliente**
  (`ambito='cliente'`, tipo llamada/whatsapp/email/visita/nota); cliente y proveedor se eligen con
  `BuscadorContacto`, nunca texto libre. Editar/borrar desde la agenda: internas y de cliente manuales
  (`EDITABLE` en `routes/agenda.ts`, `esEditable()` en el front); las espejo, nunca. El CRM pide `/tareas/agenda?ambito=cliente`. `recotizar` = revisar
  y adecuar una proforma: siempre con `operacion_id`, **una sola pendiente por proforma**
  (`agendarRecotizacion`); nace de la respuesta "modificar" del link público o a mano
  (`FranjaRecotizar` en el detalle del presupuesto); al guardar la proforma editada pregunta
  si quedó lista (toast con acción). Visitas técnicas: tarea espejo `sincronizarTareaVisita`
  (pendiente con fecha → tarea; relevada/convertida/cancelada → hecha).
- Dashboard: `CentroAlertas` (agenda `GET /tareas/agenda`), tarjetas "Prioridades de hoy"
  (`GET /dashboard/resumen`), `entregas_hoy` como card aparte (no dentro del grid de 6 — wrap
  a 1366×768), `AlertaBackups` (admin, si el último backup exitoso tiene ≥2 días), `VencimientosPlataforma` (admin; vencimientos con alarma a 10 días).
- WhatsApp: siempre Evolution API (`EVOLUTION_API_URL/KEY/INSTANCE`), nunca `wa.me`;
  números `549XXXXXXXXXX`. **Teléfonos del exterior**: se guardan con `+` y código de país (`"+595 972454770"`,
  tilde "Número del exterior" en el formulario de cliente) y van tal cual; sin `+` todo es argentino y lleva 549.
  Una sola regla: `normalizarNumeroAR()` (servidor) y `numeroWhatsapp()` en `src/lib/telefono.ts` (links wa.me). Plantillas editables en `mensajes_plantilla`.
- PDFs: dos implementaciones que deben mantenerse iguales — navegador (`src/pages/print/*`,
  `window.print()`) y servidor (`server/src/lib/pdf.ts`, puppeteer, para WhatsApp). Para
  verificar el server-side sin enviar nada: llamar `generarPDF*()` directo con `tsx`. Firma
  digital: 56px en recibo, 49px en remito. Ante dudas de paginación, contar `/Type /Pages
  ... /Count N` en los bytes del PDF, no medir el DOM.

## Facturación electrónica ARCA (en desarrollo, apagada)

Decisiones en esta sección y puesta en marcha en `docs/facturacion-puesta-en-marcha.md` (etapas
F1–F9; F9 = puesta en marcha con datos reales, al final). **Hecho F1** (configuración,
certificado, prueba de conexión), **F2** (cálculo, comprobantes, emisión CAE, conciliación,
cola), **F3** (padrón), **F4** (interfaz), **F5** (PDF + envíos), **F6** (notas de débito,
saldo por factura), **F7** (contingencia CAEA) y **F8** (Libro IVA + control con ARCA).
**Falta solo F9** (datos reales): guía en `docs/facturacion-puesta-en-marcha.md`.
`fiscal_config.habilitada=false` hasta F9.
- **Reglas del circuito** (probadas en `emision.test.ts` > "circuito: escenarios"): una nota
  corrige un comprobante del **mismo cliente** (mismo documento), con fecha igual o posterior,
  y nunca otra nota del mismo tipo (NC → factura o ND; ND → factura o NC); hereda
  recibo/operación de lo que corrige. No se factura un recibo no `emitido` ni un presupuesto
  antes de aprobado (se revalida al emitir: un borrador viejo no sale si el origen cambió).
  **No se anula ni se baja el importe** de un recibo con facturas vigentes, ni se cancela /
  rechaza / desaprueba un presupuesto facturado: primero la NC (409 en `recibos.ts` y
  `operaciones.ts`, con `facturadoDe`).
- **Orígenes de una factura** (`lib/fiscal/origenes.ts`): recibo, presupuesto, **remito**
  (`comprobantes.remito_id`; precios del remito o, si no tiene, del presupuesto por producto) o
  manual. Del presupuesto no se vuelve a proponer lo ya facturado por ítem
  (`facturadoPorItem`, vía `operacion_item_id`). En Nueva factura se pueden quitar ítems (y
  "Volver a incluir" los quitados). "Anular factura" = nota de crédito total lista para emitir
  (`?factura_id=…&anular=1`). Un remito con facturas vigentes no se cancela (409).
- **Ficha del cliente ↔ ARCA** (`lib/fiscal/clienteArca.ts`): al elegir un cliente en Nueva
  factura, si le faltan datos fiscales y se conoce su CUIT (campo `cuit` o un CUIT en
  `documento_nro`), `POST /facturacion/clientes/:id/completar-arca` consulta el padrón y **guarda
  en la ficha**: ARCA manda en condición de IVA y domicilio fiscal; dirección/localidad/CP/DNI
  solo si estaban vacíos; el nombre solo si era provisorio. Sin CUIT, la pantalla pide cargarlo
  y "Traer de ARCA" lo guarda. Sin ARCA configurado nunca bloquea. `planCompletar` es pura (test).
- **Reportes** (`lib/fiscal/reportes.ts`): `GET /libro-iva` y `/libro-iva.csv` (Excel AR:
  `;`, coma decimal, BOM; NC en negativo, neto/IVA por alícuota), `POST /control` (cada
  autorizado del período contra `FECompConsultar` + series con números de ARCA mayores a los
  locales = emitidos por fuera). Pestañas `libro-iva` y `contingencia` en `/facturacion`.
- **CAEA** (`lib/fiscal/contingencia.ts`, RG 5852): `tareasCaea()` corre cada hora
  (`iniciarTrabajosFiscales`): pide el CAEA de la quincena actual y, desde 5 días antes, el de la
  próxima (`caea_periodos`); informa lo emitido (`informarPendientes`, en orden de número por
  serie, corta la serie si ARCA rechaza) y, cerrada la quincena, "sin movimiento" por PV CAEA
  (`caea_informes`). `emitirContingencia` exige causa (≥10), PV CAEA activo, CAEA vigente, fecha
  de hoy y evidencia de que ARCA falla (FEDummy o fallas WSFE en 30 min); deja estado
  `contingencia` (cuenta como facturado, inmutable), `modo='CAEA'`, `cae`=CAEA, QR `tipoCodAut:'A'`.
- `soap.ts`: una página HTML (ARCA caído) **no** es respuesta: sin `Envelope` o HTTP ≥ 400 →
  `ArcaError 'soap'`; 502/503 = no procesado, 500/504 = incierto. Si ARCA falla antes de numerar,
  el error queda en el borrador (`errores`) y la UI ofrece "Emitir en contingencia".
- **PDF** (`lib/fiscal/pdfComprobante.ts`, `GET /comprobantes/:id/pdf?copias=1..3`): se arma
  siempre desde la base (no se guardan archivos). A: precios sin IVA + IVA discriminado; B:
  finales + bloque Transparencia Fiscal. QR con `qrcode`. Marca de agua en borradores y en
  homologación. Abrir desde el front con `abrirPdfApi()` (la API pide token en header).
- **Envíos** (`lib/fiscal/envios.ts`, `POST /comprobantes/:id/enviar {canal, destino}`):
  WhatsApp (`enviarWhatsappPdf`) o mail (`sendCompra`, sirve para cualquier PDF); falla
  transitoria → trabajo `enviar_comprobante` en la cola; "no configurado"/"no tiene" no se
  reintenta. Historial = `fiscal_eventos` tipo `envio_*` (destino en `request`).
  **Al probar a mano, levantar el backend con `EVOLUTION_API_URL= SMTP_USER=`**: el `.env`
  local tiene WhatsApp real.
- **Interfaz** (`src/pages/facturacion/`): `Facturacion.tsx` (`/facturacion`, pestañas
  `comprobantes`/`por-facturar`, detalle por `?cbte=`), `NuevaFactura.tsx`
  (`/facturacion/nueva?recibo_id=|operacion_id=|factura_id=` → NC), `DetalleComprobante.tsx`.
  `FacturasVinculadas` (chips + "Facturar") en el detalle de Recibos y Presupuestos, que
  ahora abren su detalle con `?id=`. Color de sección `facturacion` (fucsia).
- **Orígenes** (`lib/fiscal/origenes.ts`): propuesta desde recibo (una línea "Pago a cuenta
  de la proforma PRO-…"; los `recibo_items` solo si suman el cobro — suelen ser los productos
  del presupuesto, no el pago), desde operación (ítems + instalación como servicio + envío,
  bonificaciones de los recibos repartidas entre productos con `repartirBonificacion`) y NC
  desde factura. **Lo facturado** = facturas/ND − NC en estados autorizado/emitiendo/incierto;
  facturar por encima del saldo del recibo/presupuesto (o acreditar más que la factura) exige
  `confirmar_exceso` (409 `requiere_confirmacion`). `POST /comprobantes/previsualizar` calcula
  sin guardar.
- **Padrón** (`lib/arca/padron.ts`, `ws_sr_constancia_inscripcion` getPersona_v2): condición de
  IVA deducida de los impuestos (monotributo → 6, IVA 30 → RI, 32 → exento, si no CF); caché
  24 h en `padron_cache`. `GET /facturacion/padron/:cuit[?forzar=1]` funciona con la
  facturación apagada (alcanza con CUIT + certificado). UI: `TraerDeArca.tsx` (compara ficha
  vs ARCA; lo vacío viene marcado, lo distinto no, salvo el tipo de persona).
- **Clientes**: `cuit` propio (el DNI sigue en `documento_nro`), `domicilio_fiscal`,
  `padron_json`/`padron_actualizado_at`. La condición de IVA reutiliza `condicion_iva` (texto)
  y `lib/fiscal/condicionIva.ts` la traduce al código ARCA (vacío = CF; `no_responsable` viejo
  → 15). `PUT /clientes` reemplaza todo, por eso los datos fiscales se guardan aparte y **solo
  si vienen en el body** (`guardarDatosFiscales`); el padrón se toma del caché del servidor.
  `clientes.nombre` es NOT NULL: para Empresa se completa con la razón social.

**Cálculo (`lib/fiscal/calculo.ts`)**: todo en centavos enteros con `aCent()` (redondeo con
`toPrecision(15)`: `Math.round(1.005*100)` da 100). Precio a 2 decimales y cantidad a 3 antes de
calcular (lo mismo que guarda la base: recalcular desde lo guardado da idéntico). **El IVA se
calcula por alícuota sobre su total**, no por línea (por línea el desvío se acumula: 60 líneas
de $1,07 daban 31 centavos de IVA de más), y el neto se reparte a las líneas con
`repartirCentavos` (mayor resto). Test de propiedades con 3000 facturas al azar en
`calculo.test.ts`. No hay percepciones de IIBB (`imp_trib` = 0): pendiente del contador.

- `server/src/lib/arca/`: `soap.ts` (cliente mínimo, agente TLS `SECLEVEL=1` solo para ARCA,
  registra cada llamada en `fiscal_eventos` con Token/Sign enmascarados; `ArcaError.incierto`
  = no se sabe si ARCA procesó → **nunca reintentar sin `FECompConsultar`**), `wsaa.ts`
  (ticket cacheado en `arca_tokens` con advisory lock: pedir otro vigente da error),
  `wsfe.ts`, `secretos.ts` (clave privada cifrada con `FISCAL_KEY_SECRET` en
  `FISCAL_SECRETS_DIR` = volumen `./secrets`, **nunca en uploads/**), `endpoints.ts`
  (`ARCA_FAKE_URL` manda todo al simulador).
- `server/src/lib/fiscal/`: `cuit.ts` (módulo 11), `config.ts`, `diagnostico.ts` (semáforo),
  `calculo.ts` (puro: letra — **A para RI y monotributo (RG 5003)**, B el resto —, neto/IVA
  desde precio final en centavos, concepto, validaciones RG 5616/5700/fechas), `qr.ts`,
  `emision.ts` y `trabajos.ts`.
- **Emisión** (`emision.ts`): lock de sesión por serie (ambiente+PV+tipo) → número =
  max(último de ARCA, máximo local)+1 → se guarda `emitiendo` con número y request **antes** de
  llamar → A = `autorizado` (QR + `hash_fiscal`), R = `rechazado` sin número (no lo consume),
  10016 = un reintento, timeout = `incierto` → conciliación con `FECompConsultar`. "No lo
  recibió" solo se decide pasados `ESPERA_NO_RECIBIDO_MS` (3 min): un pedido cortado puede
  seguir en viaje. Un incierto en la serie bloquea nuevas emisiones hasta resolverse.
- `comprobantes` autorizados son inmutables por trigger (ni UPDATE de campos fiscales, ni
  DELETE, ni tocar ítems/IVA). Tests limpian con `SET session_replication_role = replica`.
- `lib/cola.ts`: cola en `trabajos_cola` (SKIP LOCKED, backoff 1-2-4… min); arranca con el
  servidor (`iniciarTrabajosFiscales()` en `index.ts`) y retoma inciertos al iniciar.
- Simulador de ARCA para tests: `server/src/__tests__/arca-fake/servidor.ts` (WSAA, consultas,
  FECAESolicitar con validaciones reales, FECompConsultar; demoras, respuestas perdidas,
  pedidos tragados). `DATABASE_URL=… npx vitest run arca emision` (emision usa la DB local y
  restaura `fiscal_config` al terminar).
- API `/api/facturacion`: configuración solo admin (middleware por ruta: un `use('*')`
  alcanzaría también a `/comprobantes`); `/comprobantes[/:id|/:id/emitir|/:id/conciliar]`
  admin y vendedor emiten, consulta solo lee. UI de configuración en
  `src/pages/facturacion/PanelFacturacion.tsx`; la de emisión llega en F4.
- `trabajos_cola` = cola de trabajos en Postgres (`tareas` ya son las del CRM).
- **Prod**: antes de F9 hay que agregar `FISCAL_KEY_SECRET` y el volumen `secrets` a mano en
  el compose del host (fuera del repo).

## Manuales del sistema (`/ayuda`)

Siete manuales escritos **para el operador del local, no para desarrolladores**. Si se
cambia una pantalla de alguno de estos circuitos, hay que corregir el manual en el mismo
commit (y el resumen corto del panel lateral, `HelpDrawer.tsx`, si el tema lo tiene).

| Manual | Slug | Contenido |
|---|---|---|
| Presupuestos | `presupuestos` | `manualPresupuestos.ts` |
| Visitas de Relevamiento | `visitas` | `manualVisitas.ts` |
| Venta rápida | `venta-rapida` | `manualVentaRapida.ts` |
| Compras | `compras` | `manualCompras.ts` |
| Revisión integral de precios | `precios` | `manualPrecios.ts` (+ tema `precios` del HelpDrawer) |
| Devoluciones y cambios | `devoluciones` | `manualDevoluciones.ts` (+ tema `devoluciones` del HelpDrawer) |
| Balance anual (Reportes) | `balance` | `manualBalance.ts` (qué cuenta cada número y con qué fecha) |
| Cobros online (pago de proformas) | `cobros-online` | `manualCobrosOnline.ts` (+ tema `cobros-online` del HelpDrawer, también desde Recibos → Pagos a verificar) |

- `manuales.ts` es el **registro**: slug, título, ícono, `data-section` y a qué pantalla
  lleva el botón "Ir a…". Agregar un manual = un archivo de contenido + una entrada acá;
  las rutas, el índice y la versión imprimible salen solas.
- `tipos.ts` tiene `Bloque` (`p | lista | tabla | aviso | flujo | subtitulo`),
  `SeccionManual` y `textoDeSeccion()` (el buscador). En los textos, `**esto**` va en negrita.
- `ContenidoManual.tsx` es el render compartido por pantalla e impresión (`print` compacta
  y evita cortes de página; las tablas salen como tarjetas en mobile).
- Páginas: `Manuales.tsx` (índice en `/ayuda`, con buscador que mira **todos** los manuales
  y lleva a la sección exacta por ancla), `Ayuda.tsx` (`/ayuda/:manual`) y
  `print/ImprimirManual.tsx` (`/imprimir/manual/:manual`, A4 con portada e índice).
- `Ayuda.tsx` remonta con `key={slug}` al cambiar de manual — así la búsqueda arranca
  vacía sin un `useEffect` que resetee estado (el lint del repo lo prohíbe).
- **Al testear con Playwright**: acotar a `main` (el sidebar tiene ítems `lg:hidden` con los
  mismos textos, que matchean primero y están ocultos) y navegar entre manuales **por
  clicks**, no con `goto` — cada carga pega a `/auth/me` y el límite es 10/min.

Hay además una copia editable del manual de Compras como documento en claude.ai (solo para
revisión del usuario, no la lee el sistema).

## Convenciones de UI

- Fondo app `#b8ccdf` (`--app-bg`). Card de sección canónica: `bg-white rounded-2xl border
  border-gray-400 shadow-lg p-4`. Nunca `border-gray-100`/`shadow-sm` solos (invisibles);
  `border-gray-200` está bien para ítems dentro de una lista.
- **`data-section="<clave>"` obligatorio en el `<div>` raíz de cada página de sección**
  (tinte de fondo y franja bajo `SectionHero`); claves = `SECTION_COLORS` en `SectionHero.tsx`
  y tokens `--accent-<clave>` en `index.css`, deben coincidir.
- `SectionHero`: `flex flex-col sm:flex-row` (acciones bajan a fila propia en mobile).
  `CompactStatsBar`: `overflow-x-auto`, sin `shrink-0`. Si se tocan, verificar 390px y 1366×768.
- Mobile-first Tailwind: sin anchos fijos, grillas `grid-cols-1 sm:grid-cols-2 lg:...`, tablas
  como tarjetas en mobile y `<table>` en desktop **en el mismo componente**, botones `h-11`,
  inputs `text-base`, modales `w-full sm:max-w-lg max-h-[90dvh]` (`dvh`, nunca `vh`).
  Prohibido crear vistas "mobile" paralelas.
- **Etiquetas de la fila de Presupuestos: 3 niveles**, con forma distinta además de color (a
  1366×768 el color solo no alcanza). N1 = estado del documento, sólido `bg-X-600 text-white`
  `rounded-md`, **exactamente uno por fila**; N2 = señales (falta enviar, respuesta del cliente,
  relevamiento, pedido, cobro, vencimiento urgente, sin abrir, prioridad — **en ese orden**),
  píldora pastel `-50/-700` con borde `-200`; N3 = rastro (fecha, tipo, editado, teléfono,
  canal + días, visto), texto `gray-500` sin caja. Cada `<span>` lleva `data-nivel`.
  El orden de N2 sale del array `senales[]`, no del orden del JSX. Constantes: `ESTADO_DOC`
  (única fuente de label + sólido + franja lateral), `CANAL_CFG`, `COBRO_CFG`, `PRIO_CFG`,
  `GRID` (compartida por cabecera y fila: si se duplica, se desalinean).
  La franja lateral codifica **solo el estado**; `aprobado`/`rechazado` además llevan
  `border-l-[7px]` y fondo `-100`. Ningún mapa puede imprimir el valor crudo de la base:
  el fallback es `humanizar()` (pasó con `proforma_enviada`, `listo` y `entregado`).
- Labels: `Pendiente de Aprobación` (no "Borrador"); `Pago total` si `cobrado >= 99%`,
  `Señado` si `> 0`; `Envío total/parcial al proveedor`; `llega hoy/mañana/el DD/MM`.
- Modales de detalle: componente aparte que recibe `id`, header con número + estado + acciones
  + X, confirmación destructiva como pantalla roja dentro del modal (no `window.confirm`).
- Selectores con búsqueda: `onMouseDown` en el dropdown (no `onClick`) para evitar el race con
  `onBlur`.
- Kanban Operaciones: cada columna con su color, cards con `COL_CARD_BG[col]`.
- Color de proveedor: hex libre (`<input type="color">`) o clave de la paleta vieja; los
  estilos (badge tenue / banda sólida) se calculan del hex en `coloresProveedor.ts`
  (`badgeStyle`/`solidStyle`, por `style`, nunca clases Tailwind dinámicas).
- Listas: `ORDER BY created_at DESC` salvo excepción documentada en el código.
- Errores en render sin boundary → pantalla en blanco: todo `useEffect` con fetch lleva `.catch()`.

## Comandos frecuentes

```bash
docker compose exec db psql -U postgres -d postgres          # DB local
docker compose logs app -f --tail=30                          # logs del contenedor
docker compose build app && docker compose up -d --force-recreate app   # solo pre-deploy
bash deploy-env.sh test    /    bash deploy-env.sh prod -y
```
