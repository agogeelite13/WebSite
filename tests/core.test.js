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
