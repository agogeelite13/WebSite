/**
 * AGOGE ELITE — Official Commercial Catalog (Single Source of Truth)
 * Two monthly plans (group min 6, weekly non-cumulative) + two flexible 4-session bonuses.
 * Additional participants on HOPLITA / LEGIÓN: 10.00 € / person / attendance (does not consume plan sessions).
 */

export const EXTRA_PARTICIPANT_PRICE = 10.00;

export const COMMERCIAL_CATALOG = Object.freeze({
    plan_hoplita: Object.freeze({
        code: 'plan_hoplita',
        name: 'PLAN HOPLITA',
        kind: 'plan',
        price: 25.00,
        periodLabel: '/ persona / mes',
        sessionsIncluded: 4,
        minTitulares: 6,
        // JS Date.getDay() & PostgreSQL EXTRACT(DOW): 0=Sun, 1=Mon, ..., 6=Sat
        allowedDays: Object.freeze([1, 2, 3, 4, 5]),
        allowedDaysLabel: 'Lunes a Viernes',
        isWeeklyNonCumulative: true,
        requiresExpiry: false,
        icon: 'fa-shield-alt',
        theme: 'bronze',
        tagline: 'Disciplina, constancia y compromiso de lunes a viernes.',
        features: Object.freeze([
            '4 partidas mensuales (1/semana)',
            'Lunes a Viernes',
            'Grupo mínimo de 6 titulares',
            'Semanas no acumulables',
            'Adicionales: 10 € / asistencia'
        ])
    }),
    plan_legion: Object.freeze({
        code: 'plan_legion',
        name: 'PLAN LEGIÓN',
        kind: 'plan',
        price: 32.00,
        periodLabel: '/ persona / mes',
        sessionsIncluded: 4,
        minTitulares: 6,
        allowedDays: Object.freeze([6]),
        allowedDaysLabel: 'Exclusivamente Sábados',
        isWeeklyNonCumulative: true,
        requiresExpiry: false,
        icon: 'fa-flag',
        theme: 'gold',
        featured: true,
        badge: 'Más popular',
        tagline: 'Unidad, fuerza y organización cada sábado.',
        features: Object.freeze([
            '4 partidas mensuales (1/semana)',
            'Exclusivamente Sábados',
            'Grupo mínimo de 6 titulares',
            'Semanas no acumulables',
            'Adicionales: 10 € / asistencia'
        ])
    }),
    bono_agora: Object.freeze({
        code: 'bono_agora',
        name: 'BONO ÁGORA',
        kind: 'bonus',
        price: 35.00,
        periodLabel: '/ 4 partidas',
        sessionsIncluded: 4,
        minTitulares: 1,
        allowedDays: Object.freeze([1, 2, 3, 4, 5, 6]),
        allowedDaysLabel: 'Lunes a Sábado (no domingos)',
        isWeeklyNonCumulative: false,
        requiresExpiry: false,
        icon: 'fa-landmark',
        theme: 'stone',
        tagline: 'Libertad de elección y flexibilidad entre semana y sábados.',
        features: Object.freeze([
            '4 partidas flexibles',
            'Lunes a Sábado (no domingos)',
            'Sin grupo mínimo ni obligación semanal',
            'Se descuenta 1 por asistencia',
            'Sin caducidad automática'
        ])
    }),
    bono_aguila: Object.freeze({
        code: 'bono_aguila',
        name: 'BONO ÁGUILA',
        kind: 'bonus',
        price: 50.00,
        periodLabel: '/ 4 partidas',
        sessionsIncluded: 4,
        minTitulares: 1,
        allowedDays: Object.freeze([0]),
        allowedDaysLabel: 'Exclusivamente Domingos',
        isWeeklyNonCumulative: false,
        requiresExpiry: false,
        icon: 'fa-feather-alt',
        theme: 'imperial',
        tagline: 'Identidad, prestigio y pertenencia en las grandes partidas dominicales.',
        features: Object.freeze([
            '4 partidas flexibles',
            'Exclusivamente Domingos',
            'Sin grupo mínimo ni obligación semanal',
            'Se descuenta 1 por asistencia',
            'Sin caducidad automática'
        ])
    })
});

export const CATALOG_LIST = Object.freeze(Object.values(COMMERCIAL_CATALOG));

export const getProduct = (code) => COMMERCIAL_CATALOG[code] || null;

/**
 * Validates whether an ISO date string (YYYY-MM-DD) is permitted for a given product code.
 */
export const isDateAllowedForProduct = (productCode, isoDate) => {
    const product = getProduct(productCode);
    if (!product) return { ok: false, reason: 'Producto desconocido' };
    if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(String(isoDate))) {
        return { ok: false, reason: 'Fecha inválida (formato YYYY-MM-DD)' };
    }
    const [y, m, d] = String(isoDate).split('-').map(Number);
    const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=Sun..6=Sat
    if (!product.allowedDays.includes(dow)) {
        return {
            ok: false,
            dow,
            reason: `${product.name} solo es válido: ${product.allowedDaysLabel}.`
        };
    }
    return { ok: true, dow, product };
};

/**
 * Evaluates weekly non-cumulative consumption for monthly plans.
 * Weeks are 1-indexed from startDate: [0..6]=W1, [7..13]=W2, [14..20]=W3, [21..27]=W4.
 */
export const evaluatePlanWeek = (startDate, matchDate, usedWeeks = []) => {
    const parseUtc = (s) => {
        const [y, m, d] = String(s).split('-').map(Number);
        return Date.UTC(y, m - 1, d);
    };
    const diffDays = Math.floor((parseUtc(matchDate) - parseUtc(startDate)) / 86400000);
    if (diffDays < 0) return { ok: false, reason: 'La fecha de la partida es anterior al inicio del plan.' };
    const weekNumber = Math.floor(diffDays / 7) + 1;
    if (weekNumber > 4) return { ok: false, weekNumber, reason: 'El plan mensual de 4 semanas ha finalizado.' };
    const usedSet = new Set(usedWeeks.map(Number));
    if (usedSet.has(weekNumber)) {
        return { ok: false, weekNumber, reason: `La semana ${weekNumber} ya ha sido consumida (no acumulable).` };
    }
    // Any earlier week not in usedSet is forfeited (lost)
    const newlyLostWeeks = [];
    for (let w = 1; w < weekNumber; w++) {
        if (!usedSet.has(w)) newlyLostWeeks.push(w);
    }
    return { ok: true, weekNumber, newlyLostWeeks };
};

/**
 * Computes assignment total and accounting action depending on payment_status.
 */
export const calculateProductAssignment = ({ productCode, titularesCount = 1, paymentStatus = 'paid' } = {}) => {
    const product = getProduct(productCode);
    if (!product) return { ok: false, reason: 'Producto no válido' };
    const count = Math.max(1, Math.floor(Number(titularesCount) || 1));
    if (product.kind === 'plan' && count < product.minTitulares) {
        return {
            ok: false,
            reason: `${product.name} requiere un mínimo de ${product.minTitulares} participantes titulares.`
        };
    }
    const baseTotal = Math.round(product.price * count * 100) / 100;
    const chargedTotal = paymentStatus === 'free' ? 0 : baseTotal;
    const createsIncomeMovement = paymentStatus === 'paid';
    const createsPendingObligation = paymentStatus === 'pending';
    return {
        ok: true,
        product,
        titularesCount: count,
        paymentStatus,
        baseTotal,
        chargedTotal,
        createsIncomeMovement,
        createsPendingObligation
    };
};
