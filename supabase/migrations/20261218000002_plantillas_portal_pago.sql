-- Portal de pago, etapa 2: plantillas de WhatsApp + forma de pago alternativa en pagos_online.
INSERT INTO mensajes_plantilla (clave, titulo, contenido, variables) VALUES
('pago_informado_recibido', 'Pago informado: comprobante recibido',
 E'Hola {{nombre}}, recibimos tu comprobante de {{monto}} por la proforma *{{numero}}*. Lo estamos verificando y te avisamos cuando quede acreditado.',
 '{{nombre}}, {{monto}}, {{numero}}'),
('pago_confirmado', 'Pago confirmado',
 E'Hola {{nombre}}, ya acreditamos tu pago de {{monto}} por la proforma *{{numero}}*. ¡Gracias!',
 '{{nombre}}, {{monto}}, {{numero}}'),
('pago_rechazado', 'Pago no acreditado',
 E'Hola {{nombre}}, no pudimos acreditar tu pago de {{monto}} por la proforma *{{numero}}*.\n\nMotivo: {{motivo}}\n\nPodés volver a intentarlo desde acá:\n{{link}}',
 '{{nombre}}, {{monto}}, {{numero}}, {{motivo}}, {{link}}'),
('link_de_pago', 'Link de pago',
 E'Hola {{nombre}}, te dejamos el link para pagar tu pedido *{{numero}}* (saldo {{monto}}). Podés pagar con Mercado Pago o por transferencia:\n{{link}}',
 '{{nombre}}, {{monto}}, {{numero}}, {{link}}')
ON CONFLICT (clave) DO NOTHING;

-- Alternativa de forma de pago (ej. "Transferencia -N%") bajo la que se informó el pago.
ALTER TABLE pagos_online
  ADD COLUMN IF NOT EXISTS forma_pago_alternativa_id uuid REFERENCES operacion_formas_pago(id) ON DELETE SET NULL;

INSERT INTO schema_migrations (filename) VALUES ('20261218000002_plantillas_portal_pago.sql') ON CONFLICT DO NOTHING;
