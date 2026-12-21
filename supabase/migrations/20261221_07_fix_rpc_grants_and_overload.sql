-- ============================================================================
-- AGOGE ELITE — MIGRACIÓN 07: Corrección de sobrecarga grant_xp_event y REVOKE anon
-- Detectado en verificación REST real tras aplicar Migración 06:
--   1) PGRST203 en grant_xp_event por coexistencia de la firma antigua (5 args, Migración 03)
--      con la nueva endurecida (6 args, Migraciones 04–06).
--   2) Supabase otorga EXECUTE directo a `anon` por defecto; REVOKE FROM PUBLIC no basta.
-- ============================================================================

-- 1. Eliminar sobrecarga obsoleta de 5 argumentos (Migración 03)
DROP FUNCTION IF EXISTS public.grant_xp_event(UUID, TEXT, TEXT, UUID, TEXT);

-- 2. Revocar explícitamente EXECUTE a `anon` y `PUBLIC`, conceder solo a `authenticated`
REVOKE ALL ON FUNCTION public.grant_xp_event(UUID, TEXT, TEXT, UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.grant_xp_event(UUID, TEXT, TEXT, UUID, TEXT, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.enroll_in_match_v2(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.enroll_in_match_v2(UUID, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.confirm_match_registration_v2(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_match_registration_v2(UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.confirm_match_attendance(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_match_attendance(UUID, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.check_in_user_by_qr_v2(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.check_in_user_by_qr_v2(UUID, UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.grant_mission_objective_xp_v2(UUID, UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.grant_mission_objective_xp_v2(UUID, UUID, TEXT, TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.add_comment_with_xp_v2(UUID, UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_comment_with_xp_v2(UUID, UUID, TEXT) TO authenticated;
