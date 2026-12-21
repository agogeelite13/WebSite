-- ============================================================================
-- AGOGE ELITE — NUEVA ARQUITECTURA DE BASE DE DATOS (Migración 01)
-- Compatible con PostgreSQL 17.6 / Supabase.
-- Naturaleza: 100% aditiva. No modifica ni elimina tablas históricas.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. CUENTAS Y CONFIGURACIÓN
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.accounts (
    code TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    affects_live_balance BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.accounts (code, label, affects_live_balance) VALUES
    ('cash', 'Cartera (Efectivo)', true),
    ('bank', 'Banco (Transferencia)', true),
    ('legacy_pre_cutoff', 'Histórico previo al corte', false)
ON CONFLICT (code) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 2. PARTIDAS, INVITADOS, INSCRIPCIONES Y LISTA DE ESPERA
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.matches (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    match_date DATE NOT NULL,
    starts_at TIMESTAMPTZ,
    ends_at TIMESTAMPTZ,
    title TEXT NOT NULL DEFAULT 'Partida Agoge Elite',
    event_type TEXT NOT NULL DEFAULT 'publica' CHECK (event_type IN ('publica', 'privada', 'especial')),
    visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'private')),
    mode TEXT NOT NULL DEFAULT 'tdm' CHECK (mode IN ('tdm', 'ctf', 'vip', 'dom')),
    max_capacity INTEGER NOT NULL DEFAULT 20 CHECK (max_capacity > 0),
    situation TEXT,
    objective TEXT,
    gear_rules TEXT,
    map_url TEXT,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('draft', 'active', 'cancelled', 'archived')),
    legacy_sun_key TEXT,
    created_by UUID REFERENCES public.users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_matches_date ON public.matches(match_date DESC);
CREATE INDEX IF NOT EXISTS idx_matches_status ON public.matches(status);

CREATE TABLE IF NOT EXISTS public.guests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    display_name TEXT NOT NULL,
    normalized_phone TEXT,
    normalized_email TEXT,
    invited_by UUID REFERENCES public.users(id),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'merged')),
    merged_into_guest_id UUID REFERENCES public.guests(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_guests_norm_phone ON public.guests(normalized_phone) WHERE normalized_phone IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_guests_norm_email ON public.guests(normalized_email) WHERE normalized_email IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.match_registrations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    match_id UUID NOT NULL REFERENCES public.matches(id),
    user_id UUID REFERENCES public.users(id),
    guest_id UUID REFERENCES public.guests(id),
    gear TEXT NOT NULL DEFAULT 'own',
    status TEXT NOT NULL DEFAULT 'enrolled' CHECK (status IN ('enrolled', 'confirmed', 'waitlist', 'attended', 'cancelled', 'no_show')),
    waitlist_position INTEGER,
    attended_at TIMESTAMPTZ,
    check_in_method TEXT CHECK (check_in_method IN ('qr', 'manual')),
    checked_in_by UUID REFERENCES public.users(id),
    notes TEXT,
    legacy_source_id UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_reg_subject_xor CHECK (((user_id IS NOT NULL)::int + (guest_id IS NOT NULL)::int) = 1)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_match_reg_user_active
    ON public.match_registrations(match_id, user_id)
    WHERE user_id IS NOT NULL AND status <> 'cancelled';

CREATE UNIQUE INDEX IF NOT EXISTS uq_match_reg_guest_active
    ON public.match_registrations(match_id, guest_id)
    WHERE guest_id IS NOT NULL AND status <> 'cancelled';

CREATE INDEX IF NOT EXISTS idx_match_reg_match_status ON public.match_registrations(match_id, status);
CREATE INDEX IF NOT EXISTS idx_match_reg_user ON public.match_registrations(user_id) WHERE user_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 3. BONOS Y CONSUMOS (Política aprobada: 'consumption' para nuevos)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.bonuses (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    label TEXT NOT NULL,
    bonus_scope TEXT NOT NULL DEFAULT 'group' CHECK (bonus_scope IN ('individual', 'group')),
    owner_user_id UUID REFERENCES public.users(id),
    players INTEGER NOT NULL DEFAULT 1 CHECK (players > 0),
    total_sessions INTEGER NOT NULL CHECK (total_sessions > 0),
    sessions_used INTEGER NOT NULL DEFAULT 0 CHECK (sessions_used >= 0),
    price_total NUMERIC(12, 2) NOT NULL CHECK (price_total >= 0),
    price_per_session NUMERIC(12, 2) NOT NULL CHECK (price_per_session >= 0),
    deferred_amount NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (deferred_amount >= 0),
    recognized_amount NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (recognized_amount >= 0),
    accounting_mode TEXT NOT NULL DEFAULT 'consumption' CHECK (accounting_mode IN ('consumption', 'legacy_on_consumption')),
    -- Caducidad: 3 meses aprobados; evento de inicio pendiente de aprobación (por defecto NULL, no caduca automáticamente)
    expiry_months INTEGER NOT NULL DEFAULT 3,
    expiry_anchor TEXT CHECK (expiry_anchor IN ('purchase_date', 'first_use', 'last_use')),
    expires_at DATE,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'exhausted', 'expired', 'cancelled', 'refunded')),
    legacy_source_id UUID UNIQUE,
    created_by UUID REFERENCES public.users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_bonus_sessions CHECK (sessions_used <= total_sessions)
);

