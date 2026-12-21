-- ============================================================================
-- AGOGE ELITE — MIGRACIÓN 04: Sistema XP Completo, Rangos y Auditoría (V135)
-- Requiere haber ejecutado previamente Migraciones 01, 02 y 03.
-- 100% aditiva. NO activa draft_v1, NO inventa puntos ni rangos activos,
-- NO concede XP retroactiva y NO modifica tablas ni saldos económicos.
-- ============================================================================

-- 1. Ampliar rank_definitions con metadatos configurables
ALTER TABLE public.rank_definitions
    ADD COLUMN IF NOT EXISTS description TEXT,
    ADD COLUMN IF NOT EXISTS icon TEXT,
    ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT false;

-- 2. Ampliar xp_ledger con referencia de origen y estado (sin romper filas existentes)
ALTER TABLE public.xp_ledger
    ADD COLUMN IF NOT EXISTS source_ref TEXT,
    ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'applied' CHECK (status IN ('applied', 'reversed'));

-- Inmutabilidad append-only en xp_ledger
CREATE OR REPLACE FUNCTION private.prevent_xp_ledger_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    RAISE EXCEPTION 'xp_ledger es inmutable (append-only). Usa un ajuste compensatorio auditado.';
END;
$$;

DROP TRIGGER IF EXISTS trg_xp_ledger_immutable ON public.xp_ledger;
CREATE TRIGGER trg_xp_ledger_immutable
    BEFORE UPDATE OR DELETE ON public.xp_ledger
    FOR EACH ROW
    EXECUTE FUNCTION private.prevent_xp_ledger_mutation();

