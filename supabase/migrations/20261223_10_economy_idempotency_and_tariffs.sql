-- ============================================================================
-- AGOGE ELITE — MIGRACIÓN 10: Idempotencia real en gastos y cálculo oficial servidor
-- Requiere Migraciones 01–09.
-- Naturaleza: 100% aditiva. No altera movimientos ni saldos históricos.
-- ============================================================================

-- 1. Columna idempotency_key + índice único parcial en public.expenses
ALTER TABLE public.expenses
    ADD COLUMN IF NOT EXISTS idempotency_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_expenses_idempotency
    ON public.expenses(idempotency_key)
    WHERE idempotency_key IS NOT NULL;

-- 2. Función oficial de tarifas en servidor (única fuente de verdad SQL)
--    Partida pública: 15,00 € / persona
--    Alquiler:        25,00 € / persona (+ partida 15,00 €)
--    Cargadores:       1,50 € / cargador / persona con alquiler
CREATE OR REPLACE FUNCTION public.calculate_match_price(
    p_pax INTEGER,
    p_rental_pax INTEGER DEFAULT 0,
    p_magazines_per_rental INTEGER DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
IMMUTABLE
SET search_path = ''
AS $$
DECLARE
    v_pax INTEGER := GREATEST(COALESCE(p_pax, 1), 1);
    v_rental INTEGER := LEAST(v_pax, GREATEST(COALESCE(p_rental_pax, 0), 0));
    v_mags INTEGER := CASE WHEN v_rental > 0 THEN GREATEST(COALESCE(p_magazines_per_rental, 0), 0) ELSE 0 END;
    v_match_total NUMERIC(12, 2);
    v_rental_total NUMERIC(12, 2);
    v_mags_total NUMERIC(12, 2);
    v_total NUMERIC(12, 2);
BEGIN
    v_match_total := ROUND(v_pax * 15.00, 2);
    v_rental_total := ROUND(v_rental * 25.00, 2);
    v_mags_total := ROUND(v_rental * v_mags * 1.50, 2);
    v_total := ROUND(v_match_total + v_rental_total + v_mags_total, 2);

    RETURN jsonb_build_object(
        'pax', v_pax,
        'rental_pax', v_rental,
        'magazines_per_rental', v_mags,
        'match_total', v_match_total,
        'rental_total', v_rental_total,
        'magazines_total', v_mags_total,
        'total', v_total
    );
END;
$$;

REVOKE ALL ON FUNCTION public.calculate_match_price(INTEGER, INTEGER, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.calculate_match_price(INTEGER, INTEGER, INTEGER) TO authenticated;

-- 3. Endurecer record_expense_with_items() con idempotencia real en BD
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
    v_key TEXT := NULLIF(trim(COALESCE(p_idempotency_key, '')), '');
    v_existing public.expenses%ROWTYPE;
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

    -- Comprobación idempotente real antes de insertar
    IF v_key IS NOT NULL THEN
        SELECT * INTO v_existing FROM public.expenses WHERE idempotency_key = v_key;
        IF FOUND THEN
            RETURN jsonb_build_object(
                'ok', true,
                'duplicate', true,
                'expense_id', v_existing.id,
                'total_amount', v_existing.total_amount
            );
        END IF;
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

    BEGIN
        INSERT INTO public.expenses (expense_date, account_code, total_amount, status, note, idempotency_key, created_by)
        VALUES (p_expense_date, p_account_code, v_total, 'confirmed', p_note, v_key, v_actor)
        RETURNING id INTO v_expense_id;
    EXCEPTION WHEN unique_violation THEN
        SELECT * INTO v_existing FROM public.expenses WHERE idempotency_key = v_key;
        RETURN jsonb_build_object(
            'ok', true,
            'duplicate', true,
            'expense_id', v_existing.id,
            'total_amount', v_existing.total_amount
        );
    END;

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
    VALUES (v_actor, 'expenses', v_expense_id, 'record_expense', jsonb_build_object('account', p_account_code, 'total', v_total, 'items_count', jsonb_array_length(p_items), 'idempotency_key', v_key));

    RETURN jsonb_build_object('ok', true, 'duplicate', false, 'expense_id', v_expense_id, 'movement_id', v_mov_id, 'total_amount', v_total);
END;
$$;

REVOKE ALL ON FUNCTION public.record_expense_with_items(TEXT, DATE, JSONB, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_expense_with_items(TEXT, DATE, JSONB, TEXT, TEXT) TO authenticated;
