-- ============================================================================
-- AGOGE ELITE — MIGRACIÓN 11: Catálogo Comercial (HOPLITA/LEGIÓN/ÁGORA/ÁGUILA)
-- y Gestión Manual de Personas sin Cuenta
-- Requiere Migraciones 01–10.
-- Naturaleza: 100% aditiva. No altera saldos, bonos históricos ni usuarios reales.
-- ============================================================================

-- 1. CATÁLOGO COMERCIAL OFICIAL (única fuente de verdad en BD)
CREATE TABLE IF NOT EXISTS public.product_catalog (
    code TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('plan', 'bonus')),
    price NUMERIC(12, 2) NOT NULL CHECK (price >= 0),
    sessions_included INTEGER NOT NULL DEFAULT 4 CHECK (sessions_included > 0),
    min_titulares INTEGER NOT NULL DEFAULT 1 CHECK (min_titulares >= 1),
    allowed_days INTEGER[] NOT NULL, -- PostgreSQL EXTRACT(DOW): 0=Dom, 1=Lun .. 6=Sáb
    allowed_days_label TEXT NOT NULL,
    is_weekly_non_cumulative BOOLEAN NOT NULL DEFAULT false,
    extra_participant_price NUMERIC(12, 2) NOT NULL DEFAULT 0,
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.product_catalog (
    code, name, kind, price, sessions_included, min_titulares,
    allowed_days, allowed_days_label, is_weekly_non_cumulative, extra_participant_price
) VALUES
    ('plan_hoplita', 'PLAN HOPLITA', 'plan',  25.00, 4, 6, ARRAY[1,2,3,4,5],   'Lunes a Viernes',             true,  10.00),
    ('plan_legion',  'PLAN LEGIÓN',  'plan',  32.00, 4, 6, ARRAY[6],           'Exclusivamente Sábados',      true,  10.00),
    ('bono_agora',   'BONO ÁGORA',   'bonus', 35.00, 4, 1, ARRAY[1,2,3,4,5,6], 'Lunes a Sábado (no domingos)', false, 0.00),
    ('bono_aguila',  'BONO ÁGUILA',  'bonus', 50.00, 4, 1, ARRAY[0],           'Exclusivamente Domingos',     false, 0.00)
ON CONFLICT (code) DO UPDATE SET
    name = EXCLUDED.name,
    kind = EXCLUDED.kind,
    price = EXCLUDED.price,
    sessions_included = EXCLUDED.sessions_included,
    min_titulares = EXCLUDED.min_titulares,
    allowed_days = EXCLUDED.allowed_days,
    allowed_days_label = EXCLUDED.allowed_days_label,
    is_weekly_non_cumulative = EXCLUDED.is_weekly_non_cumulative,
    extra_participant_price = EXCLUDED.extra_participant_price,
    is_active = true;

ALTER TABLE public.product_catalog ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "product_catalog_select_public" ON public.product_catalog;
CREATE POLICY "product_catalog_select_public" ON public.product_catalog
    FOR SELECT TO anon, authenticated
    USING (is_active = true);

-- 2. AMPLIAR public.guests PARA GESTIÓN MANUAL DE PERSONAS SIN CUENTA (sin tabla paralela)
ALTER TABLE public.guests
    ADD COLUMN IF NOT EXISTS first_name TEXT,
    ADD COLUMN IF NOT EXISTS last_name TEXT,
    ADD COLUMN IF NOT EXISTS notes TEXT,
    ADD COLUMN IF NOT EXISTS linked_user_id UUID REFERENCES public.users(id),
    ADD COLUMN IF NOT EXISTS linked_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS linked_by UUID REFERENCES public.users(id);

CREATE INDEX IF NOT EXISTS idx_guests_linked_user ON public.guests(linked_user_id) WHERE linked_user_id IS NOT NULL;

