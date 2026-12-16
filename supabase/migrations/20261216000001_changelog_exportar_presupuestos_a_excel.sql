-- Changelog: Exportar presupuestos a Excel
INSERT INTO changelog_cambios (fecha, titulo, descripcion, categoria) VALUES
  (CURRENT_DATE, 'Exportar presupuestos a Excel', 'El botón Exportar de Presupuestos ahora descarga la lista tal como la estás viendo (pestaña, búsqueda y orden) en un archivo que abre en Excel. Se quitaron los botones de vista que no tenían función.', 'fix');

INSERT INTO schema_migrations (filename) VALUES ('20261216000001_changelog_exportar_presupuestos_a_excel.sql') ON CONFLICT DO NOTHING;
