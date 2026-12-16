-- Plantillas de WhatsApp para recontactar presupuestos que no se cerraron ("Para recuperar").
-- Con link (proforma vigente) y sin link (vencida/rechazada: ofrece actualizarla). Editables en Configuración → Mensajes.
INSERT INTO mensajes_plantilla (clave, titulo, contenido, variables) VALUES
('presupuesto_seguimiento', 'Seguimiento de presupuesto',
 E'Hola {{nombre}}, ¿cómo estás? Te escribimos para saber si pudiste ver el presupuesto *{{numero}}*.\n\nLo podés revisar y aprobar desde acá:\n{{link}}\n\nSi querés ajustar algo o tenés alguna duda, avisanos y lo vemos juntos. ¡Gracias!',
 '{{nombre}}, {{numero}}, {{link}}'),
('presupuesto_seguimiento_vencido', 'Seguimiento de presupuesto vencido o rechazado',
 E'Hola {{nombre}}, ¿cómo estás? Te escribimos por el presupuesto *{{numero}}* que habíamos preparado. Si todavía te interesa, lo podemos actualizar con los precios de hoy y ajustarlo a lo que necesites. ¿Te lo preparamos de nuevo?\n\n¡Gracias!',
 '{{nombre}}, {{numero}}')
ON CONFLICT (clave) DO NOTHING;

INSERT INTO schema_migrations (filename)
VALUES ('20261216000002_plantillas_presupuesto_seguimiento.sql') ON CONFLICT DO NOTHING;
