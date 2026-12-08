-- Visita en el domicilio: tareas realizadas (lista de {texto}) y horario de llegada/salida del técnico
ALTER TABLE servicio_intervenciones
  ADD COLUMN IF NOT EXISTS tareas jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS hora_inicio timestamptz,
  ADD COLUMN IF NOT EXISTS hora_fin timestamptz;

INSERT INTO schema_migrations (filename) VALUES ('20261209000001_intervenciones_tareas.sql') ON CONFLICT DO NOTHING;
