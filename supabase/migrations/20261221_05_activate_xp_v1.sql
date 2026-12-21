-- ============================================================================
-- AGOGE ELITE — MIGRACIÓN 05: Endurecimiento y Activación XP V1 (V136)
-- Requiere Migraciones 01–04.
-- Corrige:
--   1) match_attendance / mission_complete / match_objective EXIGEN p_match_id
--      no nulo y check-in real verificado (status = 'attended').
--   2) Tope conjunto de comentarios/fotografías = 5 XP cada 24h (antes: 5 eventos).
-- Activa xp_rules 'v1' y rank_definitions aprobados sin conceder XP retroactiva
-- ni tocar ninguna tabla o saldo económico.
-- ============================================================================

-- 1. Endurecer grant_xp_event()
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
    v_recent_comment_xp NUMERIC(10, 2);
    v_role TEXT := private.current_app_role();
BEGIN
    -- Invitados no reciben XP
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

    -- Asistencia / misión / objetivo EXIGEN partida real + check-in verificado en servidor
    IF p_reason_code IN ('match_attendance', 'mission_complete', 'match_objective') THEN
        IF p_match_id IS NULL OR NOT EXISTS (
            SELECT 1 FROM public.match_registrations
            WHERE match_id = p_match_id AND user_id = p_user_id AND status = 'attended'
        ) THEN
            INSERT INTO public.xp_events_log (user_id, match_id, reason_code, idempotency_key, outcome, detail, actor_id)
            VALUES (p_user_id, p_match_id, p_reason_code, p_idempotency_key, 'rejected', 'no_verified_attendance', v_actor);
            RETURN jsonb_build_object('ok', false, 'reason', 'no_verified_attendance', 'delta', 0);
        END IF;
    END IF;

    -- Regla activa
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

    -- Límite diario conjunto de comentarios y fotografías: máximo 5 XP cada 24h
    IF p_reason_code IN ('photo_comment', 'match_comment') THEN
        SELECT COALESCE(SUM(delta), 0) INTO v_recent_comment_xp
        FROM public.xp_ledger
        WHERE user_id = p_user_id
          AND reason_code IN ('photo_comment', 'match_comment')
          AND status = 'applied'
          AND created_at > NOW() - INTERVAL '24 hours';
        IF (v_recent_comment_xp + v_delta) > 5 THEN
            INSERT INTO public.xp_events_log (user_id, match_id, reason_code, idempotency_key, outcome, detail, actor_id)
            VALUES (p_user_id, p_match_id, p_reason_code, p_idempotency_key, 'rejected', 'comment_daily_xp_cap_5', v_actor);
            RETURN jsonb_build_object('ok', true, 'granted', false, 'reason', 'comment_daily_xp_cap_5', 'delta', 0);
        END IF;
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

-- 2. Desactivar borrador y activar regla oficial v1 (valores aprobados)
UPDATE public.xp_rules SET is_active = false WHERE version <> 'v1';

INSERT INTO public.xp_rules (version, description, config, is_active)
VALUES (
    'v1',
    'Escala oficial aprobada XP v1 (tope conjunto 5 XP/24h en comentarios y fotos; invitados 0 XP).',
    jsonb_build_object(
        'match_attendance', 100,
        'mission_complete', 40,
        'match_objective', 40,
        'match_confirm', 15,
        'match_enroll', 10,
        'photo_comment', 3,
        'match_comment', 3,
        'guests_earn_xp', false,
        'comment_daily_xp_cap', 5
    ),
    true
)
ON CONFLICT (version) DO UPDATE
    SET description = EXCLUDED.description,
        config = EXCLUDED.config,
        is_active = true;

-- 3. Configurar y activar rangos aprobados
INSERT INTO public.rank_definitions (code, label, description, icon, min_xp, rule_version, sort_order, is_active)
VALUES
    ('recluta',    'Recluta',             'Inicio en Agoge Elite',              'fa-shield-alt', 0,    'v1', 1, true),
    ('operador',   'Operador',            'Participación regular verificada',   'fa-crosshairs', 300,  'v1', 2, true),
    ('veterano',   'Veterano',            'Constancia probada en operaciones',  'fa-medal',      1000, 'v1', 3, true),
    ('comandante', 'Comandante / Élite',  'Máximo rango táctico de campaña',    'fa-crown',      2500, 'v1', 4, true)
ON CONFLICT (code) DO UPDATE
    SET label = EXCLUDED.label,
        description = EXCLUDED.description,
        icon = EXCLUDED.icon,
        min_xp = EXCLUDED.min_xp,
        rule_version = EXCLUDED.rule_version,
        sort_order = EXCLUDED.sort_order,
        is_active = true;