-- 3. AMPLIAR public.bonuses PARA SOPORTAR PLANES, BONOS, TITULAR SIN CUENTA Y ESTADOS DE PAGO
ALTER TABLE public.bonuses
    ADD COLUMN IF NOT EXISTS product_code TEXT REFERENCES public.product_catalog(code),
    ADD COLUMN IF NOT EXISTS product_kind TEXT CHECK (product_kind IN ('plan', 'bonus')),
    ADD COLUMN IF NOT EXISTS holder_guest_id UUID REFERENCES public.guests(id),
    ADD COLUMN IF NOT EXISTS payment_status TEXT NOT NULL DEFAULT 'paid' CHECK (payment_status IN ('paid', 'pending', 'free', 'manual')),
    ADD COLUMN IF NOT EXISTS start_date DATE,
    ADD COLUMN IF NOT EXISTS sessions_lost INTEGER NOT NULL DEFAULT 0 CHECK (sessions_lost >= 0),
    ADD COLUMN IF NOT EXISTS week_state JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS assignment_note TEXT,
    ADD COLUMN IF NOT EXISTS idempotency_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_bonuses_idempotency
    ON public.bonuses(idempotency_key)
    WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_bonuses_holder_guest ON public.bonuses(holder_guest_id) WHERE holder_guest_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_bonuses_product_code ON public.bonuses(product_code) WHERE product_code IS NOT NULL;

-- Ampliar tipos permitidos en bonus_movements para registrar pérdidas semanales y adicionales
ALTER TABLE public.bonus_movements DROP CONSTRAINT IF EXISTS bonus_movements_kind_check;
ALTER TABLE public.bonus_movements
    ADD CONSTRAINT bonus_movements_kind_check
    CHECK (kind IN ('purchase', 'consume', 'expire', 'reactivate', 'refund', 'void', 'legacy_session', 'forfeit_week', 'additional_participant'));

