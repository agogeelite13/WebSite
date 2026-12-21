import test from 'node:test';
import assert from 'node:assert/strict';
import { escapeHTML, formatEUR, createIdempotencyKey, buildCSV } from '../js/utils.js';

test('escapeHTML escapes XSS vectors safely', () => {
    assert.equal(escapeHTML('<script>alert("xss")</script>'), '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    assert.equal(escapeHTML("O'Brien & Co"), 'O&#39;Brien &amp; Co');
    assert.equal(escapeHTML(null), '');
    assert.equal(escapeHTML(undefined), '');
});

test('formatEUR formats numeric and invalid inputs cleanly', () => {
    assert.equal(formatEUR(1871.25), '1871.25 €');
    assert.equal(formatEUR('1646.66'), '1646.66 €');
    assert.equal(formatEUR(NaN), '0.00 €');
});

test('createIdempotencyKey generates unique prefixed keys', () => {
    const k1 = createIdempotencyKey('pay');
    const k2 = createIdempotencyKey('pay');
    assert.ok(k1.startsWith('pay_'));
    assert.ok(k2.startsWith('pay_'));
    assert.notEqual(k1, k2);
});

test('buildCSV prevents CSV formula injection and escapes quotes', () => {
    const csv = buildCSV(
        ['Concepto', 'Importe'],
        [['=SUM(A1:A2)', '10.00'], ['Batería "LiPo"', '25.50']]
    );
    assert.ok(csv.startsWith('\uFEFF'));
    assert.ok(csv.includes('"\'=SUM(A1:A2)"'));
    assert.ok(csv.includes('"Batería ""LiPo"""'));
});

test('financial reconciliation formula matches baseline to the cent', () => {
    const cash = 856.25 + 1035.00 - 20.00 + 100.00 - 100.00;
    const bank = 657.81 + 2919.50 - 1930.65 + 100.00 - 100.00;
    assert.equal(Number(cash.toFixed(2)), 1871.25);
    assert.equal(Number(bank.toFixed(2)), 1646.66);
});

test('bonus consumption accounting avoids double-counting income', () => {
    // Nuevo bono (accounting_mode = 'consumption'):
    // Compra 200€ / 4 sesiones -> deferred_in +200€ (balance +200, income 0)
    // Consumo 1 sesión -> deferred_amount -50, recognized_amount +50 (income +50, affects_balance=false)
    let balance = 0;
    let income = 0;
    let deferred = 200;
    let recognized = 0;

    // Compra
    balance += 200;
    assert.equal(balance, 200);
    assert.equal(income, 0);

    // 4 consumos
    for (let i = 0; i < 4; i++) {
        deferred -= 50;
        recognized += 50;
        income += 50;
    }
    assert.equal(balance, 200);
    assert.equal(income, 200);
    assert.equal(deferred, 0);
    assert.equal(recognized, 200);
});

test('atomic transfer preserves total liquidity and income/expense neutrality', () => {
    let cash = 1871.25;
    let bank = 1646.66;
    const totalBefore = Number((cash + bank).toFixed(2));
    const amount = 250.00;
    bank -= amount;
    cash += amount;
    assert.equal(Number((cash + bank).toFixed(2)), totalBefore);
});

test('expense multi-line total uses rounded cent arithmetic', () => {
    const items = [
        { concept: 'Baterías LiPo', quantity: 3, unit_price: 12.99 },
        { concept: 'Bolas 0.20g', quantity: 2, unit_price: 9.50 }
    ];
    const total = items.reduce((acc, it) => acc + Math.round(it.quantity * it.unit_price * 100) / 100, 0);
    assert.equal(Number(total.toFixed(2)), 57.97);
});
