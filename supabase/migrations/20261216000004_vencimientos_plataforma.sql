-- Vencimientos de la plataforma (hosting, dominio, sistema…): fecha de vencimiento, renovaciones
-- registradas y avisos generados al leer (sin cron). Solo los ve y los gestiona un administrador.
CREATE TABLE IF NOT EXISTS vencimientos_plataforma (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nombre        text NOT NULL,
  proveedor     text,
  vence_el      date NOT NULL,
  periodo_meses int NOT NULL DEFAULT 1 CHECK (periodo_meses BETWEEN 1 AND 36),
  monto_ref     numeric(14,2),
  notas         text,
  activo        boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS vencimiento_renovaciones (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vencimiento_id    uuid NOT NULL REFERENCES vencimientos_plataforma(id) ON DELETE CASCADE,
  fecha             date NOT NULL,
  vencia_el         date NOT NULL,   -- el vencimiento que se renovó
  nuevo_vencimiento date NOT NULL,
  monto             numeric(14,2),
  nota              text,
  comprobante_url   text,
  usuario_id        uuid REFERENCES usuarios(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_venc_renov_venc ON vencimiento_renovaciones (vencimiento_id, created_at DESC);

CREATE TABLE IF NOT EXISTS vencimiento_avisos (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vencimiento_id uuid NOT NULL REFERENCES vencimientos_plataforma(id) ON DELETE CASCADE,
  vence_el       date NOT NULL,      -- el vencimiento al que corresponde el aviso
  nivel          text NOT NULL CHECK (nivel IN ('10_dias', '3_dias', 'vencido')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  notif_leida    boolean NOT NULL DEFAULT false,
  UNIQUE (vencimiento_id, vence_el, nivel)
);

INSERT INTO schema_migrations (filename)
VALUES ('20261216000004_vencimientos_plataforma.sql') ON CONFLICT DO NOTHING;