CREATE TABLE IF NOT EXISTS public.bonus_movements (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    bonus_id UUID NOT NULL REFERENCES public.bonuses(id),
    registration_id UUID REFERENCES public.match_registrations(id),
    kind TEXT NOT NULL CHECK (kind IN ('purchase', 'consume', 'expire', 'reactivate', 'refund', 'void', 'legacy_session')),
    delta_sessions INTEGER NOT NULL DEFAULT 0,
    recognized_amount NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (recognized_amount >= 0),
    note TEXT,
    legacy_source_id UUID UNIQUE,
    created_by UUID REFERENCES public.users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_bonus_movements_bonus ON public.bonus_movements(bonus_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_bonus_consume_reg
    ON public.bonus_movements(registration_id)
    WHERE registration_id IS NOT NULL AND kind = 'consume';

-- ----------------------------------------------------------------------------
-- 4. OBLIGACIONES, PAGOS, ASIGNACIONES, GASTOS Y LIBRO ECONÓMICO INMUTABLE
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.payment_obligations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    source_type TEXT NOT NULL CHECK (source_type IN ('match_registration', 'bonus_purchase', 'gear_rental', 'manual_charge')),
    registration_id UUID REFERENCES public.match_registrations(id),
    bonus_id UUID REFERENCES public.bonuses(id),
    debtor_user_id UUID REFERENCES public.users(id),
    debtor_guest_id UUID REFERENCES public.guests(id),
    description TEXT NOT NULL,
    amount_due NUMERIC(12, 2) NOT NULL CHECK (amount_due >= 0),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'partial', 'paid', 'waived', 'cancelled')),
    created_by UUID REFERENCES public.users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_obligations_status ON public.payment_obligations(status);

CREATE TABLE IF NOT EXISTS public.payments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    account_code TEXT NOT NULL REFERENCES public.accounts(code),
    amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
    payment_date DATE NOT NULL,
    payment_method TEXT NOT NULL,
    payer_user_id UUID REFERENCES public.users(id),
    payer_name TEXT,
    is_refund BOOLEAN NOT NULL DEFAULT false,
    parent_payment_id UUID REFERENCES public.payments(id),
    idempotency_key TEXT UNIQUE,
    legacy_source_table TEXT,
    legacy_source_id UUID,
    note TEXT,
    created_by UUID REFERENCES public.users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_legacy
    ON public.payments(legacy_source_table, legacy_source_id)
    WHERE legacy_source_table IS NOT NULL AND legacy_source_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.payment_allocations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    payment_id UUID NOT NULL REFERENCES public.payments(id),
    obligation_id UUID NOT NULL REFERENCES public.payment_obligations(id),
    amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
    voided_at TIMESTAMPTZ,
    voided_by UUID REFERENCES public.users(id),
    created_by UUID REFERENCES public.users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_alloc_payment ON public.payment_allocations(payment_id);
CREATE INDEX IF NOT EXISTS idx_alloc_obligation ON public.payment_allocations(obligation_id);

