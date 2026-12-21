-- Tabla para almacenar las Transferencias de Fondos (Banco <-> Efectivo)
CREATE TABLE IF NOT EXISTS public.fund_transfers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    direction TEXT NOT NULL CHECK (direction IN ('banco_to_efectivo', 'efectivo_to_banco')),
    amount NUMERIC(10, 2) NOT NULL CHECK (amount > 0),
    note TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Políticas RLS para lectura y escritura
ALTER TABLE public.fund_transfers ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Enable all for all users" ON public.fund_transfers
    FOR ALL
    USING (true)
    WITH CHECK (true);
