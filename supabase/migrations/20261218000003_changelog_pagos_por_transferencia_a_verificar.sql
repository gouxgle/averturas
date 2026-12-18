-- Changelog: Pagos por transferencia a verificar
INSERT INTO changelog_cambios (fecha, titulo, descripcion, categoria) VALUES
  (CURRENT_DATE, 'Pagos por transferencia a verificar', 'En Recibos hay una pestaña nueva, Pagos a verificar: ahí aparecen las transferencias que informan los clientes (o que cargás vos desde WhatsApp). Un administrador mira el comprobante, confirma o rechaza, y el cliente recibe el aviso por WhatsApp con su recibo. Desde el presupuesto aprobado podés mandar el link de pago.', 'feature');

INSERT INTO schema_migrations (filename) VALUES ('20261218000003_changelog_pagos_por_transferencia_a_verificar.sql') ON CONFLICT DO NOTHING;
