/**
 * AGOGE ELITE - Secretary Module
 * Attendance & Financial Management (Income & Expenses)
 * v2 - Bono fix + Cartera/Banco separation
 */

import { escapeHTML, downloadCSV } from './utils.js';

let activeBonosData = [];
let cachedAttendanceLogs = [];
let cachedExpenseLogs = [];

// Saldos iniciales configurables (compatibilidad hasta activar backfill de account_movements)
const getInitialBalance = (key, fallback) => {
    const raw = localStorage.getItem(key);
    const parsed = raw !== null ? Number(raw) : NaN;
    return Number.isFinite(parsed) ? parsed : fallback;
};
const INITIAL_BALANCE_EFECTIVO = getInitialBalance('agoge_opening_cash', 856.25);
const INITIAL_BALANCE_BANCO = getInitialBalance('agoge_opening_bank', 657.81);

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
                    ${activeBonosData.map(b => `<option value="${b.id}" data-name="${b.group_name}" data-price="${b.price_per_session}" data-total="${b.total_sessions}" data-used="${b.sessions_used}" data-players="${b.players || 1}">${b.group_name} (${b.total_sessions - b.sessions_used} restantes - ${b.players || 1} pax)</option>`).join('')}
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

    // Exportación CSV bajo demanda (sustituye Google Sheets no-cors)
    document.getElementById('exportAttendanceCSVBtn')?.addEventListener('click', () => {
        if (cachedAttendanceLogs.length === 0) return alert('No hay registros de ingresos para exportar.');
        const headers = ['Fecha', 'Tipo', 'Concepto', 'Jugadores', 'Total (EUR)', 'Precio/Pax', 'Metodo Pago'];
        const rows = cachedAttendanceLogs.map(l => [
            l.date || '', l.type || '', l.name || '', l.players || 0,
            Number(l.total_price || 0).toFixed(2), Number(l.price_per_pax || 0).toFixed(2), l.payment_method || ''
        ]);
        downloadCSV(`agoge_ingresos_${new Date().toISOString().split('T')[0]}.csv`, headers, rows);
    });

    document.getElementById('exportExpensesCSVBtn')?.addEventListener('click', () => {
        if (cachedExpenseLogs.length === 0) return alert('No hay gastos para exportar.');
        const headers = ['Fecha', 'Categoria', 'Concepto', 'Importe (EUR)', 'Metodo Pago'];
        const rows = cachedExpenseLogs.map(e => [
            e.date || '', e.category || '', e.concept || '',
            Number(e.amount || 0).toFixed(2), e.payment_method || ''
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

        let successCount = 0;
        for (const row of rows) {
            const type = row.querySelector('.row-type').value;
            let name = row.querySelector('.row-name').value;
            const pax = parseInt(row.querySelector('.row-pax').value) || 0;
            const price = parseFloat(row.querySelector('.row-price').value) || 0;
            const payment = row.querySelector('.row-payment').value;

            if (type === 'bono') {
                const bonusSelect = row.querySelector('.row-bonus');
                const opt = bonusSelect.options[bonusSelect.selectedIndex];
                if (!opt.value) continue;
                const bonusId = opt.value;
                const maxSess = parseInt(opt.getAttribute('data-total'));
                const currentSess = parseInt(opt.getAttribute('data-used')) + 1;
                name = `${opt.getAttribute('data-name')} [BONO ${currentSess}/${maxSess}]`;
                
                await api.updateGroupBonus(bonusId, { 
                    sessions_used: currentSess, 
                    is_active: currentSess < maxSess 
                });
            }

            // Bonos: el precio por sesión se cuenta como ingreso al aplicar
            const logData = { 
                date, 
                type: type, 
                name, 
                players: pax, 
                total_price: price, 
                price_per_pax: pax > 0 ? (price / pax) : 0,
                payment_method: payment
            };
            if (await api.saveAttendanceLog(logData)) {
                successCount++;
            }
        }

        if (successCount > 0) {
            document.getElementById('authModal')?.classList.remove('is-open');
            renderSecretaryDashboard(api, els);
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

        let successCount = 0;
        for (const row of rows) {
            const q = parseFloat(row.querySelector('.row-qty').value) || 0;
            const p = parseFloat(row.querySelector('.row-price').value) || 0;
            const data = {
                date: date,
                concept: row.querySelector('.row-concept').value,
                category: row.querySelector('.row-category').value,
                amount: q * p,
                payment_method: row.querySelector('.row-payment').value
            };

            if (data.concept.trim() === '') continue;

            try {
                const success = await api.saveExpenseLog(data);
                if (success) {
                    successCount++;
                }
            } catch (err) {
                console.error('Expense Save Error:', err);
            }
        }

        if (successCount > 0) {
            document.getElementById('authModal')?.classList.remove('is-open');
            renderSecretaryDashboard(api, els);
            if (window.ui) window.ui.showToast('Gastos Guardados', `${successCount} registros procesados.`, 'success');
        } else {
            alert('No se pudo guardar ningún gasto. Revisa que el concepto no esté vacío.');
        }
    });

    els.transferForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const amount = parseFloat(document.getElementById('transferAmount').value);
        if (isNaN(amount) || amount <= 0) {
            alert('Introduce una cantidad válida mayor que 0.');
            return;
        }
        const data = {
            direction: document.getElementById('transferDirection').value,
            amount,
            note: document.getElementById('transferNote').value.trim() || null
        };
        try {
            const success = await api.saveFundTransfer(data);
            if (success) {
                document.getElementById('authModal')?.classList.remove('is-open');
                renderSecretaryDashboard(api, els);
                if (window.ui) window.ui.showToast('Transferencia Completada', 'Los fondos han sido movidos.', 'success');
            }
        } catch (err) {
            console.error('Fatal Transfer Error:', err);
            alert('Error Crítico: ' + err.message);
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
        const sess = parseInt(document.getElementById('bonusSessions').value);
        const price = parseFloat(document.getElementById('bonusPrice').value);
        const players = parseInt(document.getElementById('bonusPlayers')?.value) || 1;
        const groupName = document.getElementById('bonusName').value;
        const data = {
            group_name: groupName,
            total_sessions: sess,
            sessions_used: 0,
            price_total: price,
            price_per_session: (price / sess),
            players: players,
            is_active: true
        };
        if (await api.saveGroupBonus(data)) {
            document.getElementById('authModal')?.classList.remove('is-open');
            renderSecretaryDashboard(api, els);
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

    // Global Deletes
    window.adminDeleteAttendance = async (id) => {
        if (!confirm('¿Eliminar este registro de asistencia?')) return;
        
        // Check if this attendance was a bono session
        const logs = await api.getAttendanceLogs();
        const logToDelete = logs.find(l => l.id === id);
        
        if (logToDelete && logToDelete.name && logToDelete.name.includes('[BONO')) {
            // Extract group name (everything before " [BONO")
            const groupName = logToDelete.name.split(' [BONO')[0].trim();
            
            // Find matching bonus
            const bonos = await api.getGroupBonuses();
            const matchingBono = bonos.find(b => b.group_name === groupName);
            
            if (matchingBono && matchingBono.sessions_used > 0) {
                const newUsed = matchingBono.sessions_used - 1;
                await api.updateGroupBonus(matchingBono.id, {
                    sessions_used: newUsed,
                    is_active: true // Reactivar si estaba agotado
                });
            }
        }
        
        if (await api.deleteAttendanceLog(id)) renderSecretaryDashboard(api, els);
    };
    window.adminDeleteExpense = async (id) => {
        if (confirm('¿Eliminar este gasto?')) {
            if (await api.deleteExpenseLog(id)) renderSecretaryDashboard(api, els);
        }
    };
    window.adminDeleteBonus = async (id) => {
        if (confirm('¿Eliminar este bono?')) {
            if (await api.deleteGroupBonus(id)) renderSecretaryDashboard(api, els);
        }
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
    const logs = await api.getAttendanceLogs();
    const expenses = await api.getExpenseLogs();
    const bonos = await api.getGroupBonuses ? await api.getGroupBonuses() : [];
    activeBonosData = bonos.filter(b => b.is_active);
    cachedAttendanceLogs = logs || [];
    cachedExpenseLogs = expenses || [];

    if (!logs || !expenses) return;

    // Filters for attendance logs table
    const searchTerm = els.search ? els.search.value.toLowerCase().trim() : '';
    const filterDate = els.filterDate ? els.filterDate.value : '';
    const filterType = els.filterType ? els.filterType.value : 'all';

    const displayLogs = logs.filter(l => {
        const matchesSearch = !searchTerm || (l.name || '').toLowerCase().includes(searchTerm);
        const matchesDate = !filterDate || l.date === filterDate;
        const matchesType = filterType === 'all' || l.type === filterType;
        return matchesSearch && matchesDate && matchesType;
    });

    // Group logs by Date
    const groupedLogs = displayLogs.reduce((acc, log) => {
        if (!acc[log.date]) acc[log.date] = { date: log.date, items: [], totalPax: 0, totalPrice: 0 };
        acc[log.date].items.push(log);
        acc[log.date].totalPax += (log.players || 0);
        acc[log.date].totalPrice += (log.total_price || 0);
        return acc;
    }, {});

    const sortedDates = Object.keys(groupedLogs).sort((a, b) => new Date(b) - new Date(a));

    // Stats calculations
    const now = new Date();
    const currentYear = now.getFullYear();
    const currentMonth = now.getMonth();
    const currentDay = now.getDate();

    const isThisMonth = (dateVal) => {
        if (!dateVal) return false;
        if (typeof dateVal === 'string') {
            const clean = dateVal.trim();
            const matchYMD = clean.match(/^(\d{4})[-/](\d{1,2})/);
            if (matchYMD) {
                const y = parseInt(matchYMD[1], 10);
                const m = parseInt(matchYMD[2], 10) - 1;
                return y === currentYear && m === currentMonth;
            }
            const matchDMY = clean.match(/^\d{1,2}[-/](\d{1,2})[-/](\d{4})/);
            if (matchDMY) {
                const m = parseInt(matchDMY[1], 10) - 1;
                const y = parseInt(matchDMY[2], 10);
                return y === currentYear && m === currentMonth;
            }
        }
        const d = new Date(dateVal);
        return !isNaN(d.getTime()) && d.getFullYear() === currentYear && d.getMonth() === currentMonth;
    };

    const isToday = (dateVal) => {
        if (!dateVal) return false;
        if (typeof dateVal === 'string') {
            const clean = dateVal.trim();
            const matchYMD = clean.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
            if (matchYMD) {
                const y = parseInt(matchYMD[1], 10);
                const m = parseInt(matchYMD[2], 10) - 1;
                const d = parseInt(matchYMD[3], 10);
                return y === currentYear && m === currentMonth && d === currentDay;
            }
        }
        const d = new Date(dateVal);
        return !isNaN(d.getTime()) && d.getFullYear() === currentYear && d.getMonth() === currentMonth && d.getDate() === currentDay;
    };

    // Ingresos
    const incomeDay = logs.filter(l => isToday(l.date)).reduce((sum, l) => sum + (parseFloat(l.total_price) || 0), 0);
    const incomeMonth = logs.filter(l => isThisMonth(l.date)).reduce((sum, l) => sum + (parseFloat(l.total_price) || 0), 0);
    const incomeTotal = logs.reduce((sum, l) => sum + (parseFloat(l.total_price) || 0), 0);

    // Gastos
    const expenseMonth = expenses.filter(e => isThisMonth(e.date)).reduce((sum, e) => sum + (parseFloat(e.amount) || 0), 0);
    const expenseTotal = expenses.reduce((sum, e) => sum + (parseFloat(e.amount) || 0), 0);

    // Balances
    const netMonth = incomeMonth - expenseMonth;
    const netGlobal = incomeTotal - expenseTotal;
    
    // Ingresos nuevos (solo los que tienen método de pago marcado)
    const newEfectivo = logs.filter(l => l.payment_method === 'efectivo').reduce((sum, l) => sum + (parseFloat(l.total_price) || 0), 0);
    const newBanco = logs.filter(l => l.payment_method === 'banco').reduce((sum, l) => sum + (parseFloat(l.total_price) || 0), 0);
    
    // Transferencias y resumen desde el libro inmutable (account_movements) cuando RPC V2 está activa
    const summaryV2 = api.getFinancialSummaryV2
        ? await api.getFinancialSummaryV2(currentYear, currentMonth + 1)
        : null;

    const transfers = await api.getFundTransfers ? await api.getFundTransfers() : [];
    const newExpenseEfectivo = expenses.filter(e => e.payment_method === 'efectivo').reduce((sum, e) => sum + (parseFloat(e.amount) || 0), 0);
    const newExpenseBanco = expenses.filter(e => e.payment_method === 'banco').reduce((sum, e) => sum + (parseFloat(e.amount) || 0), 0);
    const transferToEfectivo = transfers.filter(t => t.direction === 'banco_to_efectivo').reduce((sum, t) => sum + (parseFloat(t.amount) || 0), 0);
    const transferToBanco = transfers.filter(t => t.direction === 'efectivo_to_banco').reduce((sum, t) => sum + (parseFloat(t.amount) || 0), 0);

    const effIncomeMonth = summaryV2 ? Number(summaryV2.income_month) : incomeMonth;
    const effExpenseMonth = summaryV2 ? Number(summaryV2.expense_month) : expenseMonth;
    const effIncomeTotal = summaryV2 ? Number(summaryV2.income_total) : incomeTotal;
    const effExpenseTotal = summaryV2 ? Number(summaryV2.expense_total) : expenseTotal;
    const effNetMonth = effIncomeMonth - effExpenseMonth;
    const effNetGlobal = effIncomeTotal - effExpenseTotal;
    const walletBalance = summaryV2
        ? Number(summaryV2.cash_balance)
        : INITIAL_BALANCE_EFECTIVO + newEfectivo - newExpenseEfectivo + transferToEfectivo - transferToBanco;
    const bankBalance = summaryV2
        ? Number(summaryV2.bank_balance)
        : INITIAL_BALANCE_BANCO + newBanco - newExpenseBanco + transferToBanco - transferToEfectivo;

    // Actualizar elementos en UI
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

    // Render Grouped Attendance
    els.list.innerHTML = sortedDates.length > 0 ? sortedDates.map(date => {
        const g = groupedLogs[date];
        const rowId = `details-${date.replace(/-/g, '')}`;
        return `
            <tr class="sec-grouped-row" onclick="document.getElementById('${rowId}').classList.toggle('hidden')" style="cursor:pointer; background: rgba(212,175,55,0.02);">
                <td data-label="Fecha" style="font-family:monospace; color:var(--gold); font-weight:bold;">${date}</td>
                <td data-label="Tipo"><span class="sec-type-badge sec-type-badge--grupo">PARTIDA</span></td>
                <td data-label="Concepto" style="text-align:left; font-weight:700;">RESUMEN JORNADA ${date}</td>
                <td data-label="Pax">${g.totalPax}</td>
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
                                    <th style="text-align:left; padding: 5px;">TIPO</th>
                                    <th style="text-align:left; padding: 5px;">NOMBRE / CONCEPTO</th>
                                    <th style="padding: 5px;">PAX</th>
                                    <th style="padding: 5px;">TOTAL</th>
                                    <th style="padding: 5px;">PAGO</th>
                                    <th style="padding: 5px;">ACCIONES</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${g.items.map(item => `
                                    <tr>
                                        <td><span class="sec-type-badge sec-type-badge--${escapeHTML(item.type)}" style="font-size:0.55rem;">${escapeHTML((item.type || '').toUpperCase())}</span></td>
                                        <td style="text-align:left;">${escapeHTML(item.name)}</td>
                                        <td>${item.players}</td>
                                        <td>${item.total_price.toFixed(2)} €</td>
                                        <td><span style="font-size:0.6rem; color:var(--text-muted);">${item.payment_method === 'banco' ? '<i class="fas fa-university"></i>' : '<i class="fas fa-money-bill-wave"></i>'}</span></td>
                                        <td>
                                            <button class="btn btn--outline btn--sm" style="font-size:0.55rem; padding: 2px 6px; border-color:var(--gold); color:var(--gold); margin-right:5px;" onclick="event.stopPropagation(); adminEditAttendance('${item.id}')">Editar</button>
                                            <button class="btn btn--outline btn--sm" style="font-size:0.55rem; padding: 2px 6px; border-color:var(--red); color:var(--red);" onclick="event.stopPropagation(); adminDeleteAttendance('${item.id}')">Borrar</button>
                                        </td>
                                    </tr>
                                `).join('')}
                            </tbody>
                        </table>
                    </div>
                </td>
            </tr>
        `;
    }).join('') : '<tr><td colspan="7">No hay partidas.</td></tr>';

    // Render Expenses
    els.expList.innerHTML = expenses.length > 0 ? expenses.map(e => {
        const cat = (e.category || 'otros').toLowerCase();
        const amt = parseFloat(e.amount) || 0;
        const concept = e.concept || 'Gasto';
        const date = e.date || '';
        return `
        <tr>
            <td data-label="Fecha" style="font-family:monospace; font-size:0.7rem;">${escapeHTML(date)}</td>
            <td data-label="Cat."><span class="sec-type-badge sec-type-badge--${escapeHTML(cat)}">${escapeHTML(cat.toUpperCase())}</span></td>
            <td data-label="Concepto" style="font-weight:bold;">${escapeHTML(concept)}</td>
            <td data-label="Importe" style="color:var(--blood-light);">${amt.toFixed(2)} €</td>
            <td data-label="Pago" style="font-size:0.8rem; color:var(--text-muted);">${e.payment_method === 'banco' ? '<i class="fas fa-university"></i>' : '<i class="fas fa-money-bill-wave"></i>'}</td>
            <td data-label="Acción">
                <button class="btn btn--outline btn--sm" style="border-color:var(--gold); color:var(--gold); margin-right:5px;" onclick="adminEditExpense('${e.id}')">Editar</button>
                <button class="btn btn--outline btn--sm" onclick="adminDeleteExpense('${e.id}')">Borrar</button>
            </td>
        </tr>
    `;
    }).join('') : '<tr><td colspan="6">No hay gastos.</td></tr>';

    // Render Bonos (CON CONTADOR CORRECTO)
    if (els.bonosList) {
        els.bonosList.innerHTML = bonos.length > 0 ? bonos.map(b => `
            <tr style="opacity: ${b.is_active ? '1' : '0.5'};">
                <td style="font-weight:bold; color:var(--gold);">${escapeHTML(b.group_name)} <span style="font-size:0.65rem; color:var(--text-muted);">(${b.players || 1} pax)</span></td>
                <td style="font-family:monospace; font-weight:bold; color:${b.is_active ? 'var(--bronze-light)' : '#888'};">${b.sessions_used} / ${b.total_sessions}</td>
                <td>${b.price_total.toFixed(2)} € <span style="font-size:0.7rem; color:var(--bronze-light);">(${b.price_per_session.toFixed(2)}€/s)</span></td>
                <td><span class="sec-type-badge ${b.is_active ? 'sec-type-badge--grupo' : 'sec-type-badge--individual'}">${b.is_active ? 'ACTIVO' : 'AGOTADO'}</span></td>
                <td>
                    <button class="btn btn--outline btn--sm" style="border-color:var(--gold); color:var(--gold); margin-right:5px;" onclick="adminEditBonus('${b.id}')">Editar</button>
                    <button class="btn btn--outline btn--sm" onclick="adminDeleteBonus('${b.id}')">Borrar</button>
                </td>
            </tr>
        `).join('') : '<tr><td colspan="5">No hay bonos.</td></tr>';
    }
};
