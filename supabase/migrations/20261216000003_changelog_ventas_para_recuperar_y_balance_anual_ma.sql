-- Changelog: Ventas para recuperar y Balance anual más visible
INSERT INTO changelog_cambios (fecha, titulo, descripcion, categoria) VALUES
  (CURRENT_DATE, 'Ventas para recuperar y Balance anual más visible', 'Nueva pestaña Para recuperar en Presupuestos: lo que no se cerró en el último año (con interés, sin respuesta, vencidos, rechazados, sin enviar, visitas sin presupuesto y clientes con varios presupuestos), con recontacto por WhatsApp, agendar y recotizar. El Balance anual tiene acceso directo en el menú, pestañas más visibles en Reportes y un resumen de lo que hay para recuperar.', 'feature');

INSERT INTO schema_migrations (filename) VALUES ('20261216000003_changelog_ventas_para_recuperar_y_balance_anual_ma.sql') ON CONFLICT DO NOTHING;
