-- ============================================================================
-- AGOGE ELITE — MIGRACIÓN 06: Integración Atómica de Partidas, Asistencia y XP (V137)
-- Requiere Migraciones 01–05.
-- Naturaleza: 100% aditiva / idempotente.
-- NO modifica tablas ni saldos económicos.
-- NO modifica valores aprobados de XP v1 (100/40/15/10/3/3, tope 5 XP/24h).
-- NO concede XP retroactiva.
-- ============================================================================

-- 1. Ampliación mínima de grant_xp_event() para permitir 'match_confirm'
--    cuando el propio usuario confirma una inscripción real (confirmed/attended).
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
        RETURN jsonb_build_object('ok', false, 'granted', false, 'reason', 'guest_no_xp', 'delta', 0);
    END IF;

    IF p_idempotency_key IS NULL OR trim(p_idempotency_key) = '' THEN
        RAISE EXCEPTION 'idempotency_key es obligatoria';
    END IF;

    -- Autorización estricta en servidor
    IF v_role NOT IN ('admin', 'jefe_operaciones', 'secretario') THEN
        IF v_actor IS NULL OR v_actor <> p_user_id OR p_reason_code NOT IN ('photo_comment', 'match_comment', 'match_enroll', 'match_confirm') THEN
            INSERT INTO public.xp_events_log (user_id, match_id, reason_code, idempotency_key, outcome, detail, actor_id)
            VALUES (p_user_id, p_match_id, p_reason_code, p_idempotency_key, 'rejected', 'unauthorized_actor', v_actor);
            RAISE EXCEPTION 'No autorizado para registrar este evento XP';
        END IF;
    END IF;

    -- Inscripción / confirmación exigen partida real e inscripción activa (no cancelled / waitlist)
    IF p_reason_code = 'match_enroll' THEN
        IF p_match_id IS NULL OR NOT EXISTS (
            SELECT 1 FROM public.match_registrations
            WHERE match_id = p_match_id AND user_id = p_user_id AND status IN ('enrolled', 'confirmed', 'attended')
        ) THEN
            INSERT INTO public.xp_events_log (user_id, match_id, reason_code, idempotency_key, outcome, detail, actor_id)
            VALUES (p_user_id, p_match_id, p_reason_code, p_idempotency_key, 'rejected', 'no_active_enrollment', v_actor);
            RETURN jsonb_build_object('ok', false, 'granted', false, 'reason', 'no_active_enrollment', 'delta', 0);
        END IF;
    END IF;

    IF p_reason_code = 'match_confirm' THEN
        IF p_match_id IS NULL OR NOT EXISTS (
            SELECT 1 FROM public.match_registrations
            WHERE match_id = p_match_id AND user_id = p_user_id AND status IN ('confirmed', 'attended')
        ) THEN
            INSERT INTO public.xp_events_log (user_id, match_id, reason_code, idempotency_key, outcome, detail, actor_id)
            VALUES (p_user_id, p_match_id, p_reason_code, p_idempotency_key, 'rejected', 'not_confirmed', v_actor);
            RETURN jsonb_build_object('ok', false, 'granted', false, 'reason', 'not_confirmed', 'delta', 0);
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
            RETURN jsonb_build_object('ok', false, 'granted', false, 'reason', 'no_verified_attendance', 'delta', 0);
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

