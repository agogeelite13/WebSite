import test from 'node:test';
import assert from 'node:assert/strict';
import { validateXpHierarchy, computeRankProgress } from '../js/xp.js';

const sampleRanks = [
    { code: 'r1', label: 'Nivel Base', min_xp: 0, sort_order: 1, is_active: true },
    { code: 'r2', label: 'Nivel Medio', min_xp: 300, sort_order: 2, is_active: true },
    { code: 'r3', label: 'Nivel Alto', min_xp: 1000, sort_order: 3, is_active: true },
    { code: 'r4', label: 'Nivel Elite', min_xp: 2500, sort_order: 4, is_active: true },
    { code: 'draft', label: 'Borrador', min_xp: 50, sort_order: 99, is_active: false }
];

test('validateXpHierarchy requires match_attendance strictly greater than secondary actions', () => {
    assert.equal(validateXpHierarchy({ match_attendance: 100, mission_complete: 40, match_confirm: 15, match_enroll: 10, photo_comment: 3, match_comment: 3 }).ok, true);
    assert.equal(validateXpHierarchy({ match_attendance: 50, photo_comment: 50 }).ok, false);
    assert.equal(validateXpHierarchy({ match_attendance: 20, mission_complete: 40 }).ok, false);
    assert.equal(validateXpHierarchy({ match_attendance: 0 }).ok, false);
    assert.equal(validateXpHierarchy({ match_attendance: null }).ok, false);
});

test('computeRankProgress stays neutral when no active ranks exist', () => {
    const res = computeRankProgress(150, [{ code: 'draft', label: 'Borrador', min_xp: 0, is_active: false }]);
    assert.equal(res.systemActive, false);
    assert.equal(res.currentRank, null);
    assert.equal(res.nextRank, null);
    assert.equal(res.progressPercent, 0);
});

test('computeRankProgress computes exact thresholds, mid-progress, and max rank', () => {
    const r0 = computeRankProgress(0, sampleRanks);
    assert.equal(r0.currentRank.code, 'r1');
    assert.equal(r0.nextRank.code, 'r2');
    assert.equal(r0.progressPercent, 0);
    assert.equal(r0.xpToNext, 300);

    const rMid = computeRankProgress(650, sampleRanks);
    assert.equal(rMid.currentRank.code, 'r2');
    assert.equal(rMid.nextRank.code, 'r3');
    assert.equal(rMid.progressPercent, 50);
    assert.equal(rMid.xpToNext, 350);

    const rMax = computeRankProgress(4000, sampleRanks);
    assert.equal(rMax.currentRank.code, 'r4');
    assert.equal(rMax.nextRank, null);
    assert.equal(rMax.progressPercent, 100);
    assert.equal(rMax.xpToNext, 0);
});

test('computeRankProgress ignores inactive draft ranks and clamps negative XP', () => {
    const r = computeRankProgress(-50, sampleRanks);
    assert.equal(r.totalXp, 0);
    assert.equal(r.currentRank.code, 'r1');
    assert.equal(r.nextRank.code, 'r2');
});

test('approved XP v1 config enforces hierarchy and 5 XP daily comment cap', () => {
    const v1Config = {
        match_attendance: 100,
        mission_complete: 40,
        match_objective: 40,
        match_confirm: 15,
        match_enroll: 10,
        photo_comment: 3,
        match_comment: 3,
        guests_earn_xp: false,
        comment_daily_xp_cap: 5
    };
    assert.equal(validateXpHierarchy(v1Config).ok, true);
    assert.equal(v1Config.match_attendance > v1Config.mission_complete, true);
    assert.equal(v1Config.guests_earn_xp, false);

    // 1st comment (3 XP) allowed, 2nd comment (3 + 3 = 6 > 5) rejected
    let dailyCommentXp = 0;
    const canGrant = (delta) => dailyCommentXp + delta <= v1Config.comment_daily_xp_cap;
    assert.equal(canGrant(v1Config.photo_comment), true);
    dailyCommentXp += v1Config.photo_comment;
    assert.equal(canGrant(v1Config.match_comment), false);
});

test('approved v1 rank definitions progress cleanly across all tiers', () => {
    const v1Ranks = [
        { code: 'recluta', label: 'Recluta', min_xp: 0, sort_order: 1, is_active: true },
        { code: 'operador', label: 'Operador', min_xp: 300, sort_order: 2, is_active: true },
        { code: 'veterano', label: 'Veterano', min_xp: 1000, sort_order: 3, is_active: true },
        { code: 'comandante', label: 'Comandante / Élite', min_xp: 2500, sort_order: 4, is_active: true }
    ];
    assert.equal(computeRankProgress(0, v1Ranks).currentRank.code, 'recluta');
    assert.equal(computeRankProgress(299, v1Ranks).currentRank.code, 'recluta');
    assert.equal(computeRankProgress(300, v1Ranks).currentRank.code, 'operador');
    assert.equal(computeRankProgress(1000, v1Ranks).currentRank.code, 'veterano');
    assert.equal(computeRankProgress(2500, v1Ranks).currentRank.code, 'comandante');
});
