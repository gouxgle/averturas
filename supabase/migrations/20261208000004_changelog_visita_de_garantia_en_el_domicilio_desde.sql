-- Changelog: Visita de garantía en el domicilio desde el celular
INSERT INTO changelog_cambios (fecha, titulo, descripcion, categoria) VALUES
  (CURRENT_DATE, 'Visita de garantía en el domicilio desde el celular', 'En Garantías y servicios, el botón Iniciar visita abre una pantalla para el celular: tareas realizadas para tildar, repuestos, fotos, resultado y la firma del cliente en un solo paso, con hora de llegada y salida. Las tareas salen en el comprobante.', 'feature');

INSERT INTO schema_migrations (filename) VALUES ('20261208000004_changelog_visita_de_garantia_en_el_domicilio_desde.sql') ON CONFLICT DO NOTHING;