CREATE TABLE IF NOT EXISTS public.expenses (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    expense_date DATE NOT NULL,
    account_code TEXT NOT NULL REFERENCES public.accounts(code),
    total_amount NUMERIC(12, 2) NOT NULL CHECK (total_amount > 0),
    status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed', 'voided')),
    note TEXT,
    legacy_source_id UUID UNIQUE,
    voided_at TIMESTAMPTZ,
    voided_by UUID REFERENCES public.users(id),
    created_by UUID REFERENCES public.users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.expense_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    expense_id UUID NOT NULL REFERENCES public.expenses(id), -- Sin ON DELETE CASCADE
    concept TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'otros',
    quantity NUMERIC(10, 2) NOT NULL DEFAULT 1 CHECK (quantity > 0),
    unit_price NUMERIC(12, 2) NOT NULL CHECK (unit_price >= 0),
    line_total NUMERIC(12, 2) GENERATED ALWAYS AS (ROUND(quantity * unit_price, 2)) STORED,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_expense_items_expense ON public.expense_items(expense_id);

CREATE TABLE IF NOT EXISTS public.account_movements (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    account_code TEXT NOT NULL REFERENCES public.accounts(code),
    movement_type TEXT NOT NULL CHECK (movement_type IN (
        'opening_balance',
        'income',
        'income_reversal',
        'expense',
        'expense_reversal',
        'refund',
        'transfer_in',
        'transfer_out',
        'deferred_in',
        'deferred_release'
    )),
    amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
    movement_date DATE NOT NULL,
    affects_balance BOOLEAN NOT NULL DEFAULT true,
    transfer_group_id UUID,
    reverses_movement_id UUID REFERENCES public.account_movements(id),
    source_type TEXT NOT NULL,
    source_id UUID,
    legacy_source_table TEXT,
    legacy_source_id UUID,
    note TEXT,
    created_by UUID REFERENCES public.users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_opening_balance_per_account
    ON public.account_movements(account_code)
    WHERE movement_type = 'opening_balance';

CREATE UNIQUE INDEX IF NOT EXISTS uq_acc_mov_legacy
    ON public.account_movements(legacy_source_table, legacy_source_id, movement_type)
    WHERE legacy_source_table IS NOT NULL AND legacy_source_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_acc_mov_date_account ON public.account_movements(movement_date DESC, account_code, movement_type);
CREATE INDEX IF NOT EXISTS idx_acc_mov_transfer_group ON public.account_movements(transfer_group_id) WHERE transfer_group_id IS NOT NULL;

-- Trigger de inmutabilidad append-only en account_movements
CREATE OR REPLACE FUNCTION private.prevent_account_movement_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
    RAISE EXCEPTION 'account_movements es inmutable (append-only). Usa un movimiento compensatorio.';
END;
$$;

DROP TRIGGER IF EXISTS trg_account_movements_immutable ON public.account_movements;
CREATE TRIGGER trg_account_movements_immutable
    BEFORE UPDATE OR DELETE ON public.account_movements
    FOR EACH ROW
    EXECUTE FUNCTION private.prevent_account_movement_mutation();

-- ----------------------------------------------------------------------------
-- 5. EXPERIENCIA, RANGOS (Infraestructura sin fórmula impuesta), AUDITORÍA Y COMUNIDAD
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.xp_rules (
    version TEXT PRIMARY KEY,
    description TEXT NOT NULL,
    config JSONB NOT NULL DEFAULT '{}'::jsonb,
    is_active BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.rank_definitions (
    code TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    min_xp NUMERIC(10, 2) NOT NULL DEFAULT 0,
    rule_version TEXT REFERENCES public.xp_rules(version),
    sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS public.xp_ledger (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES public.users(id),
    match_id UUID REFERENCES public.matches(id),
    delta NUMERIC(10, 2) NOT NULL CHECK (delta <> 0),
    reason_code TEXT NOT NULL,
    rule_version TEXT REFERENCES public.xp_rules(version),
    reverses_entry_id UUID REFERENCES public.xp_ledger(id),
    idempotency_key TEXT UNIQUE,
    note TEXT,
    created_by UUID REFERENCES public.users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_xp_ledger_user ON public.xp_ledger(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    actor_id UUID REFERENCES public.users(id),
    entity TEXT NOT NULL,
    entity_id UUID,
    action TEXT NOT NULL,
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.contact_messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    mission_type TEXT,
    sender_name TEXT NOT NULL,
    sender_email TEXT NOT NULL,
    message TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'read', 'replied', 'archived')),
    handled_by UUID REFERENCES public.users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.notifications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES public.users(id),
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'info',
    read_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notifications_user_unread
    ON public.notifications(user_id, created_at DESC)
    WHERE read_at IS NULL;

-- Reparar columna respects faltante en community_photos
ALTER TABLE public.community_photos
    ADD COLUMN IF NOT EXISTS respects INTEGER NOT NULL DEFAULT 0 CHECK (respects >= 0);

-- Índices faltantes detectados en Supabase Performance Advisor
CREATE INDEX IF NOT EXISTS idx_clans_leader_id ON public.clans(leader_id);
CREATE INDEX IF NOT EXISTS idx_enrollments_user_id ON public.enrollments(user_id);
CREATE INDEX IF NOT EXISTS idx_friendships_friend_id ON public.friendships(friend_id);
CREATE INDEX IF NOT EXISTS idx_votes_user_id ON public.votes(user_id);

-- Cierre de exposición de emails en votes y clans para anon
BEGIN;
REVOKE SELECT ON TABLE public.votes FROM anon;
GRANT SELECT (id, sun_key, user_id, mode) ON TABLE public.votes TO anon;
REVOKE SELECT ON TABLE public.clans FROM anon;
GRANT SELECT (id, name, leader_id, level, created_at) ON TABLE public.clans TO anon;
COMMIT;

-- ----------------------------------------------------------------------------
-- 6. RLS EN TABLAS NUEVAS
-- ----------------------------------------------------------------------------
ALTER TABLE public.accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.matches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.guests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.match_registrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bonuses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bonus_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_obligations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.expense_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.xp_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rank_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.xp_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contact_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

-- Políticas de lectura/escritura por rol funcional
CREATE POLICY "accounts_select_staff" ON public.accounts
    FOR SELECT TO authenticated
    USING (private.current_app_role() IN ('admin', 'secretario'));

CREATE POLICY "matches_select_public" ON public.matches
    FOR SELECT TO anon, authenticated
    USING (visibility = 'public' AND status <> 'draft' OR private.current_app_role() IN ('admin', 'jefe_operaciones', 'secretario'));

CREATE POLICY "matches_manage_ops_admin" ON public.matches
    FOR ALL TO authenticated
    USING (private.current_app_role() IN ('admin', 'jefe_operaciones'))
    WITH CHECK (private.current_app_role() IN ('admin', 'jefe_operaciones'));

CREATE POLICY "guests_staff_only" ON public.guests
    FOR ALL TO authenticated
    USING (private.current_app_role() IN ('admin', 'jefe_operaciones', 'secretario'))
    WITH CHECK (private.current_app_role() IN ('admin', 'jefe_operaciones', 'secretario'));

CREATE POLICY "match_reg_select_own_or_staff" ON public.match_registrations
    FOR SELECT TO authenticated
    USING ((SELECT auth.uid()) = user_id OR private.current_app_role() IN ('admin', 'jefe_operaciones', 'secretario'));

CREATE POLICY "match_reg_insert_own_or_staff" ON public.match_registrations
    FOR INSERT TO authenticated
    WITH CHECK ((SELECT auth.uid()) = user_id OR private.current_app_role() IN ('admin', 'jefe_operaciones', 'secretario'));

CREATE POLICY "match_reg_update_own_or_staff" ON public.match_registrations
    FOR UPDATE TO authenticated
    USING ((SELECT auth.uid()) = user_id OR private.current_app_role() IN ('admin', 'jefe_operaciones', 'secretario'))
    WITH CHECK ((SELECT auth.uid()) = user_id OR private.current_app_role() IN ('admin', 'jefe_operaciones', 'secretario'));

-- Economía: solo lectura directa para admin/secretario; escrituras vía RPC
CREATE POLICY "bonuses_select_staff" ON public.bonuses
    FOR SELECT TO authenticated
    USING (private.current_app_role() IN ('admin', 'secretario') OR owner_user_id = (SELECT auth.uid()));

CREATE POLICY "bonus_mov_select_staff" ON public.bonus_movements
    FOR SELECT TO authenticated
    USING (private.current_app_role() IN ('admin', 'secretario'));

CREATE POLICY "obligations_select_staff_or_debtor" ON public.payment_obligations
    FOR SELECT TO authenticated
    USING (private.current_app_role() IN ('admin', 'secretario') OR debtor_user_id = (SELECT auth.uid()));

CREATE POLICY "payments_select_staff_or_payer" ON public.payments
    FOR SELECT TO authenticated
    USING (private.current_app_role() IN ('admin', 'secretario') OR payer_user_id = (SELECT auth.uid()));

CREATE POLICY "alloc_select_staff" ON public.payment_allocations
    FOR SELECT TO authenticated
    USING (private.current_app_role() IN ('admin', 'secretario'));

CREATE POLICY "expenses_select_staff" ON public.expenses
    FOR SELECT TO authenticated
    USING (private.current_app_role() IN ('admin', 'secretario'));

CREATE POLICY "expense_items_select_staff" ON public.expense_items
    FOR SELECT TO authenticated
    USING (private.current_app_role() IN ('admin', 'secretario'));

CREATE POLICY "acc_mov_select_staff" ON public.account_movements
    FOR SELECT TO authenticated
    USING (private.current_app_role() IN ('admin', 'secretario'));

CREATE POLICY "xp_ledger_select_own_or_staff" ON public.xp_ledger
    FOR SELECT TO authenticated
    USING ((SELECT auth.uid()) = user_id OR private.current_app_role() IN ('admin', 'jefe_operaciones'));

CREATE POLICY "xp_rules_select_auth" ON public.xp_rules
    FOR SELECT TO authenticated USING (true);

CREATE POLICY "rank_defs_select_public" ON public.rank_definitions
    FOR SELECT TO anon, authenticated USING (true);

CREATE POLICY "audit_logs_admin_only" ON public.audit_logs
    FOR SELECT TO authenticated
    USING (private.current_app_role() = 'admin');

CREATE POLICY "contact_insert_public" ON public.contact_messages
    FOR INSERT TO anon, authenticated WITH CHECK (true);

CREATE POLICY "contact_manage_admin" ON public.contact_messages
    FOR ALL TO authenticated
    USING (private.current_app_role() = 'admin')
    WITH CHECK (private.current_app_role() = 'admin');

CREATE POLICY "notifications_own" ON public.notifications
    FOR ALL TO authenticated
    USING ((SELECT auth.uid()) = user_id)
    WITH CHECK ((SELECT auth.uid()) = user_id);

-- ----------------------------------------------------------------------------
-- 7. RPCs TRANSACCIONALES PROTEGIDAS
-- ----------------------------------------------------------------------------

-- 7.1. Transferencia atómica entre cuentas
CREATE OR REPLACE FUNCTION public.create_account_transfer(
    p_from_account TEXT,
    p_to_account TEXT,
    p_amount NUMERIC,
    p_note TEXT DEFAULT NULL,
    p_date DATE DEFAULT CURRENT_DATE
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_group_id UUID := gen_random_uuid();
    v_actor UUID := (SELECT auth.uid());
BEGIN
    IF private.current_app_role() NOT IN ('admin', 'secretario') THEN
        RAISE EXCEPTION 'No autorizado para realizar transferencias';
    END IF;
    IF p_from_account = p_to_account THEN
        RAISE EXCEPTION 'La cuenta origen y destino no pueden ser iguales';
    END IF;
    IF p_from_account NOT IN ('cash', 'bank') OR p_to_account NOT IN ('cash', 'bank') THEN
        RAISE EXCEPTION 'Cuentas inválidas';
    END IF;
    IF p_amount IS NULL OR p_amount <= 0 THEN
        RAISE EXCEPTION 'El importe debe ser mayor que 0';
    END IF;

    INSERT INTO public.account_movements (account_code, movement_type, amount, movement_date, affects_balance, transfer_group_id, source_type, note, created_by)
    VALUES
        (p_from_account, 'transfer_out', ROUND(p_amount, 2), p_date, true, v_group_id, 'transfer', p_note, v_actor),
        (p_to_account, 'transfer_in', ROUND(p_amount, 2), p_date, true, v_group_id, 'transfer', p_note, v_actor);

    INSERT INTO public.audit_logs (actor_id, entity, entity_id, action, payload)
    VALUES (v_actor, 'account_movements', v_group_id, 'transfer', jsonb_build_object('from', p_from_account, 'to', p_to_account, 'amount', ROUND(p_amount, 2)));

    RETURN v_group_id;
END;
$$;

REVOKE ALL ON FUNCTION public.create_account_transfer(TEXT, TEXT, NUMERIC, TEXT, DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_account_transfer(TEXT, TEXT, NUMERIC, TEXT, DATE) TO authenticated;

-- 7.2. Resumen financiero reconstruido desde el libro inmutable
CREATE OR REPLACE FUNCTION public.get_financial_summary(
    p_year INTEGER DEFAULT EXTRACT(YEAR FROM CURRENT_DATE)::INT,
    p_month INTEGER DEFAULT EXTRACT(MONTH FROM CURRENT_DATE)::INT
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_result JSONB;
BEGIN
    IF private.current_app_role() NOT IN ('admin', 'secretario') THEN
        RAISE EXCEPTION 'No autorizado';
    END IF;

    SELECT jsonb_build_object(
        'cash_balance', COALESCE((
            SELECT SUM(CASE
                WHEN movement_type IN ('opening_balance', 'income', 'transfer_in', 'expense_reversal', 'deferred_in') THEN amount
                WHEN movement_type IN ('expense', 'refund', 'transfer_out', 'income_reversal') THEN -amount
                ELSE 0 END)
            FROM public.account_movements
            WHERE account_code = 'cash' AND affects_balance = true
        ), 0),
        'bank_balance', COALESCE((
            SELECT SUM(CASE
                WHEN movement_type IN ('opening_balance', 'income', 'transfer_in', 'expense_reversal', 'deferred_in') THEN amount
                WHEN movement_type IN ('expense', 'refund', 'transfer_out', 'income_reversal') THEN -amount
                ELSE 0 END)
            FROM public.account_movements
            WHERE account_code = 'bank' AND affects_balance = true
        ), 0),
        'income_total', COALESCE((
            SELECT SUM(CASE WHEN movement_type = 'income' THEN amount WHEN movement_type IN ('refund', 'income_reversal') THEN -amount ELSE 0 END)
            FROM public.account_movements
        ), 0),
        'expense_total', COALESCE((
            SELECT SUM(CASE WHEN movement_type = 'expense' THEN amount WHEN movement_type = 'expense_reversal' THEN -amount ELSE 0 END)
            FROM public.account_movements
        ), 0),
        'income_month', COALESCE((
            SELECT SUM(CASE WHEN movement_type = 'income' THEN amount WHEN movement_type IN ('refund', 'income_reversal') THEN -amount ELSE 0 END)
            FROM public.account_movements
            WHERE EXTRACT(YEAR FROM movement_date) = p_year AND EXTRACT(MONTH FROM movement_date) = p_month
        ), 0),
        'expense_month', COALESCE((
            SELECT SUM(CASE WHEN movement_type = 'expense' THEN amount WHEN movement_type = 'expense_reversal' THEN -amount ELSE 0 END)
            FROM public.account_movements
            WHERE EXTRACT(YEAR FROM movement_date) = p_year AND EXTRACT(MONTH FROM movement_date) = p_month
        ), 0)
    ) INTO v_result;

    RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_financial_summary(INTEGER, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_financial_summary(INTEGER, INTEGER) TO authenticated;

-- 7.3. Confirmación idempotente de asistencia (sin waitlist directo, sin XP arbitrario)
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
        RETURN jsonb_build_object('ok', true, 'already_attended', true, 'registration_id', v_reg.id, 'xp_granted', 0);
    END IF;

    IF v_reg.status = 'waitlist' THEN
        RAISE EXCEPTION 'La inscripción está en lista de espera: debe promocionarse antes de confirmar asistencia';
    END IF;

    IF v_reg.status NOT IN ('enrolled', 'confirmed') THEN
        RAISE EXCEPTION 'Estado no válido para confirmar asistencia: %', v_reg.status;
    END IF;

    UPDATE public.match_registrations
    SET status = 'attended',
        attended_at = NOW(),
        check_in_method = p_method,
        checked_in_by = v_actor,
        updated_at = NOW()
    WHERE id = v_reg.id;

    INSERT INTO public.audit_logs (actor_id, entity, entity_id, action, payload)
    VALUES (v_actor, 'match_registrations', v_reg.id, 'confirm_attendance', jsonb_build_object('method', p_method));

    -- Nota: No se concede XP automáticamente hasta que se apruebe la regla en xp_rules.
    RETURN jsonb_build_object('ok', true, 'already_attended', false, 'registration_id', v_reg.id, 'xp_granted', 0);
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_match_attendance(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.confirm_match_attendance(UUID, TEXT) TO authenticated;
