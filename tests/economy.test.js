import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { TARIFFS, calculateRegistrationPricing, filterExpenses } from '../js/economy.js';

test('official tariffs match exact approved values', () => {
    assert.equal(TARIFFS.MATCH_PUBLIC, 15.00);
    assert.equal(TARIFFS.RENTAL_EQUIPMENT, 25.00);
    assert.equal(TARIFFS.MAGAZINE_PRICE, 1.50);
});

test('individual without rental costs 15.00 € and ignores pax/magazines', () => {
    const r = calculateRegistrationPricing({ type: 'individual', pax: 5, hasRental: false, magazines: 4 });
    assert.equal(r.pax, 1);
    assert.equal(r.rentalCount, 0);
    assert.equal(r.totalMagazines, 0);
    assert.equal(r.matchTotal, 15.00);
    assert.equal(r.rentalTotal, 0);
    assert.equal(r.magazinesTotal, 0);
    assert.equal(r.total, 15.00);
    assert.equal(r.breakdownText.includes('Alquiler'), false);
});

test('individual with rental and 2 magazines equals 43.00 € with itemized breakdown', () => {
    const r = calculateRegistrationPricing({ type: 'individual', hasRental: true, magazines: 2 });
    assert.equal(r.matchTotal, 15.00);
    assert.equal(r.rentalTotal, 25.00);
    assert.equal(r.magazinesTotal, 3.00);
    assert.equal(r.total, 43.00);
    assert.equal(r.breakdownText.includes('Partida'), true);
    assert.equal(r.breakdownText.includes('Alquiler'), true);
    assert.equal(r.breakdownText.includes('2 carg.'), true);
});

test('group with partial rental charges rental and magazines only to requesting players', () => {
    // 4 players total (4 × 15 = 60), 2 with rental (2 × 25 = 50), 3 magazines per rental (6 × 1.50 = 9) => 119.00 €
    const r = calculateRegistrationPricing({ type: 'grupo', pax: 4, hasRental: true, rentalPax: 2, magazines: 3 });
    assert.equal(r.pax, 4);
    assert.equal(r.rentalCount, 2);
    assert.equal(r.totalMagazines, 6);
    assert.equal(r.matchTotal, 60.00);
    assert.equal(r.rentalTotal, 50.00);
    assert.equal(r.magazinesTotal, 9.00);
    assert.equal(r.total, 119.00);
});

test('filterExpenses filters by search, date, category, and payment method', () => {
    const sample = [
        { expense_date: '2026-12-20', account_code: 'cash', note: 'Baterías', expense_items: [{ concept: 'Baterías', category: 'material' }] },
        { expense_date: '2026-12-21', account_code: 'bank', note: 'Reparación', expense_items: [{ concept: 'Muelle', category: 'reparacion' }] }
    ];
    assert.equal(filterExpenses(sample, { payment: 'cash' }).length, 1);
    assert.equal(filterExpenses(sample, { payment: 'banco' }).length, 1);
    assert.equal(filterExpenses(sample, { category: 'reparacion' }).length, 1);
    assert.equal(filterExpenses(sample, { date: '2026-12-20' }).length, 1);
    assert.equal(filterExpenses(sample, { search: 'muelle' }).length, 1);
});

test('Migration 10 enforces real expense idempotency and server-side calculate_match_price', () => {
    const sql = fs.readFileSync(new URL('../supabase/migrations/20261223_10_economy_idempotency_and_tariffs.sql', import.meta.url), 'utf8');
    assert.equal(sql.includes('uq_expenses_idempotency'), true);
    assert.equal(sql.includes('WHERE idempotency_key = v_key'), true);
    assert.equal(sql.includes('EXCEPTION WHEN unique_violation'), true);
    assert.equal(sql.includes('calculate_match_price'), true);
    assert.equal(sql.includes('FROM PUBLIC, anon'), true);
});
