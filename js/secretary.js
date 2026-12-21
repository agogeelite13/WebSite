/**
 * AGOGE ELITE - Secretary Module
 * Attendance & Financial Management (Income & Expenses)
 * v2 - Bono fix + Cartera/Banco separation
 */

import { escapeHTML, downloadCSV, createIdempotencyKey } from './utils.js';

let activeBonosData = [];
let cachedIncomeMovements = [];
let cachedExpenseRows = [];

const toAccountCode = (val) => (val === 'banco' || val === 'bank' ? 'bank' : 'cash');
const accountLabel = (code) => {
    if (code === 'bank') return '<i class="fas fa-university" title="Banco"></i>';
    if (code === 'cash') return '<i class="fas fa-money-bill-wave" title="Efectivo"></i>';
    return '<span style="font-size:0.6rem; opacity:0.6;" title="Histórico previo al corte">HIST</span>';
};

export const initSecretary = (api) => {
    if (window._secretaryInitialized) return;
    window._secretaryInitialized = true;
    
    const els = {
        addBtn: document.getElementById('addAttendanceBtn'),
        addExtraBtn: document.getElementById('addExtraIncomeBtn'),
        modal: document.getElementById('attendanceModalWrap'),
        form: document.getElementById('attendanceForm'),
        list: document.getElementById('secretaryAttendanceList'),
        expList: document.getElementById('secretaryExpenseList'),
        search: document.getElementById('secSearchName'),
        filterDate: document.getElementById('secFilterDate'),
        filterType: document.getElementById('secFilterType'),
        stats: {
            day: document.getElementById('statIncomeDay'),
            month: document.getElementById('statIncomeMonth'),
            expMonth: document.getElementById('statExpenseMonth'),
            expTotal: document.getElementById('statExpenseTotal'),
            netBalance: document.getElementById('statNetBalance'),
            incomeTotal: document.getElementById('statIncomeTotal'),
            balanceTotal: document.getElementById('statBalanceTotal'),
            walletTotal: document.getElementById('statWalletTotal'),
            bankTotal: document.getElementById('statBankTotal'),
            count: document.getElementById('statAttendanceCount')
        },
        // Toggles
        viewIngresosBtn: document.getElementById('viewIngresosBtn'),
        viewGastosBtn: document.getElementById('viewGastosBtn'),
        viewBonosBtn: document.getElementById('viewBonosBtn'),
        ingresosWrap: document.getElementById('secIngresosWrap'),
        gastosWrap: document.getElementById('secGastosWrap'),
        bonosWrap: document.getElementById('secBonosWrap'),
        // Expense elements
        addExpBtn: document.getElementById('addExpenseBtn'),
        expModal: document.getElementById('expenseModalWrap'),
        expForm: document.getElementById('expenseForm'),
        // Bonos elements
        addBonoBtn: document.getElementById('addBonoBtn'),
        bonusModal: document.getElementById('bonusModalWrap'),
        bonusForm: document.getElementById('bonusForm'),
        bonosList: document.getElementById('secretaryBonosList'),
        // Transfer elements
        transferBtn: document.getElementById('transferFundsBtn'),
        transferModal: document.getElementById('transferModalWrap'),
        transferForm: document.getElementById('transferForm'),
        // Edit elements
        editModal: document.getElementById('editModalWrap'),
        editForm: document.getElementById('editForm')
    };

    if (!els.list) return;

    // Load initial data
    renderSecretaryDashboard(api, els);

    // View Toggles
    const setupToggles = () => {
        const resetToggles = () => {
            [els.viewIngresosBtn, els.viewGastosBtn, els.viewBonosBtn].forEach(btn => btn?.classList.remove('active'));
            [els.ingresosWrap, els.gastosWrap, els.bonosWrap].forEach(wrap => wrap?.classList.add('hidden'));
        };

        els.viewIngresosBtn?.addEventListener('click', () => {
            resetToggles();
            els.viewIngresosBtn.classList.add('active');
            els.ingresosWrap.classList.remove('hidden');
        });

        els.viewGastosBtn?.addEventListener('click', () => {
            resetToggles();
            els.viewGastosBtn.classList.add('active');
            els.gastosWrap.classList.remove('hidden');
        });

        els.viewBonosBtn?.addEventListener('click', () => {
            resetToggles();
            els.viewBonosBtn.classList.add('active');
            els.bonosWrap.classList.remove('hidden');
        });
    };
    setupToggles();

    // Filters for lists
    [els.search, els.filterDate, els.filterType].forEach(el => {
        el?.addEventListener('input', () => renderSecretaryDashboard(api, els));
    });

    // --- SESSION BUILDER LOGIC ---

    const addSessionRow = (data = null) => {
        const container = document.getElementById('sessionItemsContainer');
        if (!container) return;

        const row = document.createElement('div');
        row.className = 'session-row';
        row.style.cssText = 'background: rgba(255,255,255,0.03); padding: 12px; border-radius: 8px; margin-bottom: 10px; border: 1px solid rgba(255,255,255,0.05);';
        
        row.innerHTML = `
            <div style="display: flex; gap: 8px; margin-bottom: 8px;">
                <select class="form-input row-type" style="flex: 1; font-size: 0.7rem; height: 35px; padding: 0 5px;">
                    <option value="individual">Indiv.</option>
                    <option value="grupo">Grupo</option>
                    <option value="bono">Bono</option>
                    <option value="inyeccion">Extra</option>
                </select>
                <select class="form-input row-bonus hidden" style="flex: 2; font-size: 0.7rem; height: 35px; padding: 0 5px;">
                    <option value="">-- Bono --</option>
                    ${activeBonosData.map(b => `<option value="${escapeHTML(b.id)}" data-name="${escapeHTML(b.label)}" data-price="${b.price_per_session}" data-total="${b.total_sessions}" data-used="${b.sessions_used}" data-players="${b.players || 1}">${escapeHTML(b.label)} (${b.total_sessions - b.sessions_used} restantes - ${b.players || 1} pax)</option>`).join('')}
                </select>
                <input type="text" class="form-input row-name" placeholder="Nombre" style="flex: 2; font-size: 0.7rem; height: 35px;">
                <button type="button" class="btn btn--outline remove-row-btn" style="padding: 0 10px; border-color: rgba(229,57,53,0.3); color: var(--red); height: 35px;">&times;</button>
            </div>
            <div style="display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 8px;">
                <div style="display: flex; align-items: center; gap: 5px;">
                    <span style="font-size: 0.6rem; color: #666;">PAX:</span>
                    <input type="number" class="form-input row-pax" value="1" min="1" style="font-size: 0.7rem; height: 30px; padding: 0 5px;">
                </div>
                <div style="display: flex; align-items: center; gap: 5px;">
                    <span style="font-size: 0.6rem; color: #666;">TOTAL:</span>
                    <input type="number" class="form-input row-price" value="0.00" step="0.01" style="font-size: 0.7rem; height: 30px; padding: 0 5px;">
                </div>
                <div style="display: flex; align-items: center; gap: 5px;">
                    <select class="form-input row-payment" style="font-size: 0.65rem; height: 30px; padding: 0 3px;">
                        <option value="efectivo">EFECTIVO</option>
                        <option value="banco">BANCO</option>
                    </select>
                </div>
            </div>
        `;

        container.appendChild(row);

        const typeSelect = row.querySelector('.row-type');
        const bonusSelect = row.querySelector('.row-bonus');
        const nameInput = row.querySelector('.row-name');
        const paxInput = row.querySelector('.row-pax');
        const priceInput = row.querySelector('.row-price');
        const paymentSelect = row.querySelector('.row-payment');

        typeSelect.addEventListener('change', () => {
            const val = typeSelect.value;
            bonusSelect.classList.toggle('hidden', val !== 'bono');
            nameInput.classList.toggle('hidden', val === 'bono');
            priceInput.readOnly = (val === 'bono');
            if (val === 'bono') {
                paxInput.value = 1;
                paymentSelect.value = 'banco'; // Bonos suelen ser por banco
            }
            if (val === 'inyeccion') nameInput.value = 'Ingreso Extra';
            updateSessionTotals();
        });

        bonusSelect.addEventListener('change', () => {
            const opt = bonusSelect.options[bonusSelect.selectedIndex];
            if (opt.value) {
                priceInput.value = opt.getAttribute('data-price');
                paxInput.value = opt.getAttribute('data-players') || 1;
            }
            updateSessionTotals();
        });

        [paxInput, priceInput].forEach(el => el.addEventListener('input', updateSessionTotals));
        row.querySelector('.remove-row-btn').addEventListener('click', () => {
            row.remove();
            updateSessionTotals();
        });

        if (data) {
            typeSelect.value = data.type || 'individual';
            nameInput.value = data.name || '';
            paxInput.value = data.pax || 1;
            priceInput.value = data.price || 0;
            if (data.payment) paymentSelect.value = data.payment;
            typeSelect.dispatchEvent(new Event('change'));
        }
    };

    const updateSessionTotals = () => {
        let totalPax = 0;
        let totalPrice = 0;
        document.querySelectorAll('.session-row').forEach(row => {
            totalPax += parseInt(row.querySelector('.row-pax').value) || 0;
            totalPrice += parseFloat(row.querySelector('.row-price').value) || 0;
        });
        const paxDisplay = document.getElementById('sessionTotalPax');
        const priceDisplay = document.getElementById('sessionTotalPrice');
        if (paxDisplay) paxDisplay.textContent = totalPax;
        if (priceDisplay) priceDisplay.textContent = totalPrice.toFixed(2) + ' €';
    };

    document.getElementById('addRowBtn')?.addEventListener('click', () => addSessionRow());

    // --- EXPENSE BUILDER LOGIC ---

    const addExpenseRow = (data = null) => {
        const container = document.getElementById('expenseItemsContainer');
        if (!container) return;

        const row = document.createElement('div');
        row.className = 'expense-row';
        row.style.cssText = 'background: rgba(255,255,255,0.03); padding: 12px; border-radius: 8px; margin-bottom: 10px; border: 1px solid rgba(255,255,255,0.05);';
        
        row.innerHTML = `
            <div style="display: flex; gap: 8px; margin-bottom: 8px;">
                <input type="text" class="form-input row-concept" placeholder="Concepto / Artículo" style="flex: 2; font-size: 0.7rem; height: 35px;">
                <select class="form-input row-category" style="flex: 1.2; font-size: 0.7rem; height: 35px; padding: 0 5px;">
                    <option value="material">MATERIAL</option>
                    <option value="reparacion">REPARAC.</option>
                    <option value="marketing">MARKET.</option>
                    <option value="logistica">LOGÍST.</option>
                    <option value="otros">OTROS</option>
                </select>
                <button type="button" class="btn btn--outline remove-row-btn" style="padding: 0 10px; border-color: rgba(229,57,53,0.3); color: var(--red); height: 35px;">&times;</button>
            </div>
            <div style="display: grid; grid-template-columns: 0.7fr 1fr 1fr; gap: 8px;">
                <div style="display: flex; align-items: center; gap: 5px;">
                    <span style="font-size: 0.6rem; color: #666;">UD:</span>
                    <input type="number" class="form-input row-qty" value="1" min="1" style="font-size: 0.7rem; height: 30px; padding: 0 5px;">
                </div>
                <div style="display: flex; align-items: center; gap: 5px;">
                    <span style="font-size: 0.6rem; color: #666;">P.UD:</span>
                    <input type="number" class="form-input row-price" value="0.00" step="0.01" style="font-size: 0.7rem; height: 30px; padding: 0 5px;">
                </div>
                <div style="display: flex; align-items: center; gap: 5px;">
                    <select class="form-input row-payment" style="font-size: 0.65rem; height: 30px; padding: 0 3px; flex:1;">
                        <option value="efectivo">EFECTIVO</option>
                        <option value="banco">BANCO</option>
                    </select>
                </div>
            </div>
            <div style="text-align: right; margin-top: 5px; font-size: 0.65rem; color: var(--gold); opacity: 0.8;">
                TOTAL FILA: <span class="row-total-display">0.00</span> €
            </div>
        `;

        container.appendChild(row);

        const qtyInput = row.querySelector('.row-qty');
        const priceInput = row.querySelector('.row-price');
        const totalDisplay = row.querySelector('.row-total-display');

        const updateRowTotal = () => {
            const q = parseFloat(qtyInput.value) || 0;
            const p = parseFloat(priceInput.value) || 0;
            totalDisplay.textContent = (q * p).toFixed(2);
            updateExpenseTotals();
        };

        [qtyInput, priceInput].forEach(el => el.addEventListener('input', updateRowTotal));
        
        row.querySelector('.remove-row-btn').addEventListener('click', () => {
            row.remove();
            updateExpenseTotals();
        });

        if (data) {
            row.querySelector('.row-concept').value = data.concept || '';
            row.querySelector('.row-category').value = data.category || 'material';
            row.querySelector('.row-qty').value = data.qty || 1;
            row.querySelector('.row-price').value = data.amount || 0;
            row.querySelector('.row-payment').value = data.payment || 'efectivo';
            updateRowTotal();
        }
    };

    const updateExpenseTotals = () => {
        let total = 0;
        document.querySelectorAll('.expense-row').forEach(row => {
            const q = parseFloat(row.querySelector('.row-qty').value) || 0;
            const p = parseFloat(row.querySelector('.row-price').value) || 0;
            total += (q * p);
        });
        const display = document.getElementById('expenseTotalAmount');
        if (display) display.textContent = total.toFixed(2) + ' €';
    };

    document.getElementById('addExpRowBtn')?.addEventListener('click', () => addExpenseRow());

    // Exportación CSV bajo demanda desde el libro inmutable (account_movements / expenses)
    document.getElementById('exportAttendanceCSVBtn')?.addEventListener('click', () => {
        if (cachedIncomeMovements.length === 0) return alert('No hay registros de ingresos para exportar.');
        const headers = ['Fecha', 'Origen', 'Concepto', 'Importe (EUR)', 'Cuenta'];
        const rows = cachedIncomeMovements.map(m => [
            m.movement_date || '', m.source_type || m.movement_type || '', m.note || '',
            Number(m.amount || 0).toFixed(2), m.account_code || ''
        ]);
        downloadCSV(`agoge_ingresos_${new Date().toISOString().split('T')[0]}.csv`, headers, rows);
    });

    document.getElementById('exportExpensesCSVBtn')?.addEventListener('click', () => {
        if (cachedExpenseRows.length === 0) return alert('No hay gastos para exportar.');
        const headers = ['Fecha', 'Categoria', 'Concepto', 'Importe (EUR)', 'Cuenta'];
        const rows = cachedExpenseRows.map(e => [
            e.date || '', e.category || '', e.concept || '',
            Number(e.amount || 0).toFixed(2), e.account_code || ''
        ]);
        downloadCSV(`agoge_gastos_${new Date().toISOString().split('T')[0]}.csv`, headers, rows);
    });

    // Add Attendance Button (Now "Match" button)
    els.addBtn?.addEventListener('click', () => {
        const authModal = document.getElementById('authModal');
        if (authModal) authModal.classList.add('is-open');
        document.getElementById('loginFormWrap')?.classList.add('hidden');
        document.getElementById('registerFormWrap')?.classList.add('hidden');
        
        els.modal.classList.remove('hidden');
        els.expModal.classList.add('hidden');
        els.bonusModal?.classList.add('hidden');
        els.editModal?.classList.add('hidden');
        els.transferModal?.classList.add('hidden');
        
        document.getElementById('sessionItemsContainer').innerHTML = '';
        addSessionRow();
        document.getElementById('attModalTitle').textContent = 'REGISTRO DE PARTIDA';
        const dateInput = document.getElementById('attDate');
        if (dateInput) dateInput.value = new Date().toISOString().split('T')[0];
        updateSessionTotals();
    });

    els.addExtraBtn?.addEventListener('click', () => {
        const authModal = document.getElementById('authModal');
        if (authModal) authModal.classList.add('is-open');
        document.getElementById('loginFormWrap')?.classList.add('hidden');
        els.modal.classList.remove('hidden');
        els.expModal.classList.add('hidden');
        els.bonusModal?.classList.add('hidden');
        
        document.getElementById('sessionItemsContainer').innerHTML = '';
        addSessionRow({ type: 'inyeccion', name: 'Ingreso Extra', pax: 1, price: 0 });
        document.getElementById('attModalTitle').textContent = 'NUEVO INGRESO EXTRA';
        const dateInput = document.getElementById('attDate');
        if (dateInput) dateInput.value = new Date().toISOString().split('T')[0];
        updateSessionTotals();
    });

    // Form: Match Session Submit
    els.form?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const date = document.getElementById('attDate').value;
        const rows = document.querySelectorAll('.session-row');
        if (rows.length === 0) return alert('Añade al menos una fila.');

        const submitBtn = els.form.querySelector('button[type="submit"]');
        if (submitBtn) submitBtn.disabled = true;

        let successCount = 0;
        const errors = [];
        try {
            for (const row of rows) {
                const type = row.querySelector('.row-type').value;
                const name = row.querySelector('.row-name').value.trim();
                const pax = parseInt(row.querySelector('.row-pax').value) || 0;
                const price = parseFloat(row.querySelector('.row-price').value) || 0;
                const accountCode = toAccountCode(row.querySelector('.row-payment').value);

                if (type === 'bono') {
                    const bonusSelect = row.querySelector('.row-bonus');
                    const opt = bonusSelect.options[bonusSelect.selectedIndex];
                    if (!opt.value) continue;
                    const note = `${opt.getAttribute('data-name')} [BONO]`;
                    const { error } = await api.consumeBonusSessionV2(opt.value, null, accountCode, note);
                    if (error) errors.push(error.message);
                    else successCount++;
                } else {
                    if (price <= 0) {
                        errors.push(`Importe inválido en "${name || type}" (debe ser > 0 €).`);
                        continue;
                    }
                    const note = name ? `${name} (${pax} pax)` : `${type} (${pax} pax)`;
                    const sourceType = type === 'inyeccion' ? 'manual_income' : 'match_income';
                    const { error } = await api.recordIncomeMovementV2({
                        accountCode,
                        amount: price,
                        date,
                        sourceType,
                        note,
                        idempotencyKey: createIdempotencyKey('inc')
                    });
                    if (error) errors.push(error.message);
                    else successCount++;
                }
            }
        } finally {
            if (submitBtn) submitBtn.disabled = false;
        }

        if (errors.length > 0) {
            alert('Algunas operaciones fallaron:\n' + errors.join('\n'));
        }
        if (successCount > 0) {
            document.getElementById('authModal')?.classList.remove('is-open');
            renderSecretaryDashboard(api, els);
            if (window.ui) window.ui.showToast('Registrado', `${successCount} movimiento(s) guardados en el libro.`, 'success');
        }
    });

    // Transfer Funds Button
    els.transferBtn?.addEventListener('click', () => {
        const authModal = document.getElementById('authModal');
        if (authModal) authModal.classList.add('is-open');
        // Hide other forms inside the modal
        document.getElementById('loginFormWrap')?.classList.add('hidden');
        document.getElementById('registerFormWrap')?.classList.add('hidden');
        els.modal?.classList.add('hidden');
        els.bonusModal?.classList.add('hidden');
        els.expModal?.classList.add('hidden');
        els.editModal?.classList.add('hidden');
        
        els.transferModal?.classList.remove('hidden');
        els.transferForm?.reset();
    });

    // Add Expense Button
    els.addExpBtn?.addEventListener('click', () => {
        const authModal = document.getElementById('authModal');
        if (authModal) authModal.classList.add('is-open');
        // Hide other forms inside the modal
        document.getElementById('loginFormWrap')?.classList.add('hidden');
        els.modal.classList.add('hidden');
        els.bonusModal?.classList.add('hidden');
        els.editModal?.classList.add('hidden');
        els.transferModal?.classList.add('hidden');
        
        els.expModal.classList.remove('hidden');
        document.getElementById('expenseItemsContainer').innerHTML = '';
        addExpenseRow();
        const dateInput = document.getElementById('expDate');
        if (dateInput) dateInput.value = new Date().toISOString().split('T')[0];
        updateExpenseTotals();
    });

    els.expForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const date = document.getElementById('expDate').value;
        const rows = document.querySelectorAll('.expense-row');
        if (rows.length === 0) return alert('Añade al menos una fila de gasto.');

        const submitBtn = els.expForm.querySelector('button[type="submit"]');
        if (submitBtn) submitBtn.disabled = true;

        // Agrupar líneas por cuenta (cash / bank) para enviar 1 gasto atómico por cuenta
        const byAccount = { cash: [], bank: [] };
        for (const row of rows) {
            const concept = row.querySelector('.row-concept').value.trim();
            if (!concept) continue;
            const quantity = parseFloat(row.querySelector('.row-qty').value) || 0;
            const unit_price = parseFloat(row.querySelector('.row-price').value) || 0;
            const category = row.querySelector('.row-category').value || 'otros';
            const accountCode = toAccountCode(row.querySelector('.row-payment').value);
            if (quantity <= 0 || unit_price < 0) continue;
            byAccount[accountCode].push({ concept, category, quantity, unit_price });
        }

        let successCount = 0;
        const errors = [];
        try {
            for (const accountCode of ['cash', 'bank']) {
                const items = byAccount[accountCode];
                if (items.length === 0) continue;
                const note = items.length === 1 ? items[0].concept : `${items[0].concept} (+${items.length - 1} más)`;
                const { error } = await api.recordExpenseWithItemsV2({
                    accountCode,
                    date,
                    items,
                    note,
                    idempotencyKey: createIdempotencyKey('exp')
                });
                if (error) errors.push(error.message);
                else successCount += items.length;
            }
        } finally {
            if (submitBtn) submitBtn.disabled = false;
        }

        if (errors.length > 0) {
            alert('Error al guardar gastos:\n' + errors.join('\n'));
        }
        if (successCount > 0) {
            document.getElementById('authModal')?.classList.remove('is-open');
            renderSecretaryDashboard(api, els);
            if (window.ui) window.ui.showToast('Gastos Guardados', `${successCount} línea(s) registradas de forma atómica.`, 'success');
        } else if (errors.length === 0) {
            alert('No se pudo guardar ningún gasto. Revisa concepto, cantidad y precio.');
        }
    });

    els.transferForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const amount = parseFloat(document.getElementById('transferAmount').value);
        if (isNaN(amount) || amount <= 0) {
            alert('Introduce una cantidad válida mayor que 0.');
            return;
        }
        const direction = document.getElementById('transferDirection').value;
        const fromAccount = direction === 'banco_to_efectivo' ? 'bank' : 'cash';
        const toAccount = direction === 'banco_to_efectivo' ? 'cash' : 'bank';
        const note = document.getElementById('transferNote').value.trim() || null;

        const submitBtn = els.transferForm.querySelector('button[type="submit"]');
        if (submitBtn) submitBtn.disabled = true;
        try {
            const { error } = await api.createAccountTransferV2(fromAccount, toAccount, amount, note);
            if (error) {
                alert('Error al transferir fondos: ' + error.message);
                return;
            }
            document.getElementById('authModal')?.classList.remove('is-open');
            renderSecretaryDashboard(api, els);
            if (window.ui) window.ui.showToast('Transferencia Completada', 'Par atómico registrado en el libro.', 'success');
        } catch (err) {
            console.error('Fatal Transfer Error:', err);
            alert('Error Crítico: ' + err.message);
        } finally {
            if (submitBtn) submitBtn.disabled = false;
        }
    });

    // Add Bono Button
    els.addBonoBtn?.addEventListener('click', () => {
        const authModal = document.getElementById('authModal');
        if (authModal) authModal.classList.add('is-open');
        document.getElementById('loginFormWrap')?.classList.add('hidden');
        document.getElementById('registerFormWrap')?.classList.add('hidden');
        els.bonusModal?.classList.remove('hidden');
        els.modal?.classList.add('hidden');
        els.expModal?.classList.add('hidden');
        els.editModal?.classList.add('hidden');
        els.transferModal?.classList.add('hidden');
        els.bonusForm?.reset();
    });

    els.bonusForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const totalSessions = parseInt(document.getElementById('bonusSessions').value);
        const priceTotal = parseFloat(document.getElementById('bonusPrice').value);
        const players = parseInt(document.getElementById('bonusPlayers')?.value) || 1;
        const label = document.getElementById('bonusName').value.trim();
        const accountCode = 'bank';

        if (!label || !totalSessions || totalSessions <= 0 || isNaN(priceTotal) || priceTotal < 0) {
            alert('Revisa el nombre, las sesiones y el precio total del bono.');
            return;
        }

        const submitBtn = els.bonusForm.querySelector('button[type="submit"]');
        if (submitBtn) submitBtn.disabled = true;
        try {
            const { error } = await api.createBonusPurchaseV2({
                label, totalSessions, players, priceTotal, accountCode
            });
            if (error) {
                alert('Error al crear el bono: ' + error.message);
                return;
            }
            document.getElementById('authModal')?.classList.remove('is-open');
            renderSecretaryDashboard(api, els);
            if (window.ui) window.ui.showToast('Bono Creado', 'Registrado sin caducidad (reconocimiento al consumo).', 'success');
        } finally {
            if (submitBtn) submitBtn.disabled = false;
        }
    });

    // Edit Form Submit
    els.editForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const id = document.getElementById('editItemId').value;
        const type = document.getElementById('editItemType').value;
        
        const date = document.getElementById('editDate').value;
        const name = document.getElementById('editName').value;
        const v1 = parseFloat(document.getElementById('editValue1').value);
        const v2 = parseFloat(document.getElementById('editValue2').value);
        const option = document.getElementById('editOption').value;
        const option2 = document.getElementById('editOption2').value;

        if (type === 'attendance') {
            const updates = { date, name, players: parseInt(v1), total_price: v2, payment_method: option };
            if (await api.updateAttendanceLog(id, updates)) _closeEdit();
        } else if (type === 'expense') {
            const updates = { 
                date, 
                concept: name, 
                category: option, 
                amount: v2, 
                payment_method: option2 
            };
            if (await api.updateExpenseLog(id, updates)) _closeEdit();
        } else if (type === 'bonus') {
            const v3 = parseInt(document.getElementById('editValue3').value) || 0;
            const updates = { 
                group_name: name, 
                total_sessions: parseInt(v1), 
                price_total: v2, 
                sessions_used: v3,
                players: parseInt(option),
                price_per_session: v2 / (parseInt(v1) || 1),
                is_active: v3 < parseInt(v1)
            };
            if (await api.updateGroupBonus(id, updates)) _closeEdit();
        }
    });

    const _closeEdit = () => {
        document.getElementById('authModal')?.classList.remove('is-open');
        renderSecretaryDashboard(api, els);
    };

    // Modal Close
    document.getElementById('modalClose')?.addEventListener('click', () => {
        document.getElementById('authModal')?.classList.remove('is-open');
    });

    // Global Voids (append-only: anulación por contra-asiento, nunca borrado físico)
    window.adminVoidMovement = async (id) => {
        const reason = prompt('Motivo de la anulación (quedará registrado en auditoría):');
        if (!reason || !reason.trim()) return;
        const { error } = await api.voidAccountMovementV2(id, reason.trim());
        if (error) {
            alert('Error al anular movimiento: ' + error.message);
            return;
        }
        if (window.ui) window.ui.showToast('Movimiento Anulado', 'Contra-asiento registrado en el libro.', 'success');
        renderSecretaryDashboard(api, els);
    };
    window.adminConsumeBonus = async (bonusId, label) => {
        if (!confirm(`¿Consumir 1 sesión del bono "${label}"?`)) return;
        const { error } = await api.consumeBonusSessionV2(bonusId, null, 'bank', `${label} [BONO]`);
        if (error) {
            alert('Error al consumir bono: ' + error.message);
            return;
        }
        if (window.ui) window.ui.showToast('Sesión Consumida', 'Reconocimiento contable aplicado.', 'success');
        renderSecretaryDashboard(api, els);
    };
    window.adminShowBonusHistory = async (bonusId, label) => {
        const movs = await api.getBonusMovementsV2(bonusId);
        if (!movs.length) return alert(`El bono "${label}" aún no tiene movimientos.`);
        const lines = movs.map(m => `${(m.created_at || '').slice(0, 10)} | ${m.kind.toUpperCase()} | ${m.delta_sessions >= 0 ? '+' : ''}${m.delta_sessions} ses. | ${Number(m.recognized_amount || 0).toFixed(2)} € | ${m.note || ''}`);
        alert(`HISTORIAL DE BONO: ${label}\n\n` + lines.join('\n'));
    };

    // Global Edits
    window.adminEditAttendance = async (id) => {
        const logs = await api.getAttendanceLogs();
        const item = logs.find(l => l.id === id);
        if (!item) return;

        const authModal = document.getElementById('authModal');
        if (authModal) authModal.classList.add('is-open');
        els.modal.classList.add('hidden');
        els.expModal.classList.add('hidden');
        els.bonusModal.classList.add('hidden');
        els.transferModal.classList.add('hidden');
        els.editModal.classList.remove('hidden');

        document.getElementById('editModalTitle').textContent = 'EDITAR ASISTENCIA';
        document.getElementById('editItemId').value = id;
        document.getElementById('editItemType').value = 'attendance';
        document.getElementById('editDate').value = item.date;
        document.getElementById('editName').value = item.name;
        
        document.getElementById('editLabelName').textContent = 'Nombre / Concepto';
        document.getElementById('editLabelValue1').textContent = 'Nº Personas';
        document.getElementById('editValue1').value = item.players;
        document.getElementById('editLabelValue2').textContent = 'Importe Total (€)';
        document.getElementById('editValue2').value = item.total_price;
        
        document.getElementById('editExtraFieldWrap').classList.add('hidden');
        document.getElementById('editOption2Wrap').classList.add('hidden');
        document.getElementById('editLabelOption').textContent = 'Método de Pago';
        
        const optSelect = document.getElementById('editOption');
        optSelect.innerHTML = `
            <option value="efectivo" ${item.payment_method === 'efectivo' ? 'selected' : ''}>EFECTIVO</option>
            <option value="banco" ${item.payment_method === 'banco' ? 'selected' : ''}>BANCO</option>
        `;
    };

    window.adminEditExpense = async (id) => {
        const expenses = await api.getExpenseLogs();
        const item = expenses.find(e => e.id === id);
        if (!item) return;

        const authModal = document.getElementById('authModal');
        if (authModal) authModal.classList.add('is-open');
        document.getElementById('loginFormWrap')?.classList.add('hidden');
        document.getElementById('registerFormWrap')?.classList.add('hidden');
        els.editModal.classList.remove('hidden');
        els.modal.classList.add('hidden');
        els.expModal.classList.add('hidden');
        els.bonusModal.classList.add('hidden');
        els.transferModal?.classList.add('hidden');

        document.getElementById('editModalTitle').textContent = 'EDITAR GASTO';
        document.getElementById('editItemId').value = id;
        document.getElementById('editItemType').value = 'expense';
        document.getElementById('editDate').value = item.date;
        document.getElementById('editName').value = item.concept;
        
        document.getElementById('editLabelName').textContent = 'Concepto';
        document.getElementById('editLabelValue1').textContent = '---'; // No usado para gasto simple
        document.getElementById('editValue1').value = 0;
        document.getElementById('editValue1').dataset.extra = item.payment_method; // Pass through payment method
        document.getElementById('editLabelValue2').textContent = 'Importe (€)';
        document.getElementById('editValue2').value = item.amount;
        
        document.getElementById('editExtraFieldWrap').classList.add('hidden');
        document.getElementById('editOption2Wrap').classList.remove('hidden');
        
        document.getElementById('editLabelOption').textContent = 'Categoría';
        const optSelect = document.getElementById('editOption');
        const cats = ['material', 'reparacion', 'marketing', 'logistica', 'otros'];
        optSelect.innerHTML = cats.map(c => `<option value="${c}" ${item.category === c ? 'selected' : ''}>${c.toUpperCase()}</option>`).join('');

        document.getElementById('editLabelOption2').textContent = 'Método de Pago';
        const optSelect2 = document.getElementById('editOption2');
        optSelect2.innerHTML = `
            <option value="efectivo" ${item.payment_method === 'efectivo' ? 'selected' : ''}>EFECTIVO (CAJA)</option>
            <option value="banco" ${item.payment_method === 'banco' ? 'selected' : ''}>BANCO (TRANSF.)</option>
        `;
    };

    window.adminEditBonus = async (id) => {
        const bonos = await api.getGroupBonuses();
        const item = bonos.find(b => b.id === id);
        if (!item) return;

        const authModal = document.getElementById('authModal');
        if (authModal) authModal.classList.add('is-open');
        document.getElementById('loginFormWrap')?.classList.add('hidden');
        document.getElementById('registerFormWrap')?.classList.add('hidden');
        els.editModal.classList.remove('hidden');
        els.modal.classList.add('hidden');
        els.expModal.classList.add('hidden');
        els.bonusModal.classList.add('hidden');
        els.transferModal?.classList.add('hidden');

        document.getElementById('editModalTitle').textContent = 'EDITAR BONO';
        document.getElementById('editItemId').value = id;
        document.getElementById('editItemType').value = 'bonus';
        document.getElementById('editDate').value = new Date().toISOString().split('T')[0]; // Bonos don't have date, just use today
        document.getElementById('editName').value = item.group_name;
        
        document.getElementById('editLabelName').textContent = 'Nombre del Grupo';
        document.getElementById('editLabelValue1').textContent = 'Total Sesiones';
        document.getElementById('editValue1').value = item.total_sessions;
        document.getElementById('editLabelValue2').textContent = 'Precio Total (€)';
        document.getElementById('editValue2').value = item.price_total;
        
        document.getElementById('editExtraFieldWrap').classList.remove('hidden');
        document.getElementById('editOption2Wrap').classList.add('hidden');
        document.getElementById('editValue3').value = item.sessions_used;

        document.getElementById('editLabelOption').textContent = 'Nº Personas en Bono';
        const optSelect = document.getElementById('editOption');
        optSelect.innerHTML = [1,2,3,4,5,6,7,8,9,10].map(n => `<option value="${n}" ${item.players === n ? 'selected' : ''}>${n} PERSONAS</option>`).join('');
    };
};