-- 3. Registro de intentos rechazados o duplicados para revisión en Admin
CREATE TABLE IF NOT EXISTS public.xp_events_log (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES public.users(id),
    match_id UUID REFERENCES public.matches(id),
    reason_code TEXT NOT NULL,
    idempotency_key TEXT,
    outcome TEXT NOT NULL CHECK (outcome IN ('granted', 'duplicate', 'rejected', 'inactive_rule')),
    detail TEXT,
    actor_id UUID REFERENCES public.users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_xp_events_log_created ON public.xp_events_log(created_at DESC);
ALTER TABLE public.xp_events_log ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "xp_events_log_admin_only" ON public.xp_events_log;
CREATE POLICY "xp_events_log_admin_only" ON public.xp_events_log
    FOR SELECT TO authenticated
    USING (private.current_app_role() = 'admin');

-- 4. Actualizar grant_xp_event() con control de invitados, anti-spam, idempotencia y auditoría
CREATE OR REPLACE FUNCTION public.grant_xp_event(
    p_user_id UUID,
    p_reason_code TEXT,
    p_idempotency_key TEXT,
    p_match_id UUID DEFAULT NULL,
    p_note TEXT DEFAULT NULL,
    p_source_ref TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_rule public.xp_rules%ROWTYPE;
    v_delta NUMERIC(10, 2);
    v_actor UUID := (SELECT auth.uid());
    v_entry_id UUID;
    v_recent_comments INTEGER;
    v_role TEXT := private.current_app_role();
BEGIN
    -- Invitados no reciben XP hasta que exista política expresa
    IF p_user_id IS NULL THEN
        INSERT INTO public.xp_events_log (user_id, match_id, reason_code, idempotency_key, outcome, detail, actor_id)
        VALUES (NULL, p_match_id, COALESCE(p_reason_code, 'unknown'), p_idempotency_key, 'rejected', 'guest_no_xp', v_actor);
        RETURN jsonb_build_object('ok', false, 'reason', 'guest_no_xp', 'delta', 0);
    END IF;

    IF p_idempotency_key IS NULL OR trim(p_idempotency_key) = '' THEN
        RAISE EXCEPTION 'idempotency_key es obligatoria';
    END IF;

    -- Autorización estricta en servidor
    IF v_role NOT IN ('admin', 'jefe_operaciones', 'secretario') THEN
        IF v_actor IS NULL OR v_actor <> p_user_id OR p_reason_code NOT IN ('photo_comment', 'match_comment', 'match_enroll') THEN
            INSERT INTO public.xp_events_log (user_id, match_id, reason_code, idempotency_key, outcome, detail, actor_id)
            VALUES (p_user_id, p_match_id, p_reason_code, p_idempotency_key, 'rejected', 'unauthorized_actor', v_actor);
            RAISE EXCEPTION 'No autorizado para registrar este evento XP';
        END IF;
    END IF;

    -- Verificar participación real si la acción es misión/objetivo
    IF p_reason_code IN ('match_attendance', 'mission_complete', 'match_objective') AND p_match_id IS NOT NULL THEN
        IF NOT EXISTS (
            SELECT 1 FROM public.match_registrations
            WHERE match_id = p_match_id AND user_id = p_user_id AND status = 'attended'
        ) THEN
            INSERT INTO public.xp_events_log (user_id, match_id, reason_code, idempotency_key, outcome, detail, actor_id)
            VALUES (p_user_id, p_match_id, p_reason_code, p_idempotency_key, 'rejected', 'no_verified_attendance', v_actor);
            RETURN jsonb_build_object('ok', false, 'reason', 'no_verified_attendance', 'delta', 0);
        END IF;
    END IF;

    -- Límite diario anti-spam para comentarios (máximo 5 eventos XP de comentario/día)
    IF p_reason_code IN ('photo_comment', 'match_comment') THEN
        SELECT COUNT(*) INTO v_recent_comments
        FROM public.xp_ledger
        WHERE user_id = p_user_id
          AND reason_code IN ('photo_comment', 'match_comment')
          AND created_at > NOW() - INTERVAL '24 hours';
        IF v_recent_comments >= 5 THEN
            INSERT INTO public.xp_events_log (user_id, match_id, reason_code, idempotency_key, outcome, detail, actor_id)
            VALUES (p_user_id, p_match_id, p_reason_code, p_idempotency_key, 'rejected', 'comment_daily_cap', v_actor);
            RETURN jsonb_build_object('ok', true, 'granted', false, 'reason', 'comment_daily_cap', 'delta', 0);
        END IF;
    END IF;

    -- Regla activa: mientras draft_v1 esté inactiva, no se concede XP arbitrario
    SELECT * INTO v_rule FROM public.xp_rules WHERE is_active = true ORDER BY created_at DESC LIMIT 1;
    IF NOT FOUND THEN
        INSERT INTO public.xp_events_log (user_id, match_id, reason_code, idempotency_key, outcome, detail, actor_id)
        VALUES (p_user_id, p_match_id, p_reason_code, p_idempotency_key, 'inactive_rule', 'no_active_xp_rule', v_actor);
        RETURN jsonb_build_object('ok', true, 'granted', false, 'reason', 'no_active_xp_rule', 'delta', 0);
    END IF;

    v_delta := NULLIF(v_rule.config ->> p_reason_code, '')::numeric;
    IF v_delta IS NULL OR v_delta <= 0 THEN
        INSERT INTO public.xp_events_log (user_id, match_id, reason_code, idempotency_key, outcome, detail, actor_id)
        VALUES (p_user_id, p_match_id, p_reason_code, p_idempotency_key, 'inactive_rule', 'rule_amount_unset', v_actor);
        RETURN jsonb_build_object('ok', true, 'granted', false, 'reason', 'rule_amount_unset', 'delta', 0);
    END IF;

    INSERT INTO public.xp_ledger (
        user_id, match_id, delta, reason_code, rule_version,
        idempotency_key, note, source_ref, status, created_by
    )
    VALUES (
        p_user_id, p_match_id, v_delta, p_reason_code, v_rule.version,
        p_idempotency_key, p_note, p_source_ref, 'applied', v_actor
    )
    ON CONFLICT (idempotency_key) DO NOTHING
    RETURNING id INTO v_entry_id;

    IF v_entry_id IS NULL THEN
        INSERT INTO public.xp_events_log (user_id, match_id, reason_code, idempotency_key, outcome, detail, actor_id)
        VALUES (p_user_id, p_match_id, p_reason_code, p_idempotency_key, 'duplicate', 'idempotency_conflict', v_actor);
        RETURN jsonb_build_object('ok', true, 'granted', false, 'duplicate', true, 'delta', 0);
    END IF;

    INSERT INTO public.xp_events_log (user_id, match_id, reason_code, idempotency_key, outcome, detail, actor_id)
    VALUES (p_user_id, p_match_id, p_reason_code, p_idempotency_key, 'granted', 'delta=' || v_delta, v_actor);

    RETURN jsonb_build_object('ok', true, 'granted', true, 'entry_id', v_entry_id, 'delta', v_delta, 'rule_version', v_rule.version);
END;
$$;

REVOKE ALL ON FUNCTION public.grant_xp_event(UUID, TEXT, TEXT, UUID, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.grant_xp_event(UUID, TEXT, TEXT, UUID, TEXT, TEXT) TO authenticated;

-- 5. Ajuste compensatorio auditado (solo admin, nunca borra ni edita histórico)
CREATE OR REPLACE FUNCTION public.adjust_user_xp(
    p_user_id UUID,
    p_delta NUMERIC,
    p_reason TEXT,
    p_idempotency_key TEXT,
    p_reverses_entry_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_actor UUID := (SELECT auth.uid());
    v_entry_id UUID;
BEGIN
    IF private.current_app_role() <> 'admin' THEN
        RAISE EXCEPTION 'Solo administradores pueden realizar ajustes de XP';
    END IF;
    IF p_user_id IS NULL OR p_delta IS NULL OR p_delta = 0 THEN
        RAISE EXCEPTION 'Usuario e importe delta distinto de 0 son obligatorios';
    END IF;
    IF p_reason IS NULL OR char_length(trim(p_reason)) < 3 THEN
        RAISE EXCEPTION 'Debes indicar un motivo válido para el ajuste';
    END IF;
    IF p_idempotency_key IS NULL OR trim(p_idempotency_key) = '' THEN
        RAISE EXCEPTION 'idempotency_key es obligatoria';
    END IF;

    INSERT INTO public.xp_ledger (
        user_id, delta, reason_code, reverses_entry_id, idempotency_key, note, status, created_by
    )
    VALUES (
        p_user_id, ROUND(p_delta, 2),
        CASE WHEN p_reverses_entry_id IS NOT NULL THEN 'reversal' ELSE 'manual_adjustment' END,
        p_reverses_entry_id, p_idempotency_key, trim(p_reason), 'applied', v_actor
    )
    ON CONFLICT (idempotency_key) DO NOTHING
    RETURNING id INTO v_entry_id;

    IF v_entry_id IS NULL THEN
        RETURN jsonb_build_object('ok', true, 'duplicate', true);
    END IF;

    INSERT INTO public.audit_logs (actor_id, entity, entity_id, action, payload)
    VALUES (v_actor, 'xp_ledger', v_entry_id, 'adjust_xp', jsonb_build_object('target_user', p_user_id, 'delta', ROUND(p_delta, 2), 'reason', trim(p_reason), 'reverses', p_reverses_entry_id));

    RETURN jsonb_build_object('ok', true, 'duplicate', false, 'entry_id', v_entry_id);
END;
$$;

REVOKE ALL ON FUNCTION public.adjust_user_xp(UUID, NUMERIC, TEXT, TEXT, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.adjust_user_xp(UUID, NUMERIC, TEXT, TEXT, UUID) TO authenticated;

-- 6. Resumen de XP y rango calculado en servidor
CREATE OR REPLACE FUNCTION public.get_user_xp_summary(p_user_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_actor UUID := (SELECT auth.uid());
    v_role TEXT := private.current_app_role();
    v_total NUMERIC(12, 2);
    v_system_active BOOLEAN;
    v_curr_rank JSONB;
    v_next_rank JSONB;
    v_events JSONB;
BEGIN
    IF v_actor IS NULL OR (v_actor <> p_user_id AND v_role NOT IN ('admin', 'jefe_operaciones')) THEN
        RAISE EXCEPTION 'No autorizado para consultar el historial XP de este usuario';
    END IF;

    SELECT EXISTS (SELECT 1 FROM public.xp_rules WHERE is_active = true) INTO v_system_active;

    SELECT COALESCE(SUM(delta), 0) INTO v_total
    FROM public.xp_ledger
    WHERE user_id = p_user_id;

    SELECT to_jsonb(r) INTO v_curr_rank
    FROM public.rank_definitions r
    WHERE r.is_active = true AND r.min_xp <= v_total
    ORDER BY r.min_xp DESC, r.sort_order DESC
    LIMIT 1;

    SELECT to_jsonb(r) INTO v_next_rank
    FROM public.rank_definitions r
    WHERE r.is_active = true AND r.min_xp > v_total
    ORDER BY r.min_xp ASC, r.sort_order ASC
    LIMIT 1;

    SELECT COALESCE(jsonb_agg(e ORDER BY e.created_at DESC), '[]'::jsonb) INTO v_events
    FROM (
        SELECT id, reason_code, delta, match_id, note, source_ref, rule_version, created_at
        FROM public.xp_ledger
        WHERE user_id = p_user_id
        ORDER BY created_at DESC
        LIMIT 25
    ) e;

    RETURN jsonb_build_object(
        'user_id', p_user_id,
        'total_xp', v_total,
        'system_active', v_system_active,
        'current_rank', v_curr_rank,
        'next_rank', v_next_rank,
        'events', v_events
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_user_xp_summary(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_user_xp_summary(UUID) TO authenticated;

-- 7. Actualización auditada de reglas XP (impide activar si asistencia no supera a secundarias)
CREATE OR REPLACE FUNCTION public.update_xp_rule_config(
    p_version TEXT,
    p_config JSONB,
    p_is_active BOOLEAN DEFAULT false
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_actor UUID := (SELECT auth.uid());
    v_att NUMERIC;
    v_other NUMERIC;
    v_k TEXT;
BEGIN
    IF private.current_app_role() <> 'admin' THEN
        RAISE EXCEPTION 'Solo administradores pueden modificar reglas XP';
    END IF;

    IF p_is_active THEN
        v_att := NULLIF(p_config ->> 'match_attendance', '')::numeric;
        IF v_att IS NULL OR v_att <= 0 THEN
            RAISE EXCEPTION 'Para activar una regla XP debes definir match_attendance > 0';
        END IF;
        FOREACH v_k IN ARRAY ARRAY['mission_complete', 'match_objective', 'match_confirm', 'match_enroll', 'photo_comment', 'match_comment'] LOOP
            v_other := NULLIF(p_config ->> v_k, '')::numeric;
            IF v_other IS NOT NULL AND v_other >= v_att THEN
                RAISE EXCEPTION 'Jerarquía inválida: match_attendance (%) debe ser estrictamente mayor que % (%)', v_att, v_k, v_other;
            END IF;
        END LOOP;
        UPDATE public.xp_rules SET is_active = false WHERE version <> p_version;
    END IF;

    INSERT INTO public.xp_rules (version, description, config, is_active)
    VALUES (p_version, 'Configuración XP actualizada desde administración', p_config, p_is_active)
    ON CONFLICT (version) DO UPDATE
        SET config = EXCLUDED.config,
            is_active = EXCLUDED.is_active;

    INSERT INTO public.audit_logs (actor_id, entity, entity_id, action, payload)
    VALUES (v_actor, 'xp_rules', NULL, 'update_xp_rule', jsonb_build_object('version', p_version, 'is_active', p_is_active, 'config', p_config));

    RETURN jsonb_build_object('ok', true, 'version', p_version, 'is_active', p_is_active);
END;
$$;

REVOKE ALL ON FUNCTION public.update_xp_rule_config(TEXT, JSONB, BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.update_xp_rule_config(TEXT, JSONB, BOOLEAN) TO authenticated;
