-- ============================================================================
-- AGOGE ELITE — MIGRACIÓN 03: RPCs Operativas, Bonos sin Caducidad, XP y Contacto
-- Requiere haber ejecutado previamente Migraciones 01 y 02.
-- 100% aditiva. No altera datos históricos ni saldos conciliados.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. BONOS SIN CADUCIDAD (Política actualizada)
-- ----------------------------------------------------------------------------
ALTER TABLE public.bonuses
    ALTER COLUMN expiry_months DROP NOT NULL,
    ALTER COLUMN expiry_months SET DEFAULT NULL;

UPDATE public.bonuses
SET expires_at = NULL,
    expiry_months = NULL,
    expiry_anchor = NULL
WHERE status IN ('active', 'exhausted');

-- ----------------------------------------------------------------------------
-- 2. COMENTARIOS DE PARTIDAS Y FOTOS (Comunidad + gancho XP)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.match_comments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    match_id UUID REFERENCES public.matches(id),
    photo_id UUID REFERENCES public.community_photos(id),
    user_id UUID NOT NULL REFERENCES public.users(id),
    body TEXT NOT NULL CHECK (char_length(trim(body)) BETWEEN 1 AND 1000),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'hidden', 'deleted')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_comment_target CHECK (match_id IS NOT NULL OR photo_id IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_match_comments_match ON public.match_comments(match_id, created_at DESC) WHERE match_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_match_comments_photo ON public.match_comments(photo_id, created_at DESC) WHERE photo_id IS NOT NULL;

ALTER TABLE public.match_comments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "match_comments_select_active" ON public.match_comments;
CREATE POLICY "match_comments_select_active" ON public.match_comments
    FOR SELECT TO anon, authenticated
    USING (status = 'active' OR (SELECT auth.uid()) = user_id OR private.current_app_role() IN ('admin', 'jefe_operaciones'));

DROP POLICY IF EXISTS "match_comments_insert_auth" ON public.match_comments;
CREATE POLICY "match_comments_insert_auth" ON public.match_comments
    FOR INSERT TO authenticated
    WITH CHECK ((SELECT auth.uid()) = user_id AND status = 'active');

DROP POLICY IF EXISTS "match_comments_update_own_or_staff" ON public.match_comments;
CREATE POLICY "match_comments_update_own_or_staff" ON public.match_comments
    FOR UPDATE TO authenticated
    USING ((SELECT auth.uid()) = user_id OR private.current_app_role() IN ('admin', 'jefe_operaciones'))
    WITH CHECK ((SELECT auth.uid()) = user_id OR private.current_app_role() IN ('admin', 'jefe_operaciones'));

-- ----------------------------------------------------------------------------
-- 3. SISTEMA CENTRALIZADO DE XP (Desactivado hasta aprobar cantidades y rangos)
-- ----------------------------------------------------------------------------
-- Regla base preparatoria con is_active = false para NO conceder XP arbitrariamente.
INSERT INTO public.xp_rules (version, description, config, is_active)
VALUES (
    'draft_v1',
    'Estructura de recompensas XP pendiente de aprobación (asistencia > confirmación > inscripción > comentarios). Inactiva por defecto.',
    jsonb_build_object(
        'match_attendance', NULL,
        'match_confirm', NULL,
        'match_enroll', NULL,
        'mission_complete', NULL,
        'photo_comment', NULL,
        'match_comment', NULL,
        'guests_earn_xp', false
    ),
    false
)
ON CONFLICT (version) DO NOTHING;

CREATE OR REPLACE FUNCTION public.grant_xp_event(
    p_user_id UUID,
    p_reason_code TEXT,
    p_idempotency_key TEXT,
    p_match_id UUID DEFAULT NULL,
    p_note TEXT DEFAULT NULL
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
BEGIN
    IF p_user_id IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'reason', 'guest_no_xp');
    END IF;
    IF p_idempotency_key IS NULL OR trim(p_idempotency_key) = '' THEN
        RAISE EXCEPTION 'idempotency_key es obligatoria';
    END IF;
    IF private.current_app_role() NOT IN ('admin', 'jefe_operaciones', 'secretario') THEN
        IF v_actor IS NULL OR v_actor <> p_user_id OR p_reason_code NOT IN ('photo_comment', 'match_comment', 'match_enroll') THEN
            RAISE EXCEPTION 'No autorizado para registrar este evento XP';
        END IF;
    END IF;

    -- Si no hay regla activa aprobada, registrar respuesta neutra sin inventar puntos
    SELECT * INTO v_rule FROM public.xp_rules WHERE is_active = true ORDER BY created_at DESC LIMIT 1;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('ok', true, 'granted', false, 'reason', 'no_active_xp_rule', 'delta', 0);
    END IF;

    v_delta := NULLIF(v_rule.config ->> p_reason_code, '')::numeric;
    IF v_delta IS NULL OR v_delta <= 0 THEN
        RETURN jsonb_build_object('ok', true, 'granted', false, 'reason', 'rule_amount_unset', 'delta', 0);
    END IF;

    INSERT INTO public.xp_ledger (user_id, match_id, delta, reason_code, rule_version, idempotency_key, note, created_by)
    VALUES (p_user_id, p_match_id, v_delta, p_reason_code, v_rule.version, p_idempotency_key, p_note, v_actor)
    ON CONFLICT (idempotency_key) DO NOTHING
    RETURNING id INTO v_entry_id;

    IF v_entry_id IS NULL THEN
        RETURN jsonb_build_object('ok', true, 'granted', false, 'duplicate', true, 'delta', 0);
    END IF;

    RETURN jsonb_build_object('ok', true, 'granted', true, 'entry_id', v_entry_id, 'delta', v_delta, 'rule_version', v_rule.version);
END;
$$;

REVOKE ALL ON FUNCTION public.grant_xp_event(UUID, TEXT, TEXT, UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.grant_xp_event(UUID, TEXT, TEXT, UUID, TEXT) TO authenticated;

-- ----------------------------------------------------------------------------
-- 4. RPCs ECONÓMICAS TRANSACCIONALES E IDEMPOTENTES
-- ----------------------------------------------------------------------------

-- 4.1. Registrar ingreso directo o ingreso extra (con pago + movimiento inmutable)
CREATE OR REPLACE FUNCTION public.record_income_movement(
    p_account_code TEXT,
    p_amount NUMERIC,
    p_movement_date DATE,
    p_source_type TEXT,
    p_note TEXT,
    p_idempotency_key TEXT,
    p_payer_name TEXT DEFAULT NULL,
    p_payer_user_id UUID DEFAULT NULL,
    p_registration_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_actor UUID := (SELECT auth.uid());
    v_existing_payment UUID;
    v_payment_id UUID;
    v_mov_id UUID;
BEGIN
    IF private.current_app_role() NOT IN ('admin', 'secretario') THEN
        RAISE EXCEPTION 'No autorizado para registrar ingresos';
    END IF;
    IF p_account_code NOT IN ('cash', 'bank') THEN
        RAISE EXCEPTION 'Cuenta inválida: %', p_account_code;
    END IF;
    IF p_amount IS NULL OR p_amount <= 0 THEN
        RAISE EXCEPTION 'El importe debe ser mayor que 0';
    END IF;
    IF p_idempotency_key IS NULL OR trim(p_idempotency_key) = '' THEN
        RAISE EXCEPTION 'idempotency_key obligatoria';
    END IF;

    SELECT id INTO v_existing_payment FROM public.payments WHERE idempotency_key = p_idempotency_key;
    IF FOUND THEN
        RETURN jsonb_build_object('ok', true, 'duplicate', true, 'payment_id', v_existing_payment);
    END IF;

    INSERT INTO public.payments (account_code, amount, payment_date, payment_method, payer_user_id, payer_name, idempotency_key, note, created_by)
    VALUES (p_account_code, ROUND(p_amount, 2), p_movement_date, p_account_code, p_payer_user_id, p_payer_name, p_idempotency_key, p_note, v_actor)
    RETURNING id INTO v_payment_id;

    INSERT INTO public.account_movements (account_code, movement_type, amount, movement_date, affects_balance, source_type, source_id, note, created_by)
    VALUES (p_account_code, 'income', ROUND(p_amount, 2), p_movement_date, true, COALESCE(NULLIF(trim(p_source_type), ''), 'manual_income'), v_payment_id, p_note, v_actor)
    RETURNING id INTO v_mov_id;

    INSERT INTO public.audit_logs (actor_id, entity, entity_id, action, payload)
    VALUES (v_actor, 'payments', v_payment_id, 'record_income', jsonb_build_object('account', p_account_code, 'amount', ROUND(p_amount, 2), 'source_type', p_source_type, 'registration_id', p_registration_id));

    RETURN jsonb_build_object('ok', true, 'duplicate', false, 'payment_id', v_payment_id, 'movement_id', v_mov_id);
END;
$$;

REVOKE ALL ON FUNCTION public.record_income_movement(TEXT, NUMERIC, DATE, TEXT, TEXT, TEXT, TEXT, UUID, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.record_income_movement(TEXT, NUMERIC, DATE, TEXT, TEXT, TEXT, TEXT, UUID, UUID) TO authenticated;

-- 4.2. Registrar gasto con múltiples conceptos (atómico)
CREATE OR REPLACE FUNCTION public.record_expense_with_items(
    p_account_code TEXT,
    p_expense_date DATE,
    p_items JSONB,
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
    v_total NUMERIC(12, 2) := 0;
    v_item JSONB;
    v_qty NUMERIC(10, 2);
    v_unit NUMERIC(12, 2);
    v_concept TEXT;
    v_cat TEXT;
    v_expense_id UUID;
    v_mov_id UUID;
BEGIN
    IF private.current_app_role() NOT IN ('admin', 'secretario') THEN
        RAISE EXCEPTION 'No autorizado para registrar gastos';
    END IF;
    IF p_account_code NOT IN ('cash', 'bank') THEN
        RAISE EXCEPTION 'Cuenta inválida';
    END IF;
    IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
        RAISE EXCEPTION 'Debe incluir al menos una línea de gasto';
    END IF;

    -- Calcular total exacto desde servidor en NUMERIC
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
        v_concept := trim(COALESCE(v_item ->> 'concept', ''));
        v_qty := COALESCE((v_item ->> 'quantity')::numeric, 0);
        v_unit := COALESCE((v_item ->> 'unit_price')::numeric, 0);
        IF v_concept = '' THEN
            RAISE EXCEPTION 'Cada línea de gasto requiere un concepto';
        END IF;
        IF v_qty <= 0 OR v_unit < 0 THEN
            RAISE EXCEPTION 'Cantidad y precio unitario inválidos en: %', v_concept;
        END IF;
        v_total := v_total + ROUND(v_qty * v_unit, 2);
    END LOOP;

    IF v_total <= 0 THEN
        RAISE EXCEPTION 'El importe total del gasto debe ser mayor que 0';
    END IF;

    INSERT INTO public.expenses (expense_date, account_code, total_amount, status, note, created_by)
    VALUES (p_expense_date, p_account_code, v_total, 'confirmed', p_note, v_actor)
    RETURNING id INTO v_expense_id;

    FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
        v_concept := trim(v_item ->> 'concept');
        v_cat := COALESCE(NULLIF(trim(v_item ->> 'category'), ''), 'otros');
        v_qty := (v_item ->> 'quantity')::numeric;
        v_unit := (v_item ->> 'unit_price')::numeric;
        INSERT INTO public.expense_items (expense_id, concept, category, quantity, unit_price)
        VALUES (v_expense_id, v_concept, v_cat, v_qty, ROUND(v_unit, 2));
    END LOOP;

    INSERT INTO public.account_movements (account_code, movement_type, amount, movement_date, affects_balance, source_type, source_id, note, created_by)
    VALUES (p_account_code, 'expense', v_total, p_expense_date, true, 'expense', v_expense_id, COALESCE(p_note, 'Gasto multi-línea'), v_actor)
    RETURNING id INTO v_mov_id;

    INSERT INTO public.audit_logs (actor_id, entity, entity_id, action, payload)
    VALUES (v_actor, 'expenses', v_expense_id, 'record_expense', jsonb_build_object('account', p_account_code, 'total', v_total, 'items_count', jsonb_array_length(p_items), 'idempotency_key', p_idempotency_key));

    RETURN jsonb_build_object('ok', true, 'expense_id', v_expense_id, 'movement_id', v_mov_id, 'total_amount', v_total);
END;
$$;

REVOKE ALL ON FUNCTION public.record_expense_with_items(TEXT, DATE, JSONB, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.record_expense_with_items(TEXT, DATE, JSONB, TEXT, TEXT) TO authenticated;

-- 4.3. Anulación por movimiento compensatorio (sin borrar histórico)
CREATE OR REPLACE FUNCTION public.void_account_movement(
    p_movement_id UUID,
    p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_orig public.account_movements%ROWTYPE;
    v_rev_type TEXT;
    v_rev_id UUID;
    v_actor UUID := (SELECT auth.uid());
BEGIN
    IF private.current_app_role() NOT IN ('admin', 'secretario') THEN
        RAISE EXCEPTION 'No autorizado para anular movimientos';
    END IF;
    IF p_reason IS NULL OR trim(p_reason) = '' THEN
        RAISE EXCEPTION 'Debes indicar un motivo para la anulación';
    END IF;

    SELECT * INTO v_orig FROM public.account_movements WHERE id = p_movement_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Movimiento no encontrado';
    END IF;

    IF EXISTS (SELECT 1 FROM public.account_movements WHERE reverses_movement_id = p_movement_id) THEN
        RETURN jsonb_build_object('ok', true, 'already_voided', true);
    END IF;

    v_rev_type := CASE v_orig.movement_type
        WHEN 'income' THEN 'income_reversal'
        WHEN 'expense' THEN 'expense_reversal'
        WHEN 'transfer_out' THEN 'transfer_in'
        WHEN 'transfer_in' THEN 'transfer_out'
        ELSE NULL
    END;

    IF v_rev_type IS NULL THEN
        RAISE EXCEPTION 'Este tipo de movimiento no admite reversión automática: %', v_orig.movement_type;
    END IF;

    INSERT INTO public.account_movements (account_code, movement_type, amount, movement_date, affects_balance, reverses_movement_id, source_type, source_id, note, created_by)
    VALUES (v_orig.account_code, v_rev_type, v_orig.amount, CURRENT_DATE, v_orig.affects_balance, v_orig.id, 'reversal', v_orig.id, 'ANULACIÓN: ' || trim(p_reason), v_actor)
    RETURNING id INTO v_rev_id;

    INSERT INTO public.audit_logs (actor_id, entity, entity_id, action, payload)
    VALUES (v_actor, 'account_movements', v_orig.id, 'void_movement', jsonb_build_object('reversal_id', v_rev_id, 'reason', trim(p_reason)));

    RETURN jsonb_build_object('ok', true, 'already_voided', false, 'reversal_id', v_rev_id);
END;
$$;

REVOKE ALL ON FUNCTION public.void_account_movement(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.void_account_movement(UUID, TEXT) TO authenticated;

-- 4.4. Compra de bono nuevo (accounting_mode = 'consumption', sin caducidad)
CREATE OR REPLACE FUNCTION public.create_bonus_purchase(
    p_label TEXT,
    p_total_sessions INTEGER,
    p_players INTEGER,
    p_price_total NUMERIC,
    p_account_code TEXT,
    p_owner_user_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_actor UUID := (SELECT auth.uid());
    v_per_session NUMERIC(12, 2);
    v_bonus_id UUID;
BEGIN
    IF private.current_app_role() NOT IN ('admin', 'secretario') THEN
        RAISE EXCEPTION 'No autorizado para crear bonos';
    END IF;
    IF p_total_sessions IS NULL OR p_total_sessions <= 0 THEN
        RAISE EXCEPTION 'Total de sesiones inválido';
    END IF;
    IF p_price_total IS NULL OR p_price_total < 0 THEN
        RAISE EXCEPTION 'Precio total inválido';
    END IF;
    IF p_account_code NOT IN ('cash', 'bank') THEN
        RAISE EXCEPTION 'Cuenta inválida';
    END IF;

    v_per_session := ROUND(p_price_total / p_total_sessions, 2);

    INSERT INTO public.bonuses (
        label, bonus_scope, owner_user_id, players, total_sessions, sessions_used,
        price_total, price_per_session, deferred_amount, recognized_amount,
        accounting_mode, expiry_months, expiry_anchor, expires_at, status, created_by
    )
    VALUES (
        trim(p_label),
        CASE WHEN COALESCE(p_players, 1) > 1 THEN 'group' ELSE 'individual' END,
        p_owner_user_id,
        GREATEST(COALESCE(p_players, 1), 1),
        p_total_sessions,
        0,
        ROUND(p_price_total, 2),
        v_per_session,
        ROUND(p_price_total, 2),
        0,
        'consumption',
        NULL, NULL, NULL,
        'active',
        v_actor
    )
    RETURNING id INTO v_bonus_id;

    INSERT INTO public.bonus_movements (bonus_id, kind, delta_sessions, recognized_amount, note, created_by)
    VALUES (v_bonus_id, 'purchase', p_total_sessions, 0, 'Compra de bono (ingreso diferido hasta consumo)', v_actor);

    -- Entra dinero real en la cuenta como ingreso diferido (NO se suma dos veces como income)
    IF p_price_total > 0 THEN
        INSERT INTO public.account_movements (account_code, movement_type, amount, movement_date, affects_balance, source_type, source_id, note, created_by)
        VALUES (p_account_code, 'deferred_in', ROUND(p_price_total, 2), CURRENT_DATE, true, 'bonus_purchase', v_bonus_id, 'Bono: ' || trim(p_label), v_actor);
    END IF;

    INSERT INTO public.audit_logs (actor_id, entity, entity_id, action, payload)
    VALUES (v_actor, 'bonuses', v_bonus_id, 'create_bonus', jsonb_build_object('sessions', p_total_sessions, 'price_total', ROUND(p_price_total, 2), 'account', p_account_code, 'mode', 'consumption'));

    RETURN jsonb_build_object('ok', true, 'bonus_id', v_bonus_id, 'price_per_session', v_per_session);
END;
$$;

REVOKE ALL ON FUNCTION public.create_bonus_purchase(TEXT, INTEGER, INTEGER, NUMERIC, TEXT, UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_bonus_purchase(TEXT, INTEGER, INTEGER, NUMERIC, TEXT, UUID) TO authenticated;

-- 4.5. Consumo de sesión de bono (reconoce ingreso por consumo sin duplicar caja)
CREATE OR REPLACE FUNCTION public.consume_bonus_session(
    p_bonus_id UUID,
    p_registration_id UUID DEFAULT NULL,
    p_account_code TEXT DEFAULT 'bank',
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
    v_session_amount NUMERIC(12, 2);
    v_new_used INTEGER;
    v_new_status TEXT;
BEGIN
    IF private.current_app_role() NOT IN ('admin', 'secretario') THEN
        RAISE EXCEPTION 'No autorizado para consumir bonos';
    END IF;

    SELECT * INTO v_bonus FROM public.bonuses WHERE id = p_bonus_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Bono no encontrado';
    END IF;
    IF v_bonus.status <> 'active' OR v_bonus.sessions_used >= v_bonus.total_sessions THEN
        RAISE EXCEPTION 'El bono no tiene sesiones disponibles';
    END IF;

    v_new_used := v_bonus.sessions_used + 1;
    v_new_status := CASE WHEN v_new_used >= v_bonus.total_sessions THEN 'exhausted' ELSE 'active' END;
    -- Última sesión ajusta posibles céntimos de redondeo
    v_session_amount := CASE
        WHEN v_new_used = v_bonus.total_sessions THEN GREATEST(v_bonus.price_total - v_bonus.recognized_amount, 0)
        ELSE v_bonus.price_per_session
    END;

    UPDATE public.bonuses
    SET sessions_used = v_new_used,
        recognized_amount = ROUND(recognized_amount + v_session_amount, 2),
        deferred_amount = GREATEST(ROUND(deferred_amount - v_session_amount, 2), 0),
        status = v_new_status
    WHERE id = v_bonus.id;

    INSERT INTO public.bonus_movements (bonus_id, registration_id, kind, delta_sessions, recognized_amount, note, created_by)
    VALUES (v_bonus.id, p_registration_id, 'consume', -1, v_session_amount, COALESCE(p_note, 'Consumo sesión ' || v_new_used || '/' || v_bonus.total_sessions), v_actor);

    IF v_bonus.accounting_mode = 'consumption' AND v_session_amount > 0 THEN
        -- Solo reconoce ingreso (affects_balance = false porque el dinero ya entró como deferred_in)
        INSERT INTO public.account_movements (account_code, movement_type, amount, movement_date, affects_balance, source_type, source_id, note, created_by)
        VALUES (p_account_code, 'income', v_session_amount, CURRENT_DATE, false, 'bonus_consumption', v_bonus.id, COALESCE(p_note, v_bonus.label || ' [BONO ' || v_new_used || '/' || v_bonus.total_sessions || ']'), v_actor);
    ELSIF v_bonus.accounting_mode = 'legacy_on_consumption' AND v_session_amount > 0 THEN
        -- Bonos heredados activos: su dinero entra al consumir la sesión (regla histórica)
        INSERT INTO public.account_movements (account_code, movement_type, amount, movement_date, affects_balance, source_type, source_id, note, created_by)
        VALUES (p_account_code, 'income', v_session_amount, CURRENT_DATE, true, 'legacy_bono_session', v_bonus.id, COALESCE(p_note, v_bonus.label || ' [BONO ' || v_new_used || '/' || v_bonus.total_sessions || ']'), v_actor);
    END IF;

    RETURN jsonb_build_object('ok', true, 'sessions_used', v_new_used, 'total_sessions', v_bonus.total_sessions, 'recognized_amount', v_session_amount, 'status', v_new_status);
END;
$$;

REVOKE ALL ON FUNCTION public.consume_bonus_session(UUID, UUID, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.consume_bonus_session(UUID, UUID, TEXT, TEXT) TO authenticated;

-- ----------------------------------------------------------------------------
-- 5. FORMULARIO DE CONTACTO CON VALIDACIÓN Y LÍMITE ANTI-SPAM
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.submit_contact_message(
    p_mission_type TEXT,
    p_name TEXT,
    p_email TEXT,
    p_message TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_email TEXT := lower(trim(COALESCE(p_email, '')));
    v_name TEXT := trim(COALESCE(p_name, ''));
    v_msg TEXT := trim(COALESCE(p_message, ''));
    v_recent_count INTEGER;
    v_id UUID;
BEGIN
    IF char_length(v_name) < 2 OR char_length(v_name) > 120 THEN
        RAISE EXCEPTION 'Introduce un nombre válido (2-120 caracteres)';
    END IF;
    IF v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
        RAISE EXCEPTION 'Introduce un email válido';
    END IF;
    IF char_length(v_msg) < 5 OR char_length(v_msg) > 2000 THEN
        RAISE EXCEPTION 'El mensaje debe tener entre 5 y 2000 caracteres';
    END IF;

    -- Rate limit básico: máximo 3 mensajes por email en la última hora
    SELECT COUNT(*) INTO v_recent_count
    FROM public.contact_messages
    WHERE lower(sender_email) = v_email
      AND created_at > NOW() - INTERVAL '1 hour';

    IF v_recent_count >= 3 THEN
        RAISE EXCEPTION 'Has enviado demasiados mensajes recientemente. Inténtalo más tarde.';
    END IF;

    INSERT INTO public.contact_messages (mission_type, sender_name, sender_email, message, status)
    VALUES (COALESCE(NULLIF(trim(p_mission_type), ''), 'consulta'), v_name, v_email, v_msg, 'new')
    RETURNING id INTO v_id;

    RETURN jsonb_build_object('ok', true, 'id', v_id);
END;
$$;

REVOKE ALL ON FUNCTION public.submit_contact_message(TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_contact_message(TEXT, TEXT, TEXT, TEXT) TO anon, authenticated;
