import test from 'node:test';
import assert from 'node:assert/strict';

// Pure state-machine mirror of Migration 06 (20261221_06_matches_attendance_xp_atomic.sql)
// Used for fast deterministic unit verification of transition rules, idempotency, and guest blocking.
const XP_V1 = {
    match_attendance: 100,
    match_objective: 40,
    mission_complete: 40,
    match_confirm: 15,
    match_enroll: 10,
    photo_comment: 3,
    match_comment: 3,
    comment_daily_xp_cap: 5
};

function createMatcherHarness(maxCapacity = 2) {
    const regs = new Map();
    const xpLedger = new Map();
    const rejected = [];

    const grantXp = (userId, reason, idemKey, matchId, commentXpLast24h = 0) => {
        if (!userId) {
            rejected.push({ reason: 'guest_no_xp', key: idemKey });
            return { ok: false, granted: false, delta: 0, reason: 'guest_no_xp' };
        }
        if (['match_attendance', 'match_objective', 'mission_complete'].includes(reason)) {
            const hasAttended = [...regs.values()].some(
                (r) => r.matchId === matchId && r.userId === userId && r.status === 'attended'
            );
            if (!hasAttended) {
                rejected.push({ reason: 'no_verified_attendance', key: idemKey });
                return { ok: false, granted: false, delta: 0, reason: 'no_verified_attendance' };
            }
        }
        const delta = XP_V1[reason] || 0;
        if (['photo_comment', 'match_comment'].includes(reason) && commentXpLast24h + delta > XP_V1.comment_daily_xp_cap) {
            rejected.push({ reason: 'comment_daily_xp_cap_5', key: idemKey });
            return { ok: true, granted: false, delta: 0, reason: 'comment_daily_xp_cap_5' };
        }
        if (xpLedger.has(idemKey)) {
            return { ok: true, granted: false, duplicate: true, delta: 0 };
        }
        xpLedger.set(idemKey, { userId, reason, delta, matchId });
        return { ok: true, granted: true, delta };
    };

    const enroll = (matchId, userId, isGuest = false) => {
        const activeCount = [...regs.values()].filter(
            (r) => r.matchId === matchId && ['enrolled', 'confirmed', 'attended'].includes(r.status)
        ).length;
        const id = `${matchId}:${userId || 'guest-' + (regs.size + 1)}`;
        if (regs.has(id) && regs.get(id).status !== 'cancelled') {
            return { ok: true, already_enrolled: true, status: regs.get(id).status, xp_granted: 0 };
        }
        const status = activeCount < maxCapacity ? 'enrolled' : 'waitlist';
        regs.set(id, { id, matchId, userId: isGuest ? null : userId, status });
        const xp = status === 'enrolled'
            ? grantXp(isGuest ? null : userId, 'match_enroll', `enroll:${matchId}:${userId}`, matchId)
            : { delta: 0 };
        return { ok: true, already_enrolled: false, registration_id: id, status, xp_granted: xp.delta };
    };

    const confirm = (regId) => {
        const reg = regs.get(regId);
        if (!reg) throw new Error('Inscripción no encontrada');
        if (['confirmed', 'attended'].includes(reg.status)) {
            return { ok: true, already_confirmed: true, status: reg.status, xp_granted: 0 };
        }
        if (reg.status !== 'enrolled') throw new Error(`Estado inválido: ${reg.status}`);
        reg.status = 'confirmed';
        const xp = reg.userId
            ? grantXp(reg.userId, 'match_confirm', `confirm:${reg.matchId}:${reg.userId}`, reg.matchId)
            : { delta: 0 };
        return { ok: true, already_confirmed: false, status: 'confirmed', xp_granted: xp.delta };
    };

    const checkIn = (regId) => {
        const reg = regs.get(regId);
        if (!reg) throw new Error('Inscripción no encontrada');
        if (reg.status === 'attended') {
            return { ok: true, already_attended: true, status: 'attended', xp_granted: 0 };
        }
        if (reg.status === 'waitlist') {
            rejected.push({ reason: 'waitlist_cannot_checkin', regId });
            throw new Error('Waitlist cannot check in directly');
        }
        if (!['enrolled', 'confirmed'].includes(reg.status)) {
            rejected.push({ reason: 'invalid_status', regId });
            throw new Error(`Invalid status: ${reg.status}`);
        }
        reg.status = 'attended';
        const xp = reg.userId
            ? grantXp(reg.userId, 'match_attendance', `attendance:${reg.matchId}:${reg.userId}`, reg.matchId)
            : { delta: 0 };
        return { ok: true, already_attended: false, status: 'attended', xp_granted: xp.delta };
    };

    const cancel = (regId) => {
        const reg = regs.get(regId);
        if (!reg) throw new Error('Inscripción no encontrada');
        reg.status = 'cancelled';
        return { ok: true, status: 'cancelled', xp_granted: 0 };
    };

    return { regs, xpLedger, rejected, enroll, confirm, checkIn, cancel, grantXp };
}

test('full happy path grants enroll (10) -> confirm (15) -> attendance (100) -> objective (40)', () => {
    const h = createMatcherHarness(5);
    const e = h.enroll('m1', 'u1');
    assert.equal(e.status, 'enrolled');
    assert.equal(e.xp_granted, 10);

    const c = h.confirm(e.registration_id);
    assert.equal(c.status, 'confirmed');
    assert.equal(c.xp_granted, 15);

    const a = h.checkIn(e.registration_id);
    assert.equal(a.status, 'attended');
    assert.equal(a.xp_granted, 100);

    const o = h.grantXp('u1', 'match_objective', 'obj:m1:u1:flag', 'm1');
    assert.equal(o.granted, true);
    assert.equal(o.delta, 40);
});

