-- Changelog: Configuración de pago por transferencia
INSERT INTO changelog_cambios (fecha, titulo, descripcion, categoria) VALUES
  (CURRENT_DATE, 'Configuración de pago por transferencia', 'En Configuración → Cobros online se cargan los datos bancarios y se activa el pago por transferencia del portal del cliente.', 'feature');

INSERT INTO schema_migrations (filename) VALUES ('20261219000002_changelog_configuracion_de_pago_por_transferencia.sql') ON CONFLICT DO NOTHING;
