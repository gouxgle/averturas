-- Changelog: Contraseña de usuarios protegida
INSERT INTO changelog_cambios (fecha, titulo, descripcion, categoria) VALUES
  (CURRENT_DATE, 'Contraseña de usuarios protegida', 'Al editar un usuario en Configuración el navegador ya no autocompleta la contraseña guardada de quien está logueado (antes el ojito la mostraba y al guardar se le asignaba al usuario editado).', 'fix');

INSERT INTO schema_migrations (filename) VALUES ('20261208000005_changelog_contrasena_de_usuarios_protegida.sql') ON CONFLICT DO NOTHING;