-- 4. RPC: CREAR PERSONA MANUALMENTE SIN CUENTA (correo opcional)
CREATE OR REPLACE FUNCTION public.create_manual_person_v2(
    p_first_name TEXT,
    p_last_name TEXT DEFAULT '',
    p_phone TEXT DEFAULT NULL,
    p_email TEXT DEFAULT NULL,
    p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_actor UUID := (SELECT auth.uid());
    v_first TEXT := trim(COALESCE(p_first_name, ''));
    v_last TEXT := trim(COALESCE(p_last_name, ''));
    v_display TEXT;
    v_norm_phone TEXT := NULLIF(regexp_replace(COALESCE(p_phone, ''), '[^0-9+]', '', 'g'), '');
    v_norm_email TEXT := NULLIF(lower(trim(COALESCE(p_email, ''))), '');
    v_id UUID;
BEGIN
    IF private.current_app_role() NOT IN ('admin', 'secretario', 'jefe_operaciones') THEN
        RAISE EXCEPTION 'No autorizado para registrar personas';
    END IF;
    IF v_first = '' THEN
        RAISE EXCEPTION 'El nombre es obligatorio';
    END IF;

    v_display := trim(v_first || CASE WHEN v_last <> '' THEN ' ' || v_last ELSE '' END);

    INSERT INTO public.guests (display_name, first_name, last_name, normalized_phone, normalized_email, notes, invited_by, status)
    VALUES (v_display, v_first, NULLIF(v_last, ''), v_norm_phone, v_norm_email, NULLIF(trim(COALESCE(p_notes, '')), ''), v_actor, 'active')
    RETURNING id INTO v_id;

    INSERT INTO public.audit_logs (actor_id, entity, entity_id, action, payload)
    VALUES (v_actor, 'guests', v_id, 'create_manual_person', jsonb_build_object('display_name', v_display));

    RETURN jsonb_build_object('ok', true, 'person_id', v_id, 'display_name', v_display);
END;
$$;

REVOKE ALL ON FUNCTION public.create_manual_person_v2(TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_manual_person_v2(TEXT, TEXT, TEXT, TEXT, TEXT) TO authenticated;

-- 5. RPC: EDITAR PERSONA MANUAL
CREATE OR REPLACE FUNCTION public.update_manual_person_v2(
    p_person_id UUID,
    p_first_name TEXT,
    p_last_name TEXT DEFAULT '',
    p_phone TEXT DEFAULT NULL,
    p_email TEXT DEFAULT NULL,
    p_notes TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_actor UUID := (SELECT auth.uid());
    v_first TEXT := trim(COALESCE(p_first_name, ''));
    v_last TEXT := trim(COALESCE(p_last_name, ''));
    v_display TEXT;
BEGIN
    IF private.current_app_role() NOT IN ('admin', 'secretario', 'jefe_operaciones') THEN
        RAISE EXCEPTION 'No autorizado para editar personas';
    END IF;
    IF v_first = '' THEN
        RAISE EXCEPTION 'El nombre es obligatorio';
    END IF;

    v_display := trim(v_first || CASE WHEN v_last <> '' THEN ' ' || v_last ELSE '' END);

    UPDATE public.guests
    SET first_name = v_first,
        last_name = NULLIF(v_last, ''),
        display_name = v_display,
        normalized_phone = NULLIF(regexp_replace(COALESCE(p_phone, ''), '[^0-9+]', '', 'g'), ''),
        normalized_email = NULLIF(lower(trim(COALESCE(p_email, ''))), ''),
        notes = NULLIF(trim(COALESCE(p_notes, '')), '')
    WHERE id = p_person_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Persona no encontrada';
    END IF;

    INSERT INTO public.audit_logs (actor_id, entity, entity_id, action, payload)
    VALUES (v_actor, 'guests', p_person_id, 'update_manual_person', jsonb_build_object('display_name', v_display));

    RETURN jsonb_build_object('ok', true, 'person_id', p_person_id, 'display_name', v_display);
END;
$$;

REVOKE ALL ON FUNCTION public.update_manual_person_v2(UUID, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_manual_person_v2(UUID, TEXT, TEXT, TEXT, TEXT, TEXT) TO authenticated;

-- 6. RPC: VINCULAR PERSONA SIN CUENTA A UNA CUENTA REGISTRADA (conservando historial y productos)
CREATE OR REPLACE FUNCTION public.link_person_to_user_v2(
    p_guest_id UUID,
    p_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_actor UUID := (SELECT auth.uid());
    v_guest public.guests%ROWTYPE;
    v_moved_bonuses INTEGER := 0;
BEGIN
    IF private.current_app_role() NOT IN ('admin', 'secretario') THEN
        RAISE EXCEPTION 'No autorizado para vincular personas';
    END IF;

    SELECT * INTO v_guest FROM public.guests WHERE id = p_guest_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Persona administrativa no encontrada';
    END IF;
    IF v_guest.linked_user_id IS NOT NULL THEN
        RETURN jsonb_build_object('ok', true, 'already_linked', true, 'linked_user_id', v_guest.linked_user_id);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.users WHERE id = p_user_id) THEN
        RAISE EXCEPTION 'Cuenta de usuario no encontrada';
    END IF;

    UPDATE public.guests
    SET linked_user_id = p_user_id,
        linked_at = NOW(),
        linked_by = v_actor,
        status = 'merged'
    WHERE id = p_guest_id;

    -- Conservar holder_guest_id para trazabilidad y asignar owner_user_id a la nueva cuenta
    UPDATE public.bonuses
    SET owner_user_id = p_user_id
    WHERE holder_guest_id = p_guest_id
      AND owner_user_id IS NULL;
    GET DIAGNOSTICS v_moved_bonuses = ROW_COUNT;

    UPDATE public.payment_obligations
    SET debtor_user_id = p_user_id
    WHERE debtor_guest_id = p_guest_id
      AND debtor_user_id IS NULL;

    INSERT INTO public.audit_logs (actor_id, entity, entity_id, action, payload)
    VALUES (v_actor, 'guests', p_guest_id, 'link_person_to_user', jsonb_build_object('user_id', p_user_id, 'linked_bonuses', v_moved_bonuses));

    RETURN jsonb_build_object('ok', true, 'already_linked', false, 'user_id', p_user_id, 'linked_bonuses', v_moved_bonuses);
END;
$$;

REVOKE ALL ON FUNCTION public.link_person_to_user_v2(UUID, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.link_person_to_user_v2(UUID, UUID) TO authenticated;

-- 7. RPC: ASIGNAR / CONTRATAR PLAN O BONO DEL CATÁLOGO OFICIAL
CREATE OR REPLACE FUNCTION public.assign_catalog_product_v2(
    p_product_code TEXT,
    p_owner_user_id UUID DEFAULT NULL,
    p_holder_guest_id UUID DEFAULT NULL,
    p_titulares_count INTEGER DEFAULT 1,
    p_payment_status TEXT DEFAULT 'paid',
    p_account_code TEXT DEFAULT 'bank',
    p_start_date DATE DEFAULT CURRENT_DATE,
    p_note TEXT DEFAULT NULL,
    p_idempotency_key TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_actor UUID := (SELECT auth.uid());
    v_prod public.product_catalog%ROWTYPE;
    v_existing public.bonuses%ROWTYPE;
    v_key TEXT := NULLIF(trim(COALESCE(p_idempotency_key, '')), '');
    v_count INTEGER := GREATEST(COALESCE(p_titulares_count, 1), 1);
    v_total NUMERIC(12, 2);
    v_per_session NUMERIC(12, 2);
    v_holder_name TEXT := '';
    v_bonus_id UUID;
BEGIN
    IF private.current_app_role() NOT IN ('admin', 'secretario') THEN
        RAISE EXCEPTION 'No autorizado para asignar planes o bonos';
    END IF;
    IF ((p_owner_user_id IS NOT NULL)::int + (p_holder_guest_id IS NOT NULL)::int) <> 1 THEN
        RAISE EXCEPTION 'Debes seleccionar exactamente una persona (con cuenta o sin cuenta)';
    END IF;
    IF p_payment_status NOT IN ('paid', 'pending', 'free', 'manual') THEN
        RAISE EXCEPTION 'Estado de pago inválido: %', p_payment_status;
    END IF;
    IF p_account_code NOT IN ('cash', 'bank') THEN
        RAISE EXCEPTION 'Cuenta inválida: %', p_account_code;
    END IF;

    SELECT * INTO v_prod FROM public.product_catalog WHERE code = p_product_code AND is_active = true;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Producto no encontrado en el catálogo: %', p_product_code;
    END IF;

    IF v_prod.kind = 'plan' AND v_count < v_prod.min_titulares THEN
        RAISE EXCEPTION '% requiere un mínimo de % participantes titulares', v_prod.name, v_prod.min_titulares;
    END IF;

    IF v_key IS NOT NULL THEN
        SELECT * INTO v_existing FROM public.bonuses WHERE idempotency_key = v_key;
        IF FOUND THEN
            RETURN jsonb_build_object('ok', true, 'duplicate', true, 'bonus_id', v_existing.id);
        END IF;
    END IF;

    IF p_owner_user_id IS NOT NULL THEN
        SELECT COALESCE(callsign, name, 'Jugador') INTO v_holder_name FROM public.users WHERE id = p_owner_user_id;
    ELSE
        SELECT display_name INTO v_holder_name FROM public.guests WHERE id = p_holder_guest_id;
    END IF;

    v_total := CASE WHEN p_payment_status = 'free' THEN 0.00 ELSE ROUND(v_prod.price * v_count, 2) END;
    v_per_session := ROUND(v_total / v_prod.sessions_included, 2);

    INSERT INTO public.bonuses (
        label, bonus_scope, owner_user_id, holder_guest_id, players,
        total_sessions, sessions_used, sessions_lost,
        price_total, price_per_session, deferred_amount, recognized_amount,
        accounting_mode, product_code, product_kind, payment_status,
        start_date, assignment_note, expiry_months, expiry_anchor, expires_at,
        status, idempotency_key, created_by
    ) VALUES (
        v_prod.name || ' — ' || COALESCE(v_holder_name, 'Titular'),
        CASE WHEN v_prod.kind = 'plan' THEN 'group' ELSE 'individual' END,
        p_owner_user_id, p_holder_guest_id, v_count,
        v_prod.sessions_included, 0, 0,
        v_total, v_per_session,
        CASE WHEN p_payment_status = 'paid' THEN v_total ELSE 0.00 END,
        0.00,
        'consumption', v_prod.code, v_prod.kind, p_payment_status,
        COALESCE(p_start_date, CURRENT_DATE), NULLIF(trim(COALESCE(p_note, '')), ''),
        NULL, NULL, NULL, -- Sin caducidad automática
        'active', v_key, v_actor
    )
    RETURNING id INTO v_bonus_id;

    INSERT INTO public.bonus_movements (bonus_id, kind, delta_sessions, recognized_amount, note, created_by)
    VALUES (
        v_bonus_id, 'purchase', v_prod.sessions_included, 0.00,
        format('Alta %s (%s) · %s tit. · %.2f €', v_prod.name, upper(p_payment_status), v_count, v_total),
        v_actor
    );

    -- Solo 'paid' genera entrada de caja/banco (como deferred_in para no duplicar al consumir)
    IF p_payment_status = 'paid' AND v_total > 0 THEN
        INSERT INTO public.account_movements (
            account_code, movement_type, amount, movement_date, affects_balance,
            source_type, source_id, note, created_by
        ) VALUES (
            p_account_code, 'deferred_in', v_total, COALESCE(p_start_date, CURRENT_DATE), true,
            v_prod.code, v_bonus_id,
            format('%s — %s (%s tit.)', v_prod.name, COALESCE(v_holder_name, ''), v_count),
            v_actor
        );
    ELSIF p_payment_status = 'pending' AND v_total > 0 THEN
        INSERT INTO public.payment_obligations (
            source_type, bonus_id, debtor_user_id, debtor_guest_id, description, amount_due, status, created_by
        ) VALUES (
            'bonus_purchase', v_bonus_id, p_owner_user_id, p_holder_guest_id,
            format('Pendiente: %s — %s', v_prod.name, COALESCE(v_holder_name, '')),
            v_total, 'pending', v_actor
        );
    END IF;

    INSERT INTO public.audit_logs (actor_id, entity, entity_id, action, payload)
    VALUES (v_actor, 'bonuses', v_bonus_id, 'assign_catalog_product', jsonb_build_object(
        'product_code', v_prod.code, 'payment_status', p_payment_status, 'titulares', v_count, 'total', v_total
    ));

    RETURN jsonb_build_object(
        'ok', true,
        'duplicate', false,
        'bonus_id', v_bonus_id,
        'product_code', v_prod.code,
        'payment_status', p_payment_status,
        'price_total', v_total
    );
END;
$$;

REVOKE ALL ON FUNCTION public.assign_catalog_product_v2(TEXT, UUID, UUID, INTEGER, TEXT, TEXT, DATE, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assign_catalog_product_v2(TEXT, UUID, UUID, INTEGER, TEXT, TEXT, DATE, TEXT, TEXT) TO authenticated;

-- 8. RPC: CONSUMO DE PLAN / BONO (valida día, semanas no acumulables, pérdida semanal y adicionales 10 €)
CREATE OR REPLACE FUNCTION public.consume_catalog_product_v2(
    p_bonus_id UUID,
    p_match_date DATE DEFAULT CURRENT_DATE,
    p_registration_id UUID DEFAULT NULL,
    p_is_additional BOOLEAN DEFAULT false,
    p_account_code TEXT DEFAULT 'cash',
    p_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_actor UUID := (SELECT auth.uid());
    v_bonus public.bonuses%ROWTYPE;
    v_prod public.product_catalog%ROWTYPE;
    v_dow INTEGER;
    v_week INTEGER;
    v_w INTEGER;
    v_lost_now INTEGER := 0;
    v_week_state JSONB;
    v_new_used INTEGER;
    v_new_lost INTEGER;
    v_new_status TEXT;
    v_session_amount NUMERIC(12, 2);
BEGIN
    IF private.current_app_role() NOT IN ('admin', 'secretario', 'jefe_operaciones') THEN
        RAISE EXCEPTION 'No autorizado para registrar consumos';
    END IF;

    SELECT * INTO v_bonus FROM public.bonuses WHERE id = p_bonus_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Producto no encontrado';
    END IF;
    IF v_bonus.product_code IS NULL THEN
        RAISE EXCEPTION 'Este bono es legacy; usa consume_bonus_session()';
    END IF;

    SELECT * INTO v_prod FROM public.product_catalog WHERE code = v_bonus.product_code;

    -- Validar día de la semana (0=Dom, 1=Lun .. 6=Sáb)
    v_dow := EXTRACT(DOW FROM p_match_date)::int;
    IF NOT (v_dow = ANY(v_prod.allowed_days)) THEN
        RAISE EXCEPTION '% no es válido este día (permitido: %)', v_prod.name, v_prod.allowed_days_label;
    END IF;

    -- Participante adicional en PLAN HOPLITA / LEGIÓN: 10 € independiente, NO consume sesiones de titulares
    IF p_is_additional THEN
        IF v_prod.kind <> 'plan' THEN
            RAISE EXCEPTION 'Los participantes adicionales solo aplican a planes mensuales (HOPLITA / LEGIÓN)';
        END IF;
        INSERT INTO public.account_movements (
            account_code, movement_type, amount, movement_date, affects_balance,
            source_type, source_id, note, created_by
        ) VALUES (
            p_account_code, 'income', v_prod.extra_participant_price, p_match_date, true,
            'plan_additional_participant', v_bonus.id,
            COALESCE(NULLIF(trim(COALESCE(p_note, '')), ''), 'Participante adicional — ' || v_prod.name),
            v_actor
        );
        INSERT INTO public.bonus_movements (bonus_id, registration_id, kind, delta_sessions, recognized_amount, note, created_by)
        VALUES (v_bonus.id, p_registration_id, 'additional_participant', 0, v_prod.extra_participant_price, COALESCE(p_note, 'Adicional 10 € (no consume plan)'), v_actor);

        RETURN jsonb_build_object(
            'ok', true,
            'is_additional', true,
            'charged_amount', v_prod.extra_participant_price,
            'sessions_used', v_bonus.sessions_used
        );
    END IF;

    -- Prevención de descuento duplicado por misma inscripción
    IF p_registration_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.bonus_movements WHERE registration_id = p_registration_id AND kind = 'consume'
    ) THEN
        RETURN jsonb_build_object('ok', true, 'duplicate', true, 'sessions_used', v_bonus.sessions_used);
    END IF;

    IF v_bonus.status <> 'active' OR (v_bonus.sessions_used + v_bonus.sessions_lost) >= v_bonus.total_sessions THEN
        RAISE EXCEPTION 'No quedan asistencias disponibles en %', v_bonus.label;
    END IF;

    v_week_state := COALESCE(v_bonus.week_state, '{}'::jsonb);

    -- Lógica exclusiva de PLANES: 1 partida por semana, semanas no acumulables
    IF v_prod.is_weekly_non_cumulative THEN
        IF p_match_date < COALESCE(v_bonus.start_date, p_match_date) THEN
            RAISE EXCEPTION 'La fecha de partida es anterior al inicio del plan';
        END IF;
        v_week := FLOOR((p_match_date - COALESCE(v_bonus.start_date, p_match_date)) / 7.0)::int + 1;
        IF v_week > v_bonus.total_sessions THEN
            RAISE EXCEPTION 'El periodo mensual de 4 semanas ha finalizado';
        END IF;
        IF v_week_state ? ('w' || v_week) THEN
            RAISE EXCEPTION 'La semana % ya fue utilizada o perdida (no acumulable)', v_week;
        END IF;

        -- Marcar como perdidas las semanas anteriores no utilizadas
        FOR v_w IN 1..(v_week - 1) LOOP
            IF NOT (v_week_state ? ('w' || v_w)) THEN
                v_week_state := jsonb_set(v_week_state, ARRAY['w' || v_w], '"lost"'::jsonb);
                v_lost_now := v_lost_now + 1;
                INSERT INTO public.bonus_movements (bonus_id, kind, delta_sessions, recognized_amount, note, created_by)
                VALUES (v_bonus.id, 'forfeit_week', -1, 0.00, format('Semana %s perdida (no acumulable)', v_w), v_actor);
            END IF;
        END LOOP;

        v_week_state := jsonb_set(v_week_state, ARRAY['w' || v_week], '"used"'::jsonb);
    END IF;

    v_new_used := v_bonus.sessions_used + 1;
    v_new_lost := v_bonus.sessions_lost + v_lost_now;
    v_new_status := CASE WHEN (v_new_used + v_new_lost) >= v_bonus.total_sessions THEN 'exhausted' ELSE 'active' END;
    v_session_amount := CASE
        WHEN v_bonus.payment_status = 'paid' THEN v_bonus.price_per_session
        ELSE 0.00
    END;

    UPDATE public.bonuses
    SET sessions_used = v_new_used,
        sessions_lost = v_new_lost,
        week_state = v_week_state,
        recognized_amount = ROUND(recognized_amount + v_session_amount, 2),
        deferred_amount = GREATEST(ROUND(deferred_amount - v_session_amount, 2), 0),
        status = v_new_status
    WHERE id = v_bonus.id;

    INSERT INTO public.bonus_movements (bonus_id, registration_id, kind, delta_sessions, recognized_amount, note, created_by)
    VALUES (
        v_bonus.id, p_registration_id, 'consume', -1, v_session_amount,
        COALESCE(p_note, format('Asistencia %s (%s)', v_prod.name, p_match_date)),
        v_actor
    );

    -- Solo reconoce ingreso diferido si el producto fue pagado; affects_balance = false (ya entró como deferred_in)
    IF v_bonus.payment_status = 'paid' AND v_session_amount > 0 THEN
        INSERT INTO public.account_movements (
            account_code, movement_type, amount, movement_date, affects_balance,
            source_type, source_id, note, created_by
        ) VALUES (
            p_account_code, 'income', v_session_amount, p_match_date, false,
            'bonus_consumption', v_bonus.id,
            COALESCE(p_note, format('%s [%s/%s]', v_prod.name, v_new_used, v_bonus.total_sessions)),
            v_actor
        );
    END IF;

    RETURN jsonb_build_object(
        'ok', true,
        'is_additional', false,
        'sessions_used', v_new_used,
        'sessions_lost', v_new_lost,
        'sessions_remaining', GREATEST(v_bonus.total_sessions - v_new_used - v_new_lost, 0),
        'recognized_amount', v_session_amount,
        'status', v_new_status
    );
END;
$$;

REVOKE ALL ON FUNCTION public.consume_catalog_product_v2(UUID, DATE, UUID, BOOLEAN, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.consume_catalog_product_v2(UUID, DATE, UUID, BOOLEAN, TEXT, TEXT) TO authenticated;