export const renderSecretaryDashboard = async (api, els) => {
    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth();
    const todayStr = `${currentYear}-${String(currentMonth + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

    const [movements, expensesV2, bonosV2, summaryV2] = await Promise.all([
        api.getAccountMovementsV2 ? api.getAccountMovementsV2() : [],
        api.getExpensesV2 ? api.getExpensesV2() : [],
        api.getBonusesV2 ? api.getBonusesV2() : [],
        api.getFinancialSummaryV2 ? api.getFinancialSummaryV2(currentYear, currentMonth + 1) : null
    ]);

    activeBonosData = (bonosV2 || []).filter(b => b.status === 'active' && b.sessions_used < b.total_sessions);

    // Track reversed movement IDs so UI clearly marks voided rows
    const reversedIds = new Set(
        (movements || []).filter(m => m.reverses_movement_id).map(m => m.reverses_movement_id)
    );

    const incomeMovs = (movements || []).filter(m => m.movement_type === 'income' || m.movement_type === 'income_reversal' || m.movement_type === 'refund');
    cachedIncomeMovements = incomeMovs;

    // Flatten expense rows for CSV export & display
    const expenseMovsById = new Map();
    (movements || []).filter(m => m.movement_type === 'expense' && m.source_id).forEach(m => {
        expenseMovsById.set(m.source_id, m);
    });
    cachedExpenseRows = (expensesV2 || []).map(e => {
        const firstItem = Array.isArray(e.expense_items) && e.expense_items[0] ? e.expense_items[0] : null;
        return {
            date: e.expense_date || '',
            category: firstItem?.category || 'otros',
            concept: e.note || firstItem?.concept || 'Gasto',
            amount: Number(e.total_amount || 0),
            account_code: e.account_code
        };
    });

    // Filters (in-memory, zero extra DB requests)
    const searchTerm = els.search ? els.search.value.toLowerCase().trim() : '';
    const filterDate = els.filterDate ? els.filterDate.value : '';
    const filterType = els.filterType ? els.filterType.value : 'all';

    const displayMovs = incomeMovs.filter(m => {
        const matchesSearch = !searchTerm || (m.note || '').toLowerCase().includes(searchTerm);
        const matchesDate = !filterDate || m.movement_date === filterDate;
        const matchesType = filterType === 'all'
            || (filterType === 'inyeccion' && m.source_type === 'manual_income')
            || (filterType === 'grupo' && (m.source_type === 'legacy_bono_session' || m.source_type === 'bonus_consumption'))
            || (filterType === 'individual' && (m.source_type === 'match_income' || m.source_type === 'legacy_attendance_income'));
        return matchesSearch && matchesDate && matchesType;
    });

    // Group income movements by date
    const groupedMovs = displayMovs.reduce((acc, m) => {
        const d = m.movement_date || 'sin-fecha';
        if (!acc[d]) acc[d] = { date: d, items: [], totalPrice: 0 };
        acc[d].items.push(m);
        const sign = m.movement_type === 'income' ? 1 : -1;
        acc[d].totalPrice += sign * (parseFloat(m.amount) || 0);
        return acc;
    }, {});
    const sortedDates = Object.keys(groupedMovs).sort((a, b) => new Date(b) - new Date(a));

    // Today's income directly from account_movements
    const incomeDay = incomeMovs
        .filter(m => m.movement_date === todayStr)
        .reduce((sum, m) => sum + (m.movement_type === 'income' ? 1 : -1) * (parseFloat(m.amount) || 0), 0);

    // All summary stats directly from RPC get_financial_summary (account_movements)
    const effIncomeMonth = summaryV2 ? Number(summaryV2.income_month) : 0;
    const effExpenseMonth = summaryV2 ? Number(summaryV2.expense_month) : 0;
    const effIncomeTotal = summaryV2 ? Number(summaryV2.income_total) : 0;
    const effExpenseTotal = summaryV2 ? Number(summaryV2.expense_total) : 0;
    const effNetMonth = effIncomeMonth - effExpenseMonth;
    const effNetGlobal = effIncomeTotal - effExpenseTotal;
    const walletBalance = summaryV2 ? Number(summaryV2.cash_balance) : 0;
    const bankBalance = summaryV2 ? Number(summaryV2.bank_balance) : 0;

    if (els.stats.day) els.stats.day.textContent = incomeDay.toFixed(2) + ' €';
    if (els.stats.month) els.stats.month.textContent = effIncomeMonth.toFixed(2) + ' €';
    if (els.stats.expMonth) els.stats.expMonth.textContent = effExpenseMonth.toFixed(2) + ' €';
    if (els.stats.expTotal) els.stats.expTotal.textContent = effExpenseTotal.toFixed(2) + ' €';
    if (els.stats.netBalance) {
        els.stats.netBalance.textContent = `${effNetMonth.toFixed(2)} €`;
        els.stats.netBalance.style.color = effNetMonth >= 0 ? 'var(--gold)' : 'var(--blood-light)';
    }
    if (els.stats.incomeTotal) els.stats.incomeTotal.textContent = effIncomeTotal.toFixed(2) + ' €';
    if (els.stats.balanceTotal) {
        els.stats.balanceTotal.textContent = `${effNetGlobal.toFixed(2)} €`;
        els.stats.balanceTotal.style.color = effNetGlobal >= 0 ? 'var(--gold)' : 'var(--blood-light)';
    }
    if (els.stats.walletTotal) els.stats.walletTotal.textContent = walletBalance.toFixed(2) + ' €';
    if (els.stats.bankTotal) els.stats.bankTotal.textContent = bankBalance.toFixed(2) + ' €';

    // Render Grouped Income Movements (append-only)
    els.list.innerHTML = sortedDates.length > 0 ? sortedDates.map(date => {
        const g = groupedMovs[date];
        const rowId = `details-${date.replace(/-/g, '')}`;
        return `
            <tr class="sec-grouped-row" onclick="document.getElementById('${rowId}').classList.toggle('hidden')" style="cursor:pointer; background: rgba(212,175,55,0.02);">
                <td data-label="Fecha" style="font-family:monospace; color:var(--gold); font-weight:bold;">${escapeHTML(date)}</td>
                <td data-label="Tipo"><span class="sec-type-badge sec-type-badge--grupo">LIBRO</span></td>
                <td data-label="Concepto" style="text-align:left; font-weight:700;">RESUMEN JORNADA ${escapeHTML(date)} (${g.items.length})</td>
                <td data-label="Pax">-</td>
                <td data-label="Total" style="color:var(--gold); font-weight:bold;">${g.totalPrice.toFixed(2)} €</td>
                <td data-label="Info"><span style="font-size:0.6rem; opacity:0.6;">[+] VER DETALLE</span></td>
                <td data-label="Acciones">---</td>
            </tr>
            <tr id="${rowId}" class="hidden" style="background: rgba(0,0,0,0.15);">
                <td colspan="7" style="padding: 10px;">
                    <div style="border-left: 2px solid var(--gold); padding-left: 15px;">
                        <table style="width:100%; font-size:0.75rem;">
                            <thead>
                                <tr style="border-bottom: 1px solid rgba(255,255,255,0.05);">
                                    <th style="text-align:left; padding: 5px;">ORIGEN</th>
                                    <th style="text-align:left; padding: 5px;">CONCEPTO</th>
                                    <th style="padding: 5px;">IMPORTE</th>
                                    <th style="padding: 5px;">CUENTA</th>
                                    <th style="padding: 5px;">ACCIÓN</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${g.items.map(item => {
                                    const isVoided = reversedIds.has(item.id);
                                    const isReversal = item.movement_type !== 'income';
                                    const amt = (isReversal ? -1 : 1) * (parseFloat(item.amount) || 0);
                                    return `
                                    <tr style="${isVoided ? 'opacity:0.45; text-decoration:line-through;' : ''}">
                                        <td><span class="sec-type-badge sec-type-badge--${isReversal ? 'otros' : 'grupo'}" style="font-size:0.55rem;">${escapeHTML((item.source_type || item.movement_type).toUpperCase())}</span></td>
                                        <td style="text-align:left;">${escapeHTML(item.note || '')}</td>
                                        <td style="color:${isReversal ? 'var(--blood-light)' : 'inherit'};">${amt.toFixed(2)} €</td>
                                        <td>${accountLabel(item.account_code)}</td>
                                        <td>
                                            ${(!isVoided && !isReversal)
                                                ? `<button class="btn btn--outline btn--sm" style="font-size:0.55rem; padding: 2px 6px; border-color:var(--red); color:var(--red);" onclick="event.stopPropagation(); adminVoidMovement('${escapeHTML(item.id)}')">Anular</button>`
                                                : `<span style="font-size:0.55rem; opacity:0.6;">${isVoided ? 'ANULADO' : 'REVERSIÓN'}</span>`}
                                        </td>
                                    </tr>`;
                                }).join('')}
                            </tbody>
                        </table>
                    </div>
                </td>
            </tr>
        `;
    }).join('') : '<tr><td colspan="7">No hay movimientos de ingreso.</td></tr>';

    // Render Expenses (from expenses + expense_items)
    els.expList.innerHTML = (expensesV2 || []).length > 0 ? expensesV2.map(e => {
        const items = Array.isArray(e.expense_items) ? e.expense_items : [];
        const cat = (items[0]?.category || 'otros').toLowerCase();
        const amt = parseFloat(e.total_amount) || 0;
        const summaryConcept = items.length > 1
            ? `${e.note || items[0].concept} (${items.length} líneas)`
            : (e.note || items[0]?.concept || 'Gasto');
        const mov = expenseMovsById.get(e.id);
        const isVoided = mov ? reversedIds.has(mov.id) : false;
        return `
        <tr style="${isVoided ? 'opacity:0.45; text-decoration:line-through;' : ''}">
            <td data-label="Fecha" style="font-family:monospace; font-size:0.7rem;">${escapeHTML(e.expense_date || '')}</td>
            <td data-label="Cat."><span class="sec-type-badge sec-type-badge--${escapeHTML(cat)}">${escapeHTML(cat.toUpperCase())}</span></td>
            <td data-label="Concepto" style="font-weight:bold;">${escapeHTML(summaryConcept)}</td>
            <td data-label="Importe" style="color:var(--blood-light);">${amt.toFixed(2)} €</td>
            <td data-label="Pago" style="font-size:0.8rem; color:var(--text-muted);">${accountLabel(e.account_code)}</td>
            <td data-label="Acción">
                ${(mov && !isVoided)
                    ? `<button class="btn btn--outline btn--sm" style="border-color:var(--red); color:var(--red);" onclick="adminVoidMovement('${escapeHTML(mov.id)}')">Anular</button>`
                    : `<span style="font-size:0.65rem; opacity:0.6;">${isVoided ? 'ANULADO' : 'OK'}</span>`}
            </td>
        </tr>
    `;
    }).join('') : '<tr><td colspan="6">No hay gastos.</td></tr>';

    // Render Bonos (from bonuses — sin caducidad, con consumo y trazabilidad)
    if (els.bonosList) {
        els.bonosList.innerHTML = (bonosV2 || []).length > 0 ? bonosV2.map(b => {
            const isActive = b.status === 'active' && b.sessions_used < b.total_sessions;
            const modeTag = b.accounting_mode === 'legacy_on_consumption' ? 'LEGACY' : 'CONSUMO';
            return `
            <tr style="opacity: ${isActive ? '1' : '0.6'};">
                <td style="font-weight:bold; color:var(--gold);">${escapeHTML(b.label)} <span style="font-size:0.65rem; color:var(--text-muted);">(${b.players || 1} pax · ${modeTag})</span></td>
                <td style="font-family:monospace; font-weight:bold; color:${isActive ? 'var(--bronze-light)' : '#888'};">${b.sessions_used} / ${b.total_sessions}</td>
                <td>${Number(b.price_total || 0).toFixed(2)} € <span style="font-size:0.7rem; color:var(--bronze-light);">(${Number(b.price_per_session || 0).toFixed(2)}€/s)</span></td>
                <td><span class="sec-type-badge ${isActive ? 'sec-type-badge--grupo' : 'sec-type-badge--individual'}">${isActive ? 'ACTIVO' : escapeHTML((b.status || 'AGOTADO').toUpperCase())}</span></td>
                <td>
                    ${isActive ? `<button class="btn btn--outline btn--sm" style="border-color:var(--gold); color:var(--gold); margin-right:5px;" onclick="adminConsumeBonus('${escapeHTML(b.id)}', '${escapeHTML(b.label).replace(/'/g, "\\'")}')">+1 Ses.</button>` : ''}
                    <button class="btn btn--outline btn--sm" onclick="adminShowBonusHistory('${escapeHTML(b.id)}', '${escapeHTML(b.label).replace(/'/g, "\\'")}')">Historial</button>
                </td>
            </tr>`;
        }).join('') : '<tr><td colspan="5">No hay bonos.</td></tr>';
    }
};
