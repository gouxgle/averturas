-- Changelog: Manual de cobros online
INSERT INTO changelog_cambios (fecha, titulo, descripcion, categoria) VALUES
  (CURRENT_DATE, 'Manual de cobros online', 'Nuevo manual en Manuales del sistema: cómo configurar, cobrar y verificar pagos por transferencia y Mercado Pago.', 'mejora');

INSERT INTO schema_migrations (filename) VALUES ('20261219000001_changelog_manual_de_cobros_online.sql') ON CONFLICT DO NOTHING;
