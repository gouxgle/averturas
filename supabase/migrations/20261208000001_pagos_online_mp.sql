-- Pagos online con Mercado Pago (Checkout Pro) para proformas aprobadas.
-- La función arranca APAGADA: sin mp_habilitado y sin credenciales (por env) no hace nada.

ALTER TABLE empresa
  ADD COLUMN IF NOT EXISTS mp_habilitado     boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS mp_sena_pct       int     NOT NULL DEFAULT 50 CHECK (mp_sena_pct BETWEEN 1 AND 100),
  ADD COLUMN IF NOT EXISTS mp_cuotas_max     int     NOT NULL DEFAULT 3  CHECK (mp_cuotas_max BETWEEN 1 AND 12),
  ADD COLUMN IF NOT EXISTS mp_enviar_recibo  boolean NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS pagos_online (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  operacion_id    uuid NOT NULL REFERENCES operaciones(id),
  revision_id     uuid REFERENCES operacion_revisiones(id),
  tipo            text NOT NULL CHECK (tipo IN ('sena', 'total')),
  monto           numeric(14,2) NOT NULL,
  estado          text NOT NULL DEFAULT 'pendiente'
                  CHECK (estado IN ('pendiente','aprobado','en_proceso','rechazado','cancelado','reembolsado','contracargo')),
  mp_preference_id text,
  mp_payment_id   text UNIQUE,
  mp_status       text,
  mp_status_detail text,
  monto_pagado    numeric(14,2),
  monto_neto      numeric(14,2),
  comision        numeric(14,2),
  cuotas          int,
  medio           text,
  recibo_id       uuid REFERENCES recibos(id),
  notif_leida     boolean NOT NULL DEFAULT true,
  datos           jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  aprobado_at     timestamptz,
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_pagos_online_operacion ON pagos_online(operacion_id);

INSERT INTO schema_migrations (filename) VALUES ('20261208000001_pagos_online_mp.sql') ON CONFLICT DO NOTHING;
