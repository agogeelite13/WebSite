-- ============================================================================
-- AGOGE ELITE — MIGRACIÓN 09: Anulación en el mismo día (sin resta en otro día)
-- Requiere Migración 03.
-- Naturaleza: aditiva e idempotente. Mantiene account_movements append-only.
-- Cambios:
--   1) void_account_movement() registra el contra-asiento con v_orig.movement_date
--      (mismo día y mes que el movimiento original) en lugar de CURRENT_DATE.
--   2) Si se anula un gasto, también marca public.expenses.status = 'voided'.
--   3) Mantiene REVOKE ALL FROM PUBLIC, anon y GRANT EXECUTE TO authenticated.
-- ============================================================================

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

    -- Usar v_orig.movement_date para que se anule en el mismo día y mes que el movimiento original
    INSERT INTO public.account_movements (
        account_code, movement_type, amount, movement_date, affects_balance,
        reverses_movement_id, source_type, source_id, note, created_by
    )
    VALUES (
        v_orig.account_code, v_rev_type, v_orig.amount, v_orig.movement_date, v_orig.affects_balance,
        v_orig.id, 'reversal', v_orig.id, 'ANULACIÓN: ' || trim(p_reason), v_actor
    )
    RETURNING id INTO v_rev_id;

    -- Si era un gasto, reflejar también el estado anulado en public.expenses
    IF v_orig.movement_type = 'expense' AND v_orig.source_id IS NOT NULL THEN
        UPDATE public.expenses
        SET status = 'voided',
            voided_at = NOW(),
            voided_by = v_actor
        WHERE id = v_orig.source_id
          AND status <> 'voided';
    END IF;

    INSERT INTO public.audit_logs (actor_id, entity, entity_id, action, payload)
    VALUES (
        v_actor, 'account_movements', v_orig.id, 'void_movement',
        jsonb_build_object('reversal_id', v_rev_id, 'reason', trim(p_reason), 'movement_date', v_orig.movement_date)
    );

    RETURN jsonb_build_object(
        'ok', true,
        'already_voided', false,
        'reversal_id', v_rev_id,
        'movement_date', v_orig.movement_date
    );
END;
$$;

REVOKE ALL ON FUNCTION public.void_account_movement(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.void_account_movement(UUID, TEXT) TO authenticated;
