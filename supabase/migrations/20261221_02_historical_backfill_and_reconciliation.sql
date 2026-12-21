-- ============================================================================
-- AGOGE ELITE — BACKFILL HISTÓRICO E IDEMPOTENTE (Migración 02)
-- Requiere haber ejecutado previamente 20261221_01_new_architecture_schema.sql
-- No elimina ni altera ninguna tabla o dato heredado.
-- ============================================================================

-- 1. SALDOS DE APERTURA ÚNICOS
INSERT INTO public.account_movements (account_code, movement_type, amount, movement_date, affects_balance, source_type, note)
VALUES
    ('cash', 'opening_balance', 856.25, DATE '2026-04-27', true, 'opening_balance', 'Saldo inicial histórico Cartera'),
    ('bank', 'opening_balance', 657.81, DATE '2026-04-27', true, 'opening_balance', 'Saldo inicial histórico Banco')
ON CONFLICT (account_code) WHERE movement_type = 'opening_balance' DO NOTHING;

-- 2. MIGRACIÓN DE attendance_logs -> account_movements
-- Registros con payment_method = NULL ya están incluidos en los saldos iniciales (affects_balance = false).
INSERT INTO public.account_movements (
    account_code, movement_type, amount, movement_date, affects_balance,
    source_type, legacy_source_table, legacy_source_id, note
)
SELECT
    CASE
        WHEN a.payment_method = 'efectivo' THEN 'cash'
        WHEN a.payment_method = 'banco' THEN 'bank'
        ELSE 'legacy_pre_cutoff'
    END,
    'income',
    ROUND(a.total_price::numeric, 2),
    a.date::date,
    COALESCE(a.payment_method IN ('efectivo', 'banco'), false),
    CASE
        WHEN a.type = 'inyeccion' THEN 'manual_income'
        WHEN a.type = 'bono' OR a.name ILIKE '%[bono%' OR a.name ILIKE '%bono%' THEN 'legacy_bono_session'
        ELSE 'legacy_attendance_income'
    END,
    'attendance_logs',
    a.id,
    a.name
FROM public.attendance_logs a
WHERE a.total_price > 0
ON CONFLICT (legacy_source_table, legacy_source_id, movement_type)
    WHERE legacy_source_table IS NOT NULL AND legacy_source_id IS NOT NULL
    DO NOTHING;

-- 3. MIGRACIÓN DE expense_logs -> expenses + expense_items + account_movements
INSERT INTO public.expenses (id, expense_date, account_code, total_amount, status, note, legacy_source_id)
SELECT
    e.id,
    e.date::date,
    CASE
        WHEN e.payment_method = 'efectivo' THEN 'cash'
        WHEN e.payment_method = 'banco' THEN 'bank'
        ELSE 'legacy_pre_cutoff'
    END,
    ROUND(e.amount::numeric, 2),
    'confirmed',
    e.concept,
    e.id
FROM public.expense_logs e
WHERE e.amount > 0
ON CONFLICT (legacy_source_id) DO NOTHING;

INSERT INTO public.expense_items (expense_id, concept, category, quantity, unit_price)
SELECT
    e.id,
    e.concept,
    COALESCE(NULLIF(TRIM(e.category), ''), 'otros'),
    1,
    ROUND(e.amount::numeric, 2)
FROM public.expense_logs e
WHERE e.amount > 0
  AND NOT EXISTS (SELECT 1 FROM public.expense_items ei WHERE ei.expense_id = e.id);

INSERT INTO public.account_movements (
    account_code, movement_type, amount, movement_date, affects_balance,
    source_type, source_id, legacy_source_table, legacy_source_id, note
)
SELECT
    CASE
        WHEN e.payment_method = 'efectivo' THEN 'cash'
        WHEN e.payment_method = 'banco' THEN 'bank'
        ELSE 'legacy_pre_cutoff'
    END,
    'expense',
    ROUND(e.amount::numeric, 2),
    e.date::date,
    COALESCE(e.payment_method IN ('efectivo', 'banco'), false),
    'expense',
    e.id,
    'expense_logs',
    e.id,
    e.concept