-- 2. Inscripción atómica con control de aforo, lista de espera y XP (solo si status = 'enrolled')
CREATE OR REPLACE FUNCTION public.enroll_in_match_v2(
    p_match_id UUID,
    p_gear TEXT DEFAULT 'own'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_uid UUID := (SELECT auth.uid());
    v_match public.matches%ROWTYPE;
    v_existing public.match_registrations%ROWTYPE;
    v_active_count INTEGER;
    v_wait_pos INTEGER := NULL;
    v_status TEXT;
    v_reg_id UUID;
    v_xp JSONB := jsonb_build_object('granted', false, 'delta', 0);
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Debes iniciar sesión para inscribirte en una partida';
    END IF;

    SELECT * INTO v_match FROM public.matches WHERE id = p_match_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Partida no encontrada';
    END IF;
    IF v_match.status <> 'active' THEN
        RAISE EXCEPTION 'La partida no está abierta para inscripciones (estado: %)', v_match.status;
    END IF;

    SELECT * INTO v_existing
    FROM public.match_registrations
    WHERE match_id = p_match_id AND user_id = v_uid AND status <> 'cancelled'
    FOR UPDATE;

    IF FOUND THEN
        RETURN jsonb_build_object(
            'ok', true,
            'already_enrolled', true,
            'registration_id', v_existing.id,
            'status', v_existing.status,
            'waitlist_position', v_existing.waitlist_position,
            'xp_granted', 0
        );
    END IF;

    SELECT COUNT(*) INTO v_active_count
    FROM public.match_registrations
    WHERE match_id = p_match_id AND status IN ('enrolled', 'confirmed', 'attended');

    IF v_active_count < v_match.max_capacity THEN
        v_status := 'enrolled';
    ELSE
        v_status := 'waitlist';
        SELECT COALESCE(MAX(waitlist_position), 0) + 1 INTO v_wait_pos
        FROM public.match_registrations
        WHERE match_id = p_match_id AND status = 'waitlist';
    END IF;

    INSERT INTO public.match_registrations (match_id, user_id, gear, status, waitlist_position)
    VALUES (p_match_id, v_uid, COALESCE(NULLIF(trim(p_gear), ''), 'own'), v_status, v_wait_pos)
    RETURNING id INTO v_reg_id;

    -- Solo concede XP de inscripción si ocupa plaza real (no lista de espera)
    IF v_status = 'enrolled' THEN
        v_xp := public.grant_xp_event(
            v_uid,
            'match_enroll',
            'enroll:' || p_match_id || ':' || v_uid,
            p_match_id,
            'Inscripción en partida ' || COALESCE(v_match.title, ''),
            'match_registrations:' || v_reg_id
        );
    END IF;

    INSERT INTO public.audit_logs (actor_id, entity, entity_id, action, payload)
    VALUES (v_uid, 'match_registrations', v_reg_id, 'enroll_v2', jsonb_build_object('match_id', p_match_id, 'status', v_status, 'xp_granted', COALESCE((v_xp ->> 'delta')::numeric, 0)));

    RETURN jsonb_build_object(
        'ok', true,
        'already_enrolled', false,
        'registration_id', v_reg_id,
        'status', v_status,
        'waitlist_position', v_wait_pos,
        'xp_granted', COALESCE((v_xp ->> 'delta')::numeric, 0),
        'xp_result', v_xp
    );
END;
$$;

REVOKE ALL ON FUNCTION public.enroll_in_match_v2(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.enroll_in_match_v2(UUID, TEXT) TO authenticated;

-- 3. Confirmación de participación (enrolled -> confirmed) + XP atómica (15 XP)
CREATE OR REPLACE FUNCTION public.confirm_match_registration_v2(
    p_registration_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_actor UUID := (SELECT auth.uid());
    v_role TEXT := private.current_app_role();
    v_reg public.match_registrations%ROWTYPE;
    v_xp JSONB := jsonb_build_object('granted', false, 'delta', 0);
BEGIN
    SELECT * INTO v_reg FROM public.match_registrations WHERE id = p_registration_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Inscripción no encontrada';
    END IF;

    IF v_role NOT IN ('admin', 'jefe_operaciones', 'secretario') AND (v_actor IS NULL OR v_actor <> v_reg.user_id) THEN
        RAISE EXCEPTION 'No autorizado para confirmar esta inscripción';
    END IF;

    IF v_reg.status IN ('confirmed', 'attended') THEN
        RETURN jsonb_build_object(
            'ok', true,
            'already_confirmed', true,
            'registration_id', v_reg.id,
            'status', v_reg.status,
            'xp_granted', 0
        );
    END IF;

    IF v_reg.status <> 'enrolled' THEN
        RAISE EXCEPTION 'Solo una inscripción en estado enrolled puede confirmarse (actual: %)', v_reg.status;
    END IF;

    UPDATE public.match_registrations
    SET status = 'confirmed',
        updated_at = NOW()
    WHERE id = v_reg.id;

    -- Invitados no reciben XP
    IF v_reg.user_id IS NOT NULL THEN
        v_xp := public.grant_xp_event(
            v_reg.user_id,
            'match_confirm',
            'confirm:' || v_reg.match_id || ':' || v_reg.user_id,
            v_reg.match_id,
            'Confirmación de asistencia a partida',
            'match_registrations:' || v_reg.id
        );
    END IF;

    INSERT INTO public.audit_logs (actor_id, entity, entity_id, action, payload)
    VALUES (v_actor, 'match_registrations', v_reg.id, 'confirm_registration_v2', jsonb_build_object('xp_granted', COALESCE((v_xp ->> 'delta')::numeric, 0)));

    RETURN jsonb_build_object(
        'ok', true,
        'already_confirmed', false,
        'registration_id', v_reg.id,
        'status', 'confirmed',
        'xp_granted', COALESCE((v_xp ->> 'delta')::numeric, 0),
        'xp_result', v_xp
    );
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_match_registration_v2(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.confirm_match_registration_v2(UUID) TO authenticated;

-- 4. Upgrade atómico de confirm_match_attendance(): status='attended' + 100 XP en la MISMA transacción
CREATE OR REPLACE FUNCTION public.confirm_match_attendance(
    p_registration_id UUID,
    p_method TEXT DEFAULT 'manual'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_reg public.match_registrations%ROWTYPE;
    v_actor UUID := (SELECT auth.uid());
    v_xp JSONB := jsonb_build_object('granted', false, 'delta', 0);
BEGIN
    IF private.current_app_role() NOT IN ('admin', 'jefe_operaciones', 'secretario') THEN
        RAISE EXCEPTION 'No autorizado para confirmar asistencia';
    END IF;
    IF p_method NOT IN ('qr', 'manual') THEN
        RAISE EXCEPTION 'Método de check-in inválido';
    END IF;

    SELECT * INTO v_reg FROM public.match_registrations WHERE id = p_registration_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Inscripción no encontrada';
    END IF;

    IF v_reg.status = 'attended' THEN
        RETURN jsonb_build_object(
            'ok', true,
            'already_attended', true,
            'registration_id', v_reg.id,
            'xp_granted', 0
        );
    END IF;

    IF v_reg.status = 'waitlist' THEN
        IF v_reg.user_id IS NOT NULL THEN
            INSERT INTO public.xp_events_log (user_id, match_id, reason_code, idempotency_key, outcome, detail, actor_id)
            VALUES (v_reg.user_id, v_reg.match_id, 'match_attendance', 'attendance:' || v_reg.match_id || ':' || v_reg.user_id, 'rejected', 'waitlist_cannot_checkin', v_actor);
        END IF;
        RAISE EXCEPTION 'La inscripción está en lista de espera: debe promocionarse antes de confirmar asistencia';
    END IF;

    IF v_reg.status NOT IN ('enrolled', 'confirmed') THEN
        IF v_reg.user_id IS NOT NULL THEN
            INSERT INTO public.xp_events_log (user_id, match_id, reason_code, idempotency_key, outcome, detail, actor_id)
            VALUES (v_reg.user_id, v_reg.match_id, 'match_attendance', 'attendance:' || v_reg.match_id || ':' || v_reg.user_id, 'rejected', 'invalid_status:' || v_reg.status, v_actor);
        END IF;
        RAISE EXCEPTION 'Estado no válido para confirmar asistencia: %', v_reg.status;
    END IF;

    UPDATE public.match_registrations
    SET status = 'attended',
        attended_at = NOW(),
        check_in_method = p_method,
        checked_in_by = v_actor,
        updated_at = NOW()
    WHERE id = v_reg.id;

    -- Concesión atómica de XP en la MISMA transacción (solo usuarios registrados; invitados = 0 XP)
    IF v_reg.user_id IS NOT NULL THEN
        v_xp := public.grant_xp_event(
            v_reg.user_id,
            'match_attendance',
            'attendance:' || v_reg.match_id || ':' || v_reg.user_id,
            v_reg.match_id,
            'Asistencia verificada (' || p_method || ')',
            'match_registrations:' || v_reg.id
        );
    END IF;

    INSERT INTO public.audit_logs (actor_id, entity, entity_id, action, payload)
    VALUES (v_actor, 'match_registrations', v_reg.id, 'confirm_attendance', jsonb_build_object(
        'method', p_method,
        'match_id', v_reg.match_id,
        'is_guest', (v_reg.user_id IS NULL),
        'xp_granted', COALESCE((v_xp ->> 'delta')::numeric, 0)
    ));

    RETURN jsonb_build_object(
        'ok', true,
        'already_attended', false,
        'registration_id', v_reg.id,
        'match_id', v_reg.match_id,
        'is_guest', (v_reg.user_id IS NULL),
        'xp_granted', COALESCE((v_xp ->> 'delta')::numeric, 0),
        'xp_result', v_xp
    );
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_match_attendance(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.confirm_match_attendance(UUID, TEXT) TO authenticated;

-- 5. Check-in QR por (match_id, user_id): exige inscripción válida y delega atómicamente
CREATE OR REPLACE FUNCTION public.check_in_user_by_qr_v2(
    p_match_id UUID,
    p_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_actor UUID := (SELECT auth.uid());
    v_reg_id UUID;
BEGIN
    IF private.current_app_role() NOT IN ('admin', 'jefe_operaciones', 'secretario') THEN
        RAISE EXCEPTION 'No autorizado para realizar check-in QR';
    END IF;

    SELECT id INTO v_reg_id
    FROM public.match_registrations
    WHERE match_id = p_match_id
      AND user_id = p_user_id
      AND status <> 'cancelled'
    ORDER BY created_at DESC
    LIMIT 1;

    IF v_reg_id IS NULL THEN
        INSERT INTO public.xp_events_log (user_id, match_id, reason_code, idempotency_key, outcome, detail, actor_id)
        VALUES (p_user_id, p_match_id, 'match_attendance', 'qr:' || COALESCE(p_match_id::text, 'none') || ':' || COALESCE(p_user_id::text, 'none'), 'rejected', 'no_valid_enrollment_for_qr', v_actor);
        RAISE EXCEPTION 'El jugador no tiene una inscripción válida en esta partida';
    END IF;

    RETURN public.confirm_match_attendance(v_reg_id, 'qr');
END;
$$;

REVOKE ALL ON FUNCTION public.check_in_user_by_qr_v2(UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.check_in_user_by_qr_v2(UUID, UUID) TO authenticated;

-- 6. Misión u objetivo completado (40 XP, exige asistencia verificada)
CREATE OR REPLACE FUNCTION public.grant_mission_objective_xp_v2(
    p_match_id UUID,
    p_user_id UUID,
    p_objective_key TEXT,
    p_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_key TEXT := trim(COALESCE(p_objective_key, ''));
BEGIN
    IF private.current_app_role() NOT IN ('admin', 'jefe_operaciones') THEN
        RAISE EXCEPTION 'Solo admin o jefe_operaciones pueden acreditar objetivos de misión';
    END IF;
    IF v_key = '' THEN
        RAISE EXCEPTION 'Debes especificar el identificador del objetivo';
    END IF;

    RETURN public.grant_xp_event(
        p_user_id,
        'match_objective',
        'obj:' || p_match_id || ':' || p_user_id || ':' || lower(v_key),
        p_match_id,
        COALESCE(NULLIF(trim(p_note), ''), 'Objetivo completado: ' || v_key),
        'objective:' || lower(v_key)
    );
END;
$$;

REVOKE ALL ON FUNCTION public.grant_mission_objective_xp_v2(UUID, UUID, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.grant_mission_objective_xp_v2(UUID, UUID, TEXT, TEXT) TO authenticated;

-- 7. Comentario en partida o fotografía con XP automática (3 XP, tope conjunto 5 XP/24h)
CREATE OR REPLACE FUNCTION public.add_comment_with_xp_v2(
    p_match_id UUID DEFAULT NULL,
    p_photo_id UUID DEFAULT NULL,
    p_body TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_uid UUID := (SELECT auth.uid());
    v_body TEXT := trim(COALESCE(p_body, ''));
    v_comment_id UUID;
    v_reason TEXT;
    v_idem TEXT;
    v_xp JSONB;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'Debes iniciar sesión para comentar';
    END IF;
    IF p_match_id IS NULL AND p_photo_id IS NULL THEN
        RAISE EXCEPTION 'El comentario debe estar asociado a una partida o fotografía';
    END IF;
    IF char_length(v_body) < 1 OR char_length(v_body) > 1000 THEN
        RAISE EXCEPTION 'El comentario debe tener entre 1 y 1000 caracteres';
    END IF;

    INSERT INTO public.match_comments (match_id, photo_id, user_id, body, status)
    VALUES (p_match_id, p_photo_id, v_uid, v_body, 'active')
    RETURNING id INTO v_comment_id;

    IF p_photo_id IS NOT NULL THEN
        v_reason := 'photo_comment';
        v_idem := 'comment:photo:' || p_photo_id || ':' || v_uid;
    ELSE
        v_reason := 'match_comment';
        v_idem := 'comment:match:' || p_match_id || ':' || v_uid;
    END IF;

    v_xp := public.grant_xp_event(
        v_uid,
        v_reason,
        v_idem,
        p_match_id,
        'Comentario en ' || CASE WHEN p_photo_id IS NOT NULL THEN 'fotografía' ELSE 'partida' END,
        'match_comments:' || v_comment_id
    );

    RETURN jsonb_build_object(
        'ok', true,
        'comment_id', v_comment_id,
        'xp_granted', COALESCE((v_xp ->> 'delta')::numeric, 0),
        'xp_result', v_xp
    );
END;
$$;

REVOKE ALL ON FUNCTION public.add_comment_with_xp_v2(UUID, UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.add_comment_with_xp_v2(UUID, UUID, TEXT) TO authenticated;