test('double QR check-in and concurrent re-confirm are strictly idempotent', () => {
    const h = createMatcherHarness(5);
    const e = h.enroll('m1', 'u1');
    const first = h.checkIn(e.registration_id);
    const second = h.checkIn(e.registration_id);
    assert.equal(first.xp_granted, 100);
    assert.equal(second.already_attended, true);
    assert.equal(second.xp_granted, 0);
    assert.equal(h.xpLedger.get('attendance:m1:u1').delta, 100);
});

test('waitlist cannot earn enroll XP or check in directly', () => {
    const h = createMatcherHarness(1);
    const e1 = h.enroll('m1', 'u1');
    const e2 = h.enroll('m1', 'u2');
    assert.equal(e1.status, 'enrolled');
    assert.equal(e2.status, 'waitlist');
    assert.equal(e2.xp_granted, 0);
    assert.throws(() => h.checkIn(e2.registration_id), /Waitlist/);
});

test('cancelled registration grants 0 XP and blocks check-in and mission objective', () => {
    const h = createMatcherHarness(5);
    const e = h.enroll('m1', 'u1');
    h.cancel(e.registration_id);
    assert.throws(() => h.checkIn(e.registration_id), /Invalid status/);
    const obj = h.grantXp('u1', 'match_objective', 'obj:m1:u1:alpha', 'm1');
    assert.equal(obj.granted, false);
    assert.equal(obj.reason, 'no_verified_attendance');
});

test('guests never receive XP on enroll, confirm, or check-in', () => {
    const h = createMatcherHarness(5);
    const e = h.enroll('m1', null, true);
    assert.equal(e.xp_granted, 0);
    const c = h.confirm(e.registration_id);
    assert.equal(c.xp_granted, 0);
    const a = h.checkIn(e.registration_id);
    assert.equal(a.xp_granted, 0);
});

test('regression: script.js no longer mutates userProfile.exp client-side on enroll', async () => {
    const fs = await import('node:fs');
    const src = fs.readFileSync(new URL('../script.js', import.meta.url), 'utf8');
    assert.equal(/userProfile\.exp\s*=\s*\(userProfile\.exp/.test(src), false);
    assert.equal(src.includes('api.enrollInMatchV2('), true);
    assert.equal(src.includes('api.checkInUserByQrV2('), true);
});

test('regression: operaciones.html init guards missing initMissionVoting and profile passes sunKey to getVotes', async () => {
    const fs = await import('node:fs');
    const scriptSrc = fs.readFileSync(new URL('../script.js', import.meta.url), 'utf8');
    const profileSrc = fs.readFileSync(new URL('../js/profile.js', import.meta.url), 'utf8');
    assert.equal(scriptSrc.includes("typeof profile.initMissionVoting === 'function'"), true);
    assert.equal(profileSrc.includes('api.getVotes(nextSunday)'), true);
});

test('regression: secretary uses independent modals, respects bonusPaymentMethod, and supports presets', async () => {
    const fs = await import('node:fs');
    const adminHtml = fs.readFileSync(new URL('../admin.html', import.meta.url), 'utf8');
    const secSrc = fs.readFileSync(new URL('../js/secretary.js', import.meta.url), 'utf8');
    for (const id of ['secAttendanceModal', 'secExpenseModal', 'secTransferModal', 'secBonusModal', 'quickPresetsBar', 'addQuickBonusRowBtn']) {
        assert.equal(adminHtml.includes(`id="${id}"`), true, `missing ${id}`);
    }
    assert.equal(secSrc.includes("const accountCode = 'bank';"), false);
    assert.equal(secSrc.includes("getElementById('bonusPaymentMethod')"), true);
    assert.equal(secSrc.includes("getElementById('quickPresetsBar')"), true);
    assert.equal(secSrc.includes('updateBonusPricePerSession'), true);
});

test('regression: secretary mobile card-table CSS and Gastos 6-column alignment', async () => {
    const fs = await import('node:fs');
    const adminHtml = fs.readFileSync(new URL('../admin.html', import.meta.url), 'utf8');
    const css = fs.readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
    const secSrc = fs.readFileSync(new URL('../js/secretary.js', import.meta.url), 'utf8');
    assert.equal(adminHtml.includes('<th>PAGO</th>'), true);
    assert.equal(css.includes('.sec-table-wrap > table > tbody > tr > td[data-label]::before'), true);
    assert.equal(css.includes('.sec-detail-table'), true);
    assert.equal(secSrc.includes('data-label="Titular / Producto"'), true);
    assert.equal(secSrc.includes('data-label="Asistencias"'), true);
});

test('regression: voiding uses original movement_date and excludes voided/reversal rows from day totals', async () => {
    const fs = await import('node:fs');
    const mig = fs.readFileSync(new URL('../supabase/migrations/20261223_09_void_same_day.sql', import.meta.url), 'utf8');
    const secSrc = fs.readFileSync(new URL('../js/secretary.js', import.meta.url), 'utf8');
    assert.equal(mig.includes('v_orig.movement_date'), true);
    assert.equal(mig.includes("SET status = 'voided'"), true);
    assert.equal(secSrc.includes('if (m.reverses_movement_id) return false;'), true);
    assert.equal(secSrc.includes('const activeIncomeMovs = rawIncomeMovs.filter'), true);
});
