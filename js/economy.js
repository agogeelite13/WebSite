/**
 * AGOGE ELITE — Single Source of Truth for Economic Rules & Pricing
 * Official tariffs (EUR):
 *   - Public match: 15.00 € / person
 *   - Equipment rental: 25.00 € / person (+ 15.00 € match)
 *   - Extra magazines (rental): 1.50 € / magazine / person
 */

export const TARIFFS = Object.freeze({
    MATCH_PUBLIC: 15.00,
    RENTAL_EQUIPMENT: 25.00,
    MAGAZINE_PRICE: 1.50
});

export const EXPENSE_CATEGORIES = Object.freeze([
    { code: 'material', label: 'MATERIAL' },
    { code: 'reparacion', label: 'REPARAC.' },
    { code: 'marketing', label: 'MARKET.' },
    { code: 'logistica', label: 'LOGÍST.' },
    { code: 'otros', label: 'OTROS' }
]);

export const roundCents = (value) => {
    const n = Number(value);
    if (!Number.isFinite(n)) return 0;
    return Math.round((n + Number.EPSILON) * 100) / 100;
};

/**
 * Calculates exact, itemized pricing for individual or group match registrations.
 * Never applies rental automatically when hasRental is false.
 */
export const calculateRegistrationPricing = ({
    type = 'individual',
    pax = 1,
    hasRental = false,
    rentalPax = null,
    magazines = 0,
    matchPrice = TARIFFS.MATCH_PUBLIC
} = {}) => {
    const isIndividual = type === 'individual';
    const safePax = isIndividual ? 1 : Math.max(1, Math.floor(Number(pax) || 1));
    const safeMatchUnit = Math.max(0, roundCents(matchPrice));

    const rentalCount = hasRental
        ? (isIndividual
            ? 1
            : Math.min(safePax, Math.max(0, Math.floor(Number(rentalPax ?? safePax) || 0))))
        : 0;

    const safeMagsPerRental = rentalCount > 0
        ? Math.max(0, Math.floor(Number(magazines) || 0))
        : 0;

    const matchTotal = roundCents(safePax * safeMatchUnit);
    const rentalTotal = roundCents(rentalCount * TARIFFS.RENTAL_EQUIPMENT);
    const magazinesTotal = roundCents(rentalCount * safeMagsPerRental * TARIFFS.MAGAZINE_PRICE);
    const total = roundCents(matchTotal + rentalTotal + magazinesTotal);

    const parts = [`Partida ${safePax > 1 ? safePax + '×' : ''}${safeMatchUnit.toFixed(2)}€=${matchTotal.toFixed(2)}€`];
    if (rentalCount > 0) {
        parts.push(`Alquiler ${rentalCount > 1 ? rentalCount + '×' : ''}${TARIFFS.RENTAL_EQUIPMENT.toFixed(2)}€=${rentalTotal.toFixed(2)}€`);
    }
    if (safeMagsPerRental > 0 && rentalCount > 0) {
        const totalMags = rentalCount * safeMagsPerRental;
        parts.push(`${totalMags} carg.=${magazinesTotal.toFixed(2)}€`);
    }

    return {
        pax: safePax,
        rentalCount,
        magazinesPerRental: safeMagsPerRental,
        totalMagazines: rentalCount * safeMagsPerRental,
        matchUnit: safeMatchUnit,
        matchTotal,
        rentalTotal,
        magazinesTotal,
        total,
        breakdownText: parts.join(' + ')
    };
};

/**
 * Pure filter helper for expenses list (reused by UI and unit tests).
 */
export const filterExpenses = (expenses = [], { search = '', date = '', category = 'all', payment = 'all' } = {}) => {
    const q = String(search || '').toLowerCase().trim();
    const catFilter = String(category || 'all').toLowerCase();
    const payFilter = String(payment || 'all').toLowerCase();
    const payCode = payFilter === 'efectivo' ? 'cash' : (payFilter === 'banco' ? 'bank' : payFilter);

    return (expenses || []).filter((e) => {
        const items = Array.isArray(e.expense_items) ? e.expense_items : [];
        const mainCat = String(items[0]?.category || 'otros').toLowerCase();
        const text = `${e.note || ''} ${items.map((i) => i.concept || '').join(' ')}`.toLowerCase();
        const matchSearch = !q || text.includes(q);
        const matchDate = !date || e.expense_date === date;
        const matchCat = catFilter === 'all' || mainCat === catFilter || items.some((i) => String(i.category || '').toLowerCase() === catFilter);
        const matchPay = payCode === 'all' || String(e.account_code || '').toLowerCase() === payCode;
        return matchSearch && matchDate && matchCat && matchPay;
    });
};
