-- ============================================================================
-- AGOGE ELITE — FASE 3.1.2: Cierre de exposición de emails y estado de misiones
-- Proyecto: vekyfzeiijhgjazwkdlk
-- Naturaleza: Aditiva, controlada y reversible. No borra columnas ni datos.
-- ============================================================================

-- 1. CERRAR EXPOSICIÓN ANÓNIMA DE EMAILS EN public.users
-- Revoca lectura completa a `anon` y concede solo columnas públicas no sensibles.
BEGIN;
REVOKE SELECT ON TABLE public.users FROM anon;
GRANT SELECT (id, name, callsign, specialty, gear, exp, social_level, clan, faction, role, avatar, created_at)
  ON TABLE public.users TO anon;
COMMIT;

-- 2. CERRAR EXPOSICIÓN ANÓNIMA DE EMAILS EN public.enrollments
-- Revoca lectura completa a `anon` y concede solo columnas no sensibles.
BEGIN;
REVOKE SELECT ON TABLE public.enrollments FROM anon;
GRANT SELECT (id, sun_key, user_id, gear, is_guest, guest_name, created_at)
  ON TABLE public.enrollments TO anon;
COMMIT;

-- 3. RPC PÚBLICA SEGURA PARA INSCRIPCIONES/AFORO (SIN user_email)
CREATE OR REPLACE FUNCTION public.get_public_enrollments()
RETURNS TABLE (
  id UUID,
  sun_key TEXT,
  user_id UUID,
  gear TEXT,
  is_guest BOOLEAN,
  guest_name TEXT,
  callsign TEXT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    e.id,
    e.sun_key,
    e.user_id,
    e.gear,
    e.is_guest,
    e.guest_name,
    COALESCE(u.callsign, u.name, e.guest_name, 'OPERADOR') AS callsign
  FROM public.enrollments e
  LEFT JOIN public.users u ON u.id = e.user_id
  ORDER BY e.created_at ASC;
$$;

REVOKE ALL ON FUNCTION public.get_public_enrollments() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_public_enrollments() TO anon, authenticated;

-- 4. PERMISOS DE MISIONES: Sustituir DELETE de jefe_operaciones por estado lógico
ALTER TABLE public.missions
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active'
  CHECK (status IN ('active', 'cancelled', 'archived'));

BEGIN;
DROP POLICY IF EXISTS "missions_delete_ops_or_admin" ON public.missions;
CREATE POLICY "missions_delete_admin_only" ON public.missions
  FOR DELETE TO authenticated
  USING (private.current_app_role() = 'admin');
COMMIT;

-- ============================================================================
-- VERIFICACIÓN POST-APLICACIÓN (Solo lectura)
-- ============================================================================
-- SELECT COUNT(*) FROM public.attendance_logs;  -- Esperado: 133
-- SELECT COUNT(*) FROM public.expense_logs;     -- Esperado: 33
-- SELECT COUNT(*) FROM public.group_bonuses;    -- Esperado: 9
-- SELECT COUNT(*) FROM public.fund_transfers;   -- Esperado: 2
-- SELECT COUNT(*) FROM public.users;            -- Esperado: 4
-- SELECT COUNT(*) FROM public.enrollments;      -- Esperado: 16

-- ============================================================================
-- ROLLBACK (Solo en caso de emergencia)
-- ============================================================================
-- GRANT SELECT ON TABLE public.users TO anon;
-- GRANT SELECT ON TABLE public.enrollments TO anon;
-- DROP FUNCTION IF EXISTS public.get_public_enrollments();
-- BEGIN;
-- DROP POLICY IF EXISTS "missions_delete_admin_only" ON public.missions;
-- CREATE POLICY "missions_delete_ops_or_admin" ON public.missions
--   FOR DELETE TO authenticated
--   USING (private.current_app_role() IN ('admin', 'jefe_operaciones'));
-- COMMIT;
