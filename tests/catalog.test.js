import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
    COMMERCIAL_CATALOG,
    EXTRA_PARTICIPANT_PRICE,
    isDateAllowedForProduct,
    evaluatePlanWeek,
    calculateProductAssignment
} from '../js/catalog.js';

test('commercial catalog defines exact 4 official products and prices', () => {
    assert.equal(COMMERCIAL_CATALOG.plan_hoplita.name, 'PLAN HOPLITA');
    assert.equal(COMMERCIAL_CATALOG.plan_hoplita.price, 25);
    assert.equal(COMMERCIAL_CATALOG.plan_hoplita.minTitulares, 6);
    assert.equal(COMMERCIAL_CATALOG.plan_legion.name, 'PLAN LEGIÓN');
    assert.equal(COMMERCIAL_CATALOG.plan_legion.price, 32);
    assert.equal(COMMERCIAL_CATALOG.plan_legion.minTitulares, 6);
    assert.equal(COMMERCIAL_CATALOG.bono_agora.name, 'BONO ÁGORA');
    assert.equal(COMMERCIAL_CATALOG.bono_agora.price, 35);
    assert.equal(COMMERCIAL_CATALOG.bono_agora.minTitulares, 1);
    assert.equal(COMMERCIAL_CATALOG.bono_aguila.name, 'BONO ÁGUILA');
    assert.equal(COMMERCIAL_CATALOG.bono_aguila.price, 50);
    assert.equal(COMMERCIAL_CATALOG.bono_aguila.minTitulares, 1);
    assert.equal(EXTRA_PARTICIPANT_PRICE, 10);
});

test('day-of-week validation strictly enforces rules for all 4 products', () => {
    // 2026-12-23 = Wed, 2026-12-26 = Sat, 2026-12-27 = Sun
    assert.equal(isDateAllowedForProduct('plan_hoplita', '2026-12-23').ok, true);
    assert.equal(isDateAllowedForProduct('plan_hoplita', '2026-12-26').ok, false);
    assert.equal(isDateAllowedForProduct('plan_hoplita', '2026-12-27').ok, false);

    assert.equal(isDateAllowedForProduct('plan_legion', '2026-12-26').ok, true);
    assert.equal(isDateAllowedForProduct('plan_legion', '2026-12-23').ok, false);
    assert.equal(isDateAllowedForProduct('plan_legion', '2026-12-27').ok, false);

    assert.equal(isDateAllowedForProduct('bono_agora', '2026-12-23').ok, true);
    assert.equal(isDateAllowedForProduct('bono_agora', '2026-12-26').ok, true);
    assert.equal(isDateAllowedForProduct('bono_agora', '2026-12-27').ok, false);

    assert.equal(isDateAllowedForProduct('bono_aguila', '2026-12-27').ok, true);
    assert.equal(isDateAllowedForProduct('bono_aguila', '2026-12-26').ok, false);
    assert.equal(isDateAllowedForProduct('bono_aguila', '2026-12-23').ok, false);
});

test('plans require min 6 titulares and forfeit skipped weekly sessions', () => {
    assert.equal(calculateProductAssignment({ productCode: 'plan_hoplita', titularesCount: 5 }).ok, false);
    assert.equal(calculateProductAssignment({ productCode: 'plan_legion', titularesCount: 5 }).ok, false);
    const okHoplita = calculateProductAssignment({ productCode: 'plan_hoplita', titularesCount: 6, paymentStatus: 'paid' });
    assert.equal(okHoplita.ok, true);
    assert.equal(okHoplita.chargedTotal, 150);
    assert.equal(okHoplita.createsIncomeMovement, true);

    // Skipping week 1 and attending in week 2 forfeits week 1
    const w2 = evaluatePlanWeek('2026-12-01', '2026-12-09', []);
    assert.equal(w2.ok, true);
    assert.equal(w2.weekNumber, 2);
    assert.deepEqual(w2.newlyLostWeeks, [1]);

    // Same week twice is rejected
    assert.equal(evaluatePlanWeek('2026-12-01', '2026-12-10', [2]).ok, false);
});

test('payment statuses separate paid, pending, free, and manual accounting', () => {
    const free = calculateProductAssignment({ productCode: 'bono_agora', paymentStatus: 'free' });
    assert.equal(free.chargedTotal, 0);
    assert.equal(free.createsIncomeMovement, false);
    assert.equal(free.createsPendingObligation, false);

    const pending = calculateProductAssignment({ productCode: 'bono_aguila', paymentStatus: 'pending' });
    assert.equal(pending.baseTotal, 50);
    assert.equal(pending.createsIncomeMovement, false);
    assert.equal(pending.createsPendingObligation, true);

    const manual = calculateProductAssignment({ productCode: 'bono_agora', paymentStatus: 'manual' });
    assert.equal(manual.createsIncomeMovement, false);
    assert.equal(manual.createsPendingObligation, false);
});

test('logistica.html public prices match COMMERCIAL_CATALOG and Migration 11 revokes anon', () => {
    const loHtml = fs.readFileSync(new URL('../logistica.html', import.meta.url), 'utf8');
    for (const p of Object.values(COMMERCIAL_CATALOG)) {
        assert.equal(loHtml.includes(p.name), true, `missing ${p.name}`);
        assert.equal(loHtml.includes(`${p.price}€`), true, `missing ${p.price}€`);
    }
    const opHtml = fs.readFileSync(new URL('../operaciones.html', import.meta.url), 'utf8');
    assert.equal(opHtml.includes('id="rules"'), true);
    assert.equal(opHtml.includes('id="leaderboard"'), true);
    assert.equal(loHtml.includes('id="games"'), true);
    assert.equal(loHtml.includes('id="tarifas"'), true);
    const sql = fs.readFileSync(new URL('../supabase/migrations/20261223_11_commercial_catalog_and_manual_people.sql', import.meta.url), 'utf8');
    assert.equal(sql.includes('create_manual_person_v2'), true);
    assert.equal(sql.includes('link_person_to_user_v2'), true);
    assert.equal(sql.includes('assign_catalog_product_v2'), true);
    assert.equal(sql.includes('consume_catalog_product_v2'), true);
    assert.equal(sql.includes('FROM PUBLIC, anon'), true);
});
