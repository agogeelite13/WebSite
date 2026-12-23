/**
 * AGOGE ELITE - Secretary Module
 * Attendance & Financial Management (Income & Expenses)
 * v2 - Bono fix + Cartera/Banco separation
 */

import { escapeHTML, downloadCSV, createIdempotencyKey } from './utils.js';
import { TARIFFS, calculateRegistrationPricing, filterExpenses } from './economy.js';

let activeBonosData = [];
let cachedIncomeMovements = [];
let cachedExpenseRows = [];
let currentExpenseSubmitKey = null;
let currentSessionSubmitKey = null;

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
        modal: document.getElementById('secAttendanceModal'),
        form: document.getElementById('attendanceForm'),
        list: document.getElementById('secretaryAttendanceList'),
        expList: document.getElementById('secretaryExpenseList'),
        search: document.getElementById('secSearchName'),
        filterDate: document.getElementById('secFilterDate'),
        filterType: document.getElementById('secFilterType'),
        filterCategory: document.getElementById('secFilterCategory'),
        filterPayment: document.getElementById('secFilterPayment'),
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
        expModal: document.getElementById('secExpenseModal'),
        expForm: document.getElementById('expenseForm'),
        // Bonos elements
        addBonoBtn: document.getElementById('addBonoBtn'),
        bonusModal: document.getElementById('secBonusModal'),
        bonusForm: document.getElementById('bonusForm'),
        bonosList: document.getElementById('secretaryBonosList'),
        // Transfer elements
        transferBtn: document.getElementById('transferFundsBtn'),
        transferModal: document.getElementById('secTransferModal'),
        transferForm: document.getElementById('transferForm')
    };

    const openSecModal = (modalEl) => {
        if (!modalEl) return;
        modalEl.classList.add('is-open');
    };
    const closeSecModal = (modalEl) => {
        if (!modalEl) return;
        modalEl.classList.remove('is-open');
    };
    document.querySelectorAll('[data-sec-close]').forEach(el => {
        el.addEventListener('click', () => {
            const targetId = el.getAttribute('data-sec-close');
            closeSecModal(document.getElementById(targetId));
        });
    });

    // Tarifas rápidas configurables (basadas en tarifas oficiales de js/economy.js)
    const DEFAULT_PRESETS = [
        { label: 'Partida pública', price: TARIFFS.MATCH_PUBLIC, pax: 1, type: 'individual', hasRental: false, magazines: 0, payment: 'efectivo' },
        { label: 'Partida + Alquiler', price: TARIFFS.MATCH_PUBLIC + TARIFFS.RENTAL_EQUIPMENT, pax: 1, type: 'individual', hasRental: true, magazines: 0, payment: 'efectivo' },
        { label: 'Grupo (4 pax)', price: TARIFFS.MATCH_PUBLIC * 4, pax: 4, type: 'grupo', hasRental: false, magazines: 0, payment: 'banco' }
    ];
    const getPresets = () => {
        try {
            const raw = localStorage.getItem('agoge_sec_presets');
            if (!raw) return DEFAULT_PRESETS;
            const parsed = JSON.parse(raw);
            return Array.isArray(parsed) && parsed.length ? parsed : DEFAULT_PRESETS;
        } catch {
            return DEFAULT_PRESETS;
        }
    };
    const renderQuickPresets = () => {
        const bar = document.getElementById('quickPresetsBar');
        if (!bar) return;
        const presets = getPresets();
        bar.innerHTML = presets.map((p, idx) => `
            <button type="button" class="btn btn--outline btn--sm sec-preset-btn" data-preset-idx="${idx}"
                style="font-size:0.68rem; padding:5px 10px; border-color:rgba(255,193,7,0.35); color:var(--gold);">
                + ${escapeHTML(p.label)} (${Number(p.price || 0).toFixed(0)} €)
            </button>
        `).join('');
        bar.querySelectorAll('.sec-preset-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const p = presets[parseInt(btn.getAttribute('data-preset-idx'), 10)];
                if (!p) return;
                addSessionRow({
                    type: p.type || 'individual',
                    name: p.label,
                    pax: p.pax || 1,
                    price: p.price || 0,
                    hasRental: Boolean(p.hasRental),
                    magazines: p.magazines || 0,
                    payment: p.payment || 'efectivo'
                });
                updateSessionTotals();
            });
        });
    };
    document.getElementById('editPresetsBtn')?.addEventListener('click', () => {
        const current = getPresets().map(p => `${p.label}=${p.price}`).join(', ');
        const input = prompt('Edita tarifas rápidas (formato: Nombre=Precio, separadas por coma).\nDeja vacío para restaurar las predeterminadas:', current);
        if (input === null) return;
        if (!input.trim()) {
            localStorage.removeItem('agoge_sec_presets');
            renderQuickPresets();
            return;
        }
        const parsed = input.split(',').map(part => {
            const [lbl, val] = part.split('=').map(s => (s || '').trim());
            const num = parseFloat(val);
            if (!lbl || isNaN(num) || num < 0) return null;
            return { label: lbl, price: num, pax: 1, type: 'individual', payment: 'efectivo' };
        }).filter(Boolean);
        if (parsed.length) {
            localStorage.setItem('agoge_sec_presets', JSON.stringify(parsed));
            renderQuickPresets();
        }
    });

    if (!els.list) return;

    // Load initial data
    renderSecretaryDashboard(api, els);

    // View Toggles (also adapts filter bar to active tab)
    const setupToggles = () => {
        const resetToggles = () => {
            [els.viewIngresosBtn, els.viewGastosBtn, els.viewBonosBtn].forEach(btn => btn?.classList.remove('active'));
            [els.ingresosWrap, els.gastosWrap, els.bonosWrap].forEach(wrap => wrap?.classList.add('hidden'));
        };

        els.viewIngresosBtn?.addEventListener('click', () => {
            resetToggles();
            els.viewIngresosBtn.classList.add('active');
            els.ingresosWrap.classList.remove('hidden');
            els.filterType?.classList.remove('hidden');
            els.filterCategory?.classList.add('hidden');
            els.filterPayment?.classList.add('hidden');
        });

        els.viewGastosBtn?.addEventListener('click', () => {
            resetToggles();
            els.viewGastosBtn.classList.add('active');
            els.gastosWrap.classList.remove('hidden');
            els.filterType?.classList.add('hidden');
            els.filterCategory?.classList.remove('hidden');
            els.filterPayment?.classList.remove('hidden');
        });

        els.viewBonosBtn?.addEventListener('click', () => {
            resetToggles();
            els.viewBonosBtn.classList.add('active');
            els.bonosWrap.classList.remove('hidden');
            els.filterType?.classList.add('hidden');
            els.filterCategory?.classList.add('hidden');
            els.filterPayment?.classList.add('hidden');
        });
    };
    setupToggles();

    // Filters for lists
    [els.search, els.filterDate, els.filterType, els.filterCategory, els.filterPayment].forEach(el => {
        el?.addEventListener('input', () => renderSecretaryDashboard(api, els));
        el?.addEventListener('change', () => renderSecretaryDashboard(api, els));
    });

    // --- SESSION BUILDER LOGIC (Dynamic Individual / Group / Bono / Extra) ---

    const addSessionRow = (data = null) => {
        const container = document.getElementById('sessionItemsContainer');
        if (!container) return;

        const row = document.createElement('div');
        row.className = 'session-row';
        row.dataset.rowKey = createIdempotencyKey('inc');
        row.style.cssText = 'background: rgba(255,255,255,0.03); padding: 12px; border-radius: 8px; margin-bottom: 10px; border: 1px solid rgba(255,255,255,0.08);';

        row.innerHTML = `
            <div style="display: flex; gap: 8px; margin-bottom: 8px;">
                <select class="form-input row-type" style="flex: 1; font-size: 0.72rem; height: 36px; padding: 0 6px;">
                    <option value="individual">Individual</option>
                    <option value="grupo">Grupo</option>
                    <option value="bono">Bono</option>
                    <option value="inyeccion">Extra</option>
                </select>
                <select class="form-input row-bonus hidden" style="flex: 2; font-size: 0.72rem; height: 36px; padding: 0 6px;">
                    <option value="">-- Seleccionar bono --</option>
                    ${activeBonosData.map(b => `<option value="${escapeHTML(b.id)}" data-name="${escapeHTML(b.label)}" data-price="${b.price_per_session}" data-total="${b.total_sessions}" data-used="${b.sessions_used}" data-players="${b.players || 1}">${escapeHTML(b.label)} (${b.total_sessions - b.sessions_used} rest. · ${b.players || 1} pax)</option>`).join('')}
                </select>
                <input type="text" class="form-input row-name" placeholder="Jugador / Grupo" style="flex: 2; font-size: 0.72rem; height: 36px;">
                <button type="button" class="btn btn--outline remove-row-btn" style="padding: 0 10px; border-color: rgba(229,57,53,0.3); color: var(--red); height: 36px;">&times;</button>
            </div>
            <div class="row-rental-controls" style="display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-bottom: 8px; font-size: 0.72rem;">
                <label class="row-rental-toggle" style="display:flex; align-items:center; gap:6px; cursor:pointer; color:var(--white);">
                    <input type="checkbox" class="row-has-rental"> Alquiler (+${TARIFFS.RENTAL_EQUIPMENT.toFixed(0)} €/p)
                </label>
                <label class="row-rental-pax-wrap hidden" style="display:flex; align-items:center; gap:5px; color:var(--text-muted);">
                    <span>Pax alq.:</span>
                    <input type="number" class="form-input row-rental-pax" value="1" min="0" style="width:54px; height:30px; padding:0 6px; font-size:0.72rem;">
                </label>
                <label class="row-mags-wrap hidden" style="display:flex; align-items:center; gap:5px; color:var(--text-muted);">
                    <span>Carg. (${TARIFFS.MAGAZINE_PRICE.toFixed(2)} €):</span>
                    <input type="number" class="form-input row-mags" value="0" min="0" style="width:54px; height:30px; padding:0 6px; font-size:0.72rem;">
                </label>
            </div>
            <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(95px, 1fr)); gap: 8px; align-items: center;">
                <div class="row-pax-wrap hidden" style="display: flex; align-items: center; gap: 5px;">
                    <span style="font-size: 0.65rem; color: #888;">PAX:</span>
                    <input type="number" class="form-input row-pax" value="2" min="1" style="font-size: 0.72rem; height: 32px; padding: 0 6px;">
                </div>
                <div style="display: flex; align-items: center; gap: 5px;">
                    <span style="font-size: 0.65rem; color: #888;">TOTAL:</span>
                    <input type="number" class="form-input row-price" value="${TARIFFS.MATCH_PUBLIC.toFixed(2)}" step="0.01" min="0" style="font-size: 0.72rem; height: 32px; padding: 0 6px;">
                </div>
                <div style="display: flex; align-items: center; gap: 5px;">
                    <select class="form-input row-payment" style="font-size: 0.68rem; height: 32px; padding: 0 4px;">
                        <option value="efectivo">EFECTIVO</option>
                        <option value="banco">BANCO</option>
                    </select>
                </div>
            </div>
            <div class="row-breakdown" style="margin-top:6px; font-size:0.66rem; color:var(--bronze-light); text-align:right;"></div>
        `;

        container.appendChild(row);

        const typeSelect = row.querySelector('.row-type');
        const bonusSelect = row.querySelector('.row-bonus');
        const nameInput = row.querySelector('.row-name');
        const paxWrap = row.querySelector('.row-pax-wrap');
        const paxInput = row.querySelector('.row-pax');
        const rentalControls = row.querySelector('.row-rental-controls');
        const hasRentalInput = row.querySelector('.row-has-rental');
        const rentalPaxWrap = row.querySelector('.row-rental-pax-wrap');
        const rentalPaxInput = row.querySelector('.row-rental-pax');
        const magsWrap = row.querySelector('.row-mags-wrap');
        const magsInput = row.querySelector('.row-mags');
        const priceInput = row.querySelector('.row-price');
        const paymentSelect = row.querySelector('.row-payment');
        const breakdownEl = row.querySelector('.row-breakdown');

        const recalcRow = () => {
            const val = typeSelect.value;
            if (val === 'individual' || val === 'grupo') {
                const pricing = calculateRegistrationPricing({
                    type: val,
                    pax: val === 'individual' ? 1 : paxInput.value,
                    hasRental: hasRentalInput.checked,
                    rentalPax: val === 'grupo' ? rentalPaxInput.value : 1,
                    magazines: magsInput.value
                });
                priceInput.value = pricing.total.toFixed(2);
                breakdownEl.textContent = pricing.breakdownText;
                row.dataset.computedBreakdown = pricing.breakdownText;
                row.dataset.computedPax = String(pricing.pax);
                rentalPaxWrap.classList.toggle('hidden', !(val === 'grupo' && hasRentalInput.checked));
                magsWrap.classList.toggle('hidden', !hasRentalInput.checked);
            } else {
                breakdownEl.textContent = val === 'bono' ? 'Consumo de bono existente (sin doble ingreso)' : 'Importe manual libre';
                row.dataset.computedBreakdown = '';
                row.dataset.computedPax = val === 'bono' ? String(parseInt(paxInput.value, 10) || 1) : '1';
            }
            updateSessionTotals();
        };

        typeSelect.addEventListener('change', () => {
            const val = typeSelect.value;
            const isMatch = (val === 'individual' || val === 'grupo');
            bonusSelect.classList.toggle('hidden', val !== 'bono');
            nameInput.classList.toggle('hidden', val === 'bono');
            paxWrap.classList.toggle('hidden', val !== 'grupo');
            rentalControls.classList.toggle('hidden', !isMatch);
            priceInput.readOnly = (val === 'bono' || isMatch);
            if (val === 'individual') {
                paxInput.value = 1;
            } else if (val === 'grupo') {
                if ((parseInt(paxInput.value, 10) || 1) < 2) paxInput.value = 2;
                rentalPaxInput.value = paxInput.value;
            } else if (val === 'bono') {
                hasRentalInput.checked = false;
                paxInput.value = 1;
                paymentSelect.value = 'banco';
            } else if (val === 'inyeccion') {
                hasRentalInput.checked = false;
                if (!nameInput.value) nameInput.value = 'Ingreso Extra';
            }
            recalcRow();
        });

        paxInput.addEventListener('input', () => {
            if (typeSelect.value === 'grupo') {
                const maxP = Math.max(1, parseInt(paxInput.value, 10) || 1);
                rentalPaxInput.max = String(maxP);
                if (!rentalPaxInput.dataset.touched) rentalPaxInput.value = String(maxP);
                else if (parseInt(rentalPaxInput.value, 10) > maxP) rentalPaxInput.value = String(maxP);
            }
            recalcRow();
        });
        rentalPaxInput.addEventListener('input', () => {
            rentalPaxInput.dataset.touched = '1';
            recalcRow();
        });
        hasRentalInput.addEventListener('change', () => {
            if (typeSelect.value === 'grupo' && hasRentalInput.checked && !rentalPaxInput.dataset.touched) {
                rentalPaxInput.value = paxInput.value;
            }
            recalcRow();
        });
        magsInput.addEventListener('input', recalcRow);
        priceInput.addEventListener('input', updateSessionTotals);

        bonusSelect.addEventListener('change', () => {
            const opt = bonusSelect.options[bonusSelect.selectedIndex];
            if (opt.value) {
                priceInput.value = opt.getAttribute('data-price');
                paxInput.value = opt.getAttribute('data-players') || 1;
            }
            recalcRow();
        });

        row.querySelector('.remove-row-btn').addEventListener('click', () => {
            row.remove();
            updateSessionTotals();
        });

        if (data) {
            typeSelect.value = data.type || 'individual';
            nameInput.value = data.name || '';
            paxInput.value = data.pax || (typeSelect.value === 'grupo' ? 2 : 1);
            hasRentalInput.checked = Boolean(data.hasRental);
            magsInput.value = data.magazines || 0;
            if (data.payment) paymentSelect.value = data.payment;
            typeSelect.dispatchEvent(new Event('change'));
            if (data.type === 'inyeccion' && data.price !== undefined) {
                priceInput.value = Number(data.price).toFixed(2);
                updateSessionTotals();
            }
        } else {
            typeSelect.dispatchEvent(new Event('change'));
        }
    };

    const updateSessionTotals = () => {
        let totalPax = 0;
        let totalPrice = 0;
        document.querySelectorAll('.session-row').forEach(row => {
            const t = row.querySelector('.row-type').value;
            if (t === 'inyeccion') {
                // Extra manual income doesn't inflate player count
            } else {
                totalPax += parseInt(row.dataset.computedPax || row.querySelector('.row-pax').value, 10) || 1;
            }
            totalPrice += parseFloat(row.querySelector('.row-price').value) || 0;
        });
        const paxDisplay = document.getElementById('sessionTotalPax');
        const priceDisplay = document.getElementById('sessionTotalPrice');
        if (paxDisplay) paxDisplay.textContent = totalPax;
        if (priceDisplay) priceDisplay.textContent = totalPrice.toFixed(2) + ' €';
    };

    document.getElementById('addRowBtn')?.addEventListener('click', () => addSessionRow());
    document.getElementById('addQuickBonusRowBtn')?.addEventListener('click', () => {
        if (!activeBonosData.length) {
            alert('No hay bonos activos con sesiones disponibles.');
            return;
        }
        addSessionRow({ type: 'bono', payment: 'banco' });
        updateSessionTotals();
    });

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

    // Add Attendance Button (independent modal)
    els.addBtn?.addEventListener('click', () => {
        document.getElementById('sessionItemsContainer').innerHTML = '';
        renderQuickPresets();
        addSessionRow();
        document.getElementById('attModalTitle').textContent = 'REGISTRO DE PARTIDA';
        const dateInput = document.getElementById('attDate');
        if (dateInput) dateInput.value = new Date().toISOString().split('T')[0];
        updateSessionTotals();
        openSecModal(els.modal);
    });

    els.addExtraBtn?.addEventListener('click', () => {
        document.getElementById('sessionItemsContainer').innerHTML = '';
        renderQuickPresets();
        addSessionRow({ type: 'inyeccion', name: 'Ingreso Extra', pax: 1, price: 0 });
        document.getElementById('attModalTitle').textContent = 'NUEVO INGRESO EXTRA';
        const dateInput = document.getElementById('attDate');
        if (dateInput) dateInput.value = new Date().toISOString().split('T')[0];
        updateSessionTotals();
        openSecModal(els.modal);
    });

    // Form: Match Session Submit (usa tarifa oficial desglosada y clave idempotente fija por fila)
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
                const pax = parseInt(row.dataset.computedPax || row.querySelector('.row-pax').value, 10) || 1;
                const price = parseFloat(row.querySelector('.row-price').value) || 0;
                const breakdown = row.dataset.computedBreakdown || '';
                const accountCode = toAccountCode(row.querySelector('.row-payment').value);
                const rowKey = row.dataset.rowKey || currentSessionSubmitKey || createIdempotencyKey('inc');
                row.dataset.rowKey = rowKey;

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
                    const note = type === 'inyeccion'
                        ? (name || 'Ingreso Extra')
                        : `${name || (type === 'grupo' ? 'Grupo' : 'Individual')} (${pax} pax) [${breakdown}]`;
                    const sourceType = type === 'inyeccion' ? 'manual_income' : 'match_income';
                    const { error } = await api.recordIncomeMovementV2({
                        accountCode,
                        amount: price,
                        date,
                        sourceType,
                        note,
                        idempotencyKey: rowKey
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
            currentSessionSubmitKey = null;
            closeSecModal(els.modal);
            renderSecretaryDashboard(api, els);
            if (window.ui) window.ui.showToast('Registrado', `${successCount} movimiento(s) guardados en el libro.`, 'success');
        }
    });

    // Transfer Funds Button (independent modal)
    els.transferBtn?.addEventListener('click', () => {
        els.transferForm?.reset();
        openSecModal(els.transferModal);
    });

    // Add Expense Button (independent modal + fixed idempotency key per modal session)
    els.addExpBtn?.addEventListener('click', () => {
        currentExpenseSubmitKey = createIdempotencyKey('exp');
        document.getElementById('expenseItemsContainer').innerHTML = '';
        addExpenseRow();
        const dateInput = document.getElementById('expDate');
        if (dateInput) dateInput.value = new Date().toISOString().split('T')[0];
        updateExpenseTotals();
        openSecModal(els.expModal);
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

        const baseKey = currentExpenseSubmitKey || createIdempotencyKey('exp');
        currentExpenseSubmitKey = baseKey;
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
                    idempotencyKey: `${baseKey}_${accountCode}`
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
            currentExpenseSubmitKey = null;
            closeSecModal(els.expModal);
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
            closeSecModal(els.transferModal);
            renderSecretaryDashboard(api, els);
            if (window.ui) window.ui.showToast('Transferencia Completada', 'Par atómico registrado en el libro.', 'success');
        } catch (err) {
            console.error('Fatal Transfer Error:', err);
            alert('Error Crítico: ' + err.message);
        } finally {
            if (submitBtn) submitBtn.disabled = false;
        }
    });

    // Live calculation of €/session in Bono modal
    const updateBonusPricePerSession = () => {
        const s = parseInt(document.getElementById('bonusSessions')?.value, 10) || 1;
        const p = parseFloat(document.getElementById('bonusPrice')?.value) || 0;
        const out = document.getElementById('bonusPricePerSession');
        if (out) out.textContent = (p / s).toFixed(2);
    };
    document.getElementById('bonusSessions')?.addEventListener('input', updateBonusPricePerSession);
    document.getElementById('bonusPrice')?.addEventListener('input', updateBonusPricePerSession);

    // Add Bono Button (independent modal)
    els.addBonoBtn?.addEventListener('click', () => {
        els.bonusForm?.reset();
        updateBonusPricePerSession();
        openSecModal(els.bonusModal);
    });

    els.bonusForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const totalSessions = parseInt(document.getElementById('bonusSessions').value);
        const priceTotal = parseFloat(document.getElementById('bonusPrice').value);
        const players = parseInt(document.getElementById('bonusPlayers')?.value) || 1;
        const label = document.getElementById('bonusName').value.trim();
        const accountCode = toAccountCode(document.getElementById('bonusPaymentMethod')?.value || 'banco');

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
            closeSecModal(els.bonusModal);
            renderSecretaryDashboard(api, els);
            if (window.ui) window.ui.showToast('Bono Creado', 'Registrado sin caducidad (reconocimiento al consumo).', 'success');
        } finally {
            if (submitBtn) submitBtn.disabled = false;
        }
    });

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

    // Track reversed movement IDs so voided pairs cancel on the same day with zero extra subtraction rows
    const reversedIds = new Set(
        (movements || []).filter(m => m.reverses_movement_id).map(m => m.reverses_movement_id)
    );

    // Exclude reversal rows completely from display; keep only original income rows (voided marked clearly)
    const rawIncomeMovs = (movements || []).filter(m => m.movement_type === 'income' || m.movement_type === 'refund');
    const activeIncomeMovs = rawIncomeMovs.filter(m => !reversedIds.has(m.id) && !m.reverses_movement_id);
    cachedIncomeMovements = activeIncomeMovs;

    // Flatten expense rows for CSV export & display
    const expenseMovsById = new Map();
    (movements || []).filter(m => m.movement_type === 'expense' && m.source_id).forEach(m => {
        expenseMovsById.set(m.source_id, m);
    });
    cachedExpenseRows = (expensesV2 || [])
        .filter(e => {
            const mov = expenseMovsById.get(e.id);
            return e.status !== 'voided' && !(mov && reversedIds.has(mov.id));
        })
        .map(e => {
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

    const displayMovs = rawIncomeMovs.filter(m => {
        if (m.reverses_movement_id) return false;
        const matchesSearch = !searchTerm || (m.note || '').toLowerCase().includes(searchTerm);
        const matchesDate = !filterDate || m.movement_date === filterDate;
        const matchesType = filterType === 'all'
            || (filterType === 'inyeccion' && m.source_type === 'manual_income')
            || (filterType === 'grupo' && (m.source_type === 'legacy_bono_session' || m.source_type === 'bonus_consumption'))
            || (filterType === 'individual' && (m.source_type === 'match_income' || m.source_type === 'legacy_attendance_income'));
        return matchesSearch && matchesDate && matchesType;
    });

    // Group income movements by date (voided items DO NOT count toward the day's total)
    const groupedMovs = displayMovs.reduce((acc, m) => {
        const d = m.movement_date || 'sin-fecha';
        if (!acc[d]) acc[d] = { date: d, items: [], activeCount: 0, totalPrice: 0 };
        acc[d].items.push(m);
        const isVoided = reversedIds.has(m.id);
        if (!isVoided) {
            acc[d].activeCount += 1;
            const sign = m.movement_type === 'income' ? 1 : -1;
            acc[d].totalPrice += sign * (parseFloat(m.amount) || 0);
        }
        return acc;
    }, {});
    const sortedDates = Object.keys(groupedMovs).sort((a, b) => new Date(b) - new Date(a));

    // Today's income directly from active movements (voided items excluded on the same day)
    const incomeDay = activeIncomeMovs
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
                <td data-label="Concepto" style="text-align:left; font-weight:700;">RESUMEN JORNADA ${escapeHTML(date)} (${g.activeCount})</td>
                <td data-label="Pax">-</td>
                <td data-label="Total" style="color:var(--gold); font-weight:bold;">${g.totalPrice.toFixed(2)} €</td>
                <td data-label="Info"><span style="font-size:0.6rem; opacity:0.6;">[+] VER DETALLE</span></td>
                <td data-label="Acciones">---</td>
            </tr>
            <tr id="${rowId}" class="hidden sec-detail-row" style="background: rgba(0,0,0,0.15);">
                <td colspan="7" style="padding: 10px;">
                    <div class="sec-detail-wrap" style="border-left: 2px solid var(--gold); padding-left: 12px; overflow-x: auto;">
                        <table class="sec-detail-table" style="width:100%; font-size:0.75rem;">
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
                                        <td data-label="Origen"><span class="sec-type-badge sec-type-badge--${isReversal ? 'otros' : 'grupo'}" style="font-size:0.55rem;">${escapeHTML((item.source_type || item.movement_type).toUpperCase())}</span></td>
                                        <td data-label="Concepto" style="text-align:left;">${escapeHTML(item.note || '')}</td>
                                        <td data-label="Importe" style="color:${isReversal ? 'var(--blood-light)' : 'inherit'};">${amt.toFixed(2)} €</td>
                                        <td data-label="Cuenta">${accountLabel(item.account_code)}</td>
                                        <td data-label="Acción">
                                            ${(!isVoided && !isReversal)
                                                ? `<button class="btn btn--outline btn--sm" style="font-size:0.65rem; padding: 4px 10px; border-color:var(--red); color:var(--red);" onclick="event.stopPropagation(); adminVoidMovement('${escapeHTML(item.id)}')">Anular</button>`
                                                : `<span style="font-size:0.6rem; opacity:0.6;">${isVoided ? 'ANULADO' : 'REVERSIÓN'}</span>`}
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

    // Render Expenses (from expenses + expense_items, con filtros por texto, fecha, categoría y método de pago)
    const filteredExpenses = filterExpenses(expensesV2 || [], {
        search: searchTerm,
        date: filterDate,
        category: els.filterCategory ? els.filterCategory.value : 'all',
        payment: els.filterPayment ? els.filterPayment.value : 'all'
    });
    els.expList.innerHTML = filteredExpenses.length > 0 ? filteredExpenses.map(e => {
        const items = Array.isArray(e.expense_items) ? e.expense_items : [];
        const cat = (items[0]?.category || 'otros').toLowerCase();
        const amt = parseFloat(e.total_amount) || 0;
        const summaryConcept = items.length > 1
            ? `${e.note || items[0].concept} (${items.length} líneas)`
            : (e.note || items[0]?.concept || 'Gasto');
        const mov = expenseMovsById.get(e.id);
        const isVoided = e.status === 'voided' || (mov ? reversedIds.has(mov.id) : false);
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
                <td data-label="Grupo / Titular" style="font-weight:bold; color:var(--gold);">${escapeHTML(b.label)} <span style="font-size:0.65rem; color:var(--text-muted);">(${b.players || 1} pax · ${modeTag})</span></td>
                <td data-label="Sesiones" style="font-family:monospace; font-weight:bold; color:${isActive ? 'var(--bronze-light)' : '#888'};">${b.sessions_used} / ${b.total_sessions}</td>
                <td data-label="Precio Total">${Number(b.price_total || 0).toFixed(2)} € <span style="font-size:0.7rem; color:var(--bronze-light);">(${Number(b.price_per_session || 0).toFixed(2)}€/s)</span></td>
                <td data-label="Estado"><span class="sec-type-badge ${isActive ? 'sec-type-badge--grupo' : 'sec-type-badge--individual'}">${isActive ? 'ACTIVO' : escapeHTML((b.status || 'AGOTADO').toUpperCase())}</span></td>
                <td data-label="Acciones">
                    ${isActive ? `<button class="btn btn--outline btn--sm" style="border-color:var(--gold); color:var(--gold); margin-right:5px;" onclick="adminConsumeBonus('${escapeHTML(b.id)}', '${escapeHTML(b.label).replace(/'/g, "\\'")}')">+1 Ses.</button>` : ''}
                    <button class="btn btn--outline btn--sm" onclick="adminShowBonusHistory('${escapeHTML(b.id)}', '${escapeHTML(b.label).replace(/'/g, "\\'")}')">Historial</button>
                </td>
            </tr>`;
        }).join('') : '<tr><td colspan="5">No hay bonos.</td></tr>';
    }
};
