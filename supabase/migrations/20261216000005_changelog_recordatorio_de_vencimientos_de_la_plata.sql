-- Changelog: Recordatorio de vencimientos de la plataforma
INSERT INTO changelog_cambios (fecha, titulo, descripcion, categoria) VALUES
  (CURRENT_DATE, 'Recordatorio de vencimientos de la plataforma', 'En el Inicio, los administradores pueden cargar los vencimientos de la plataforma (servidor, dominio, sistema) y registrar cada renovación. En los últimos 10 días el recordatorio aparece arriba de todo como importante, con avisos en la campanita a los 10 días, a los 3 días y al vencer, y un historial de lo ocurrido.', 'feature');

INSERT INTO schema_migrations (filename) VALUES ('20261216000005_changelog_recordatorio_de_vencimientos_de_la_plata.sql') ON CONFLICT DO NOTHING;
