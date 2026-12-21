-- ============================================================================
-- AGOGE ELITE — MIGRACIÓN 08: Cerrar INSERT directo en contact_messages
-- Motivo: contact_insert_public permitía saltarse la validación y el rate-limit
--         de public.submit_contact_message() haciendo POST directo por REST.
-- ============================================================================

DROP POLICY IF EXISTS "contact_insert_public" ON public.contact_messages;
REVOKE INSERT ON TABLE public.contact_messages FROM anon;
