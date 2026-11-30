-- Changelog: Más seguridad en el acceso
INSERT INTO changelog_cambios (fecha, titulo, descripcion, categoria) VALUES
  (CURRENT_DATE, 'Más seguridad en el acceso', 'Segundo factor opcional (código del celular) desde Configuración → Seguridad de mi cuenta, permisos por rol en las acciones que modifican datos, sesión de 12 horas que se corta al desactivar un usuario y protección contra intentos de adivinar contraseñas.', 'mejora');

INSERT INTO schema_migrations (filename) VALUES ('20261130000002_changelog_mas_seguridad_en_el_acceso.sql') ON CONFLICT DO NOTHING;
