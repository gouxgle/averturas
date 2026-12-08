-- Changelog: Balance anual
INSERT INTO changelog_cambios (fecha, titulo, descripcion, categoria) VALUES
  (CURRENT_DATE, 'Balance anual', 'Nueva vista Balance anual en Reportes: presupuestos, ventas, cobros, pendientes, clientes nuevos y lo más vendido del año, mes a mes y comparado con el año anterior, con exportación a Excel y PDF. Los presupuestos rechazados ya no cuentan como ventas.', 'feature');

INSERT INTO schema_migrations (filename) VALUES ('20261208000003_changelog_balance_anual.sql') ON CONFLICT DO NOTHING;
