-- Portal de pago del cliente, etapa 1 (base): datos bancarios + transferencia con comprobante.
-- Ver docs/pagos-digitales.md. Todo arranca APAGADO (pago_transf_habilitado = false).

ALTER TABLE empresa
  ADD COLUMN IF NOT EXISTS pago_transf_habilitado boolean      NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS transf_descuento_pct   numeric(5,2) NOT NULL DEFAULT 0 CHECK (transf_descuento_pct BETWEEN 0 AND 50),
  ADD COLUMN IF NOT EXISTS banco                  text,
  ADD COLUMN IF NOT EXISTS titular_cuenta         text,
  ADD COLUMN IF NOT EXISTS cuit_cuenta            text,
  ADD COLUMN IF NOT EXISTS cbu                    text,
  ADD COLUMN IF NOT EXISTS alias_cbu              text;

-- pagos_online.medio ya existe y guarda el medio específico de Mercado Pago (ej. "credit_card · visa"): NO se toca.
-- `canal` es por dónde se paga (mercadopago | transferencia); las filas existentes quedan 'mercadopago'.
ALTER TABLE pagos_online
  ADD COLUMN IF NOT EXISTS canal            text          NOT NULL DEFAULT 'mercadopago',
  ADD COLUMN IF NOT EXISTS comprobantes     jsonb         NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS comprobante_hash text,
  ADD COLUMN IF NOT EXISTS nro_operacion    text,
  ADD COLUMN IF NOT EXISTS descuento_pct    numeric(5,2)  NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS monto_lista      numeric(14,2),
  ADD COLUMN IF NOT EXISTS verificado_por   uuid,
  ADD COLUMN IF NOT EXISTS verificado_at    timestamptz,
  ADD COLUMN IF NOT EXISTS motivo_rechazo   text,
  ADD COLUMN IF NOT EXISTS origen           text          NOT NULL DEFAULT 'portal',
  ADD COLUMN IF NOT EXISTS informado_at     timestamptz;

ALTER TABLE pagos_online DROP CONSTRAINT IF EXISTS pagos_online_canal_check;
ALTER TABLE pagos_online ADD CONSTRAINT pagos_online_canal_check CHECK (canal IN ('mercadopago','transferencia'));
ALTER TABLE pagos_online DROP CONSTRAINT IF EXISTS pagos_online_origen_check;
ALTER TABLE pagos_online ADD CONSTRAINT pagos_online_origen_check CHECK (origen IN ('portal','whatsapp_operador'));

-- 'informado' = comprobante enviado, a verificar por un admin. Confirmar = 'aprobado'; rechazar = 'rechazado'.
ALTER TABLE pagos_online DROP CONSTRAINT IF EXISTS pagos_online_estado_check;
ALTER TABLE pagos_online ADD CONSTRAINT pagos_online_estado_check
  CHECK (estado IN ('pendiente','informado','aprobado','en_proceso','rechazado','cancelado','reembolsado','contracargo'));

-- Un solo pago informado vigente por operación.
CREATE UNIQUE INDEX IF NOT EXISTS uq_pagos_online_informado ON pagos_online(operacion_id) WHERE estado = 'informado';
CREATE INDEX IF NOT EXISTS idx_pagos_online_comprobante_hash ON pagos_online(comprobante_hash) WHERE comprobante_hash IS NOT NULL;

INSERT INTO schema_migrations (filename) VALUES ('20261218000001_portal_pago_base.sql') ON CONFLICT DO NOTHING;
