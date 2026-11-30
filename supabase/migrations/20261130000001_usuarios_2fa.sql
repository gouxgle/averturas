-- Segundo factor opcional (TOTP) por usuario. Nunca obligatorio: sin totp_activo el login es el de siempre.
ALTER TABLE usuarios
  ADD COLUMN IF NOT EXISTS totp_secret        text,
  ADD COLUMN IF NOT EXISTS totp_activo        boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS totp_recuperacion  text[],
  ADD COLUMN IF NOT EXISTS totp_activado_at   timestamptz;

INSERT INTO schema_migrations (filename) VALUES ('20261130000001_usuarios_2fa.sql') ON CONFLICT DO NOTHING;
