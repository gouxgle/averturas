-- Guarda la URL de checkout de la preferencia para reutilizarla si el cliente vuelve a pedir el mismo pago.
ALTER TABLE pagos_online ADD COLUMN IF NOT EXISTS mp_url text;

INSERT INTO schema_migrations (filename) VALUES ('20261208000002_pagos_online_url.sql') ON CONFLICT DO NOTHING;