FROM public.expense_logs e
WHERE e.amount > 0
ON CONFLICT (legacy_source_table, legacy_source_id, movement_type)
    WHERE legacy_source_table IS NOT NULL AND legacy_source_id IS NOT NULL
    DO NOTHING;

-- 4. MIGRACIÓN DE fund_transfers -> pares atómicos transfer_out / transfer_in
INSERT INTO public.account_movements (
    account_code, movement_type, amount, movement_date, affects_balance,
    transfer_group_id, source_type, source_id, legacy_source_table, legacy_source_id, note
)
SELECT
    CASE WHEN ft.direction = 'banco_to_efectivo' THEN 'bank' ELSE 'cash' END,
    'transfer_out',
    ROUND(ft.amount::numeric, 2),
    ft.created_at::date,
    true,
    ft.id,
    'transfer',
    ft.id,
    'fund_transfers',
    ft.id,
    ft.note
FROM public.fund_transfers ft
ON CONFLICT (legacy_source_table, legacy_source_id, movement_type)
    WHERE legacy_source_table IS NOT NULL AND legacy_source_id IS NOT NULL
    DO NOTHING;

INSERT INTO public.account_movements (
    account_code, movement_type, amount, movement_date, affects_balance,
    transfer_group_id, source_type, source_id, legacy_source_table, legacy_source_id, note
)
SELECT
    CASE WHEN ft.direction = 'banco_to_efectivo' THEN 'cash' ELSE 'bank' END,
    'transfer_in',
    ROUND(ft.amount::numeric, 2),
    ft.created_at::date,
    true,
    ft.id,
    'transfer',
    ft.id,
    'fund_transfers',
    ft.id,
    ft.note
FROM public.fund_transfers ft
ON CONFLICT (legacy_source_table, legacy_source_id, movement_type)
    WHERE legacy_source_table IS NOT NULL AND legacy_source_id IS NOT NULL
    DO NOTHING;

-- 5. MIGRACIÓN DE group_bonuses -> bonuses (los heredados conservan 'legacy_on_consumption')
INSERT INTO public.bonuses (
    id, label, bonus_scope, players, total_sessions, sessions_used,
    price_total, price_per_session, deferred_amount, recognized_amount,
    accounting_mode, status, legacy_source_id, created_at
)
SELECT
    b.id,
    b.group_name,
    CASE WHEN COALESCE(b.players, 1) > 1 THEN 'group' ELSE 'individual' END,
    COALESCE(b.players, 1),
    b.total_sessions,
    LEAST(b.sessions_used, b.total_sessions),
    ROUND(b.price_total::numeric, 2),
    ROUND(b.price_per_session::numeric, 2),
    ROUND((GREATEST(b.total_sessions - b.sessions_used, 0) * b.price_per_session)::numeric, 2),
    ROUND((LEAST(b.sessions_used, b.total_sessions) * b.price_per_session)::numeric, 2),
    'legacy_on_consumption',
    CASE WHEN b.is_active AND b.sessions_used < b.total_sessions THEN 'active' ELSE 'exhausted' END,
    b.id,
    COALESCE(b.created_at, NOW())
FROM public.group_bonuses b
ON CONFLICT (legacy_source_id) DO NOTHING;

-- 6. CONCILIACIÓN OBLIGATORIA (Solo lectura; comprueba que el nuevo libro cuadra al céntimo)
-- SELECT
--   SUM(CASE WHEN account_code='cash' AND affects_balance THEN CASE WHEN movement_type IN ('opening_balance','income','transfer_in','expense_reversal','deferred_in') THEN amount ELSE -amount END ELSE 0 END) AS cash_balance,   -- Esperado: 1871.25
--   SUM(CASE WHEN account_code='bank' AND affects_balance THEN CASE WHEN movement_type IN ('opening_balance','income','transfer_in','expense_reversal','deferred_in') THEN amount ELSE -amount END ELSE 0 END) AS bank_balance,   -- Esperado: 1646.66
--   SUM(CASE WHEN movement_type='income' THEN amount ELSE 0 END) AS income_total,   -- Esperado: 6058.89
--   SUM(CASE WHEN movement_type='expense' THEN amount ELSE 0 END) AS expense_total  -- Esperado: 2540.98
-- FROM public.account_movements;
