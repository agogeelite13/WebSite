/**
 * AGOGE ELITE — XP & Rank Progression Module (V135)
 * Centralizes rank progress calculation, validation helpers,
 * player XP history rendering, and admin XP management panel.
 * Does NOT invent or activate definitive XP values while draft_v1 is inactive.
 */

import { escapeHTML, createIdempotencyKey } from './utils.js';

export const validateXpHierarchy = (config) => {
    const attendance = Number(config?.match_attendance);
    if (!Number.isFinite(attendance) || attendance <= 0) {
        return { ok: false, reason: 'match_attendance debe ser un número positivo.' };
    }
    const secondaryKeys = [
        'mission_complete',
        'match_objective',
        'match_confirm',
        'match_enroll',
        'photo_comment',
        'match_comment'
    ];
    for (const key of secondaryKeys) {
        const val = config?.[key];
        if (val === null || val === undefined || val === '') continue;
        const num = Number(val);
        if (!Number.isFinite(num) || num < 0) {
            return { ok: false, reason: `${key} debe ser un número mayor o igual a 0.` };
        }
        if (num >= attendance) {
            return { ok: false, reason: `match_attendance (${attendance}) debe ser estrictamente mayor que ${key} (${num}).` };
        }
    }
    return { ok: true };
};

export const computeRankProgress = (totalXp, rankDefinitions = []) => {
    const xp = Number.isFinite(Number(totalXp)) ? Math.max(0, Number(totalXp)) : 0;
    const activeRanks = (Array.isArray(rankDefinitions) ? rankDefinitions : [])
        .filter(r => r && r.is_active === true && Number.isFinite(Number(r.min_xp)))
        .sort((a, b) => Number(a.min_xp) - Number(b.min_xp) || (a.sort_order || 0) - (b.sort_order || 0));

    if (activeRanks.length === 0) {
        return {
            totalXp: xp,
            systemActive: false,
            currentRank: null,
            nextRank: null,
            progressPercent: 0,
            xpToNext: null
        };
    }

    let currentRank = activeRanks[0];
    let nextRank = null;
    for (let i = 0; i < activeRanks.length; i++) {
        if (xp >= Number(activeRanks[i].min_xp)) {
            currentRank = activeRanks[i];
            nextRank = activeRanks[i + 1] || null;
        }
    }

    if (!nextRank) {
        return {
            totalXp: xp,
            systemActive: true,
            currentRank,
            nextRank: null,
            progressPercent: 100,
            xpToNext: 0
        };
    }

    const startXp = Number(currentRank.min_xp);
    const endXp = Number(nextRank.min_xp);
    const span = Math.max(1, endXp - startXp);
    const pct = Math.min(100, Math.max(0, Math.round(((xp - startXp) / span) * 100)));

    return {
        totalXp: xp,
        systemActive: true,
        currentRank,
        nextRank,
        progressPercent: pct,
        xpToNext: Math.max(0, endXp - xp)
    };
};

export const loadPlayerXpPanel = async (api, userId) => {
    const container = document.getElementById('xpLedgerList');
    const statusBadge = document.getElementById('xpSystemStatus');
    const totalEl = document.getElementById('xpLedgerTotal');
    if (!container || !userId || !api?.getUserXpSummaryV2) return;

    const summary = await api.getUserXpSummaryV2(userId);
    if (!summary) {
        container.innerHTML = '<p class="empty-log">Sistema XP pendiente de migración en base de datos.</p>';
        return;
    }

    if (statusBadge) {
        statusBadge.textContent = summary.system_active ? 'ACTIVO' : 'BORRADOR (INACTIVO)';
        statusBadge.style.color = summary.system_active ? '#2ecc71' : 'var(--gold)';
    }
    if (totalEl) {
        totalEl.textContent = `${Number(summary.total_xp || 0)} XP`;
    }

    const events = Array.isArray(summary.events) ? summary.events : [];
    if (events.length === 0) {
        container.innerHTML = summary.system_active
            ? '<p class="empty-log">Aún no tienes movimientos de experiencia.</p>'
            : '<p class="empty-log">La concesión de experiencia está en modo borrador hasta aprobar la escala definitiva.</p>';
        return;
    }

    container.innerHTML = events.map(ev => {
        const delta = Number(ev.delta || 0);
        const dateStr = (ev.created_at || '').slice(0, 10);
        return `
            <div style="display:flex; justify-content:space-between; align-items:center; padding:8px 10px; border-bottom:1px solid rgba(255,255,255,0.06); font-size:0.75rem;">
                <div>
                    <div style="font-weight:bold; color:var(--white);">${escapeHTML((ev.reason_code || '').toUpperCase())}</div>
                    <div style="color:var(--text-muted); font-size:0.65rem;">${escapeHTML(dateStr)}${ev.note ? ' · ' + escapeHTML(ev.note) : ''}</div>
                </div>
                <div style="font-family:monospace; font-weight:bold; color:${delta >= 0 ? 'var(--gold)' : 'var(--blood-light)'};">${delta >= 0 ? '+' : ''}${delta} XP</div>
            </div>
        `;
    }).join('');
};

export const initAdminXpPanel = async (api) => {
    const panel = document.getElementById('adminXpPanel');
    if (!panel || !api?.getXpRulesV2) return;

    const rulesWrap = document.getElementById('adminXpRulesList');
    const ranksWrap = document.getElementById('adminRankDefsList');
    const eventsWrap = document.getElementById('adminXpEventsLog');
    const userSelect = document.getElementById('xpAdjustUser');
    const adjustForm = document.getElementById('xpAdjustForm');

    const [rules, ranks, eventsLog, users] = await Promise.all([
        api.getXpRulesV2(),
        api.getRankDefinitionsV2(),
        api.getXpEventsLogV2(),
        api.getUsers()
    ]);

    if (rulesWrap) {
        rulesWrap.innerHTML = rules.length > 0
            ? rules.map(r => `
                <div style="padding:10px; border:1px solid var(--border); border-radius:6px; margin-bottom:8px; font-size:0.75rem;">
                    <div style="display:flex; justify-content:space-between; margin-bottom:4px;">
                        <strong>${escapeHTML(r.version)}</strong>
                        <span style="color:${r.is_active ? '#2ecc71' : 'var(--gold)'};">${r.is_active ? 'ACTIVA' : 'INACTIVA (BORRADOR)'}</span>
                    </div>
                    <div style="color:var(--text-muted); font-size:0.65rem;">${escapeHTML(r.description || '')}</div>
                </div>
            `).join('')
            : '<p class="u-text-muted" style="font-size:0.75rem;">Sin reglas XP registradas (ejecuta Migración 04).</p>';
    }

    if (ranksWrap) {
        ranksWrap.innerHTML = ranks.length > 0
            ? ranks.map(rk => `
                <div style="display:flex; justify-content:space-between; padding:6px 0; border-bottom:1px solid rgba(255,255,255,0.05); font-size:0.75rem;">
                    <span>${escapeHTML(rk.label)} (${escapeHTML(rk.code)})</span>
                    <span style="color:var(--bronze);">${Number(rk.min_xp || 0)} XP · ${rk.is_active ? 'ACTIVO' : 'BORRADOR'}</span>
                </div>
            `).join('')
            : '<p class="u-text-muted" style="font-size:0.75rem;">Sin rangos activos todavía (pendientes de aprobación).</p>';
    }

    if (eventsWrap) {
        eventsWrap.innerHTML = eventsLog.length > 0
            ? eventsLog.map(ev => `
                <tr>
                    <td style="font-family:monospace; font-size:0.65rem;">${escapeHTML((ev.created_at || '').slice(0, 16).replace('T', ' '))}</td>
                    <td>${escapeHTML(ev.reason_code)}</td>
                    <td><span class="sec-type-badge">${escapeHTML((ev.outcome || '').toUpperCase())}</span></td>
                    <td style="font-size:0.7rem; color:var(--text-muted);">${escapeHTML(ev.detail || '')}</td>
                </tr>
            `).join('')
            : '<tr><td colspan="4" style="font-size:0.75rem; color:var(--text-muted);">Sin eventos registrados todavía.</td></tr>';
    }

    if (userSelect && Array.isArray(users)) {
        userSelect.innerHTML = users
            .map(u => `<option value="${escapeHTML(u.id)}">${escapeHTML(u.callsign || u.name || 'Operador')}</option>`)
            .join('');
    }

    if (adjustForm && !adjustForm.dataset.bound) {
        adjustForm.dataset.bound = 'true';
        adjustForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const userId = document.getElementById('xpAdjustUser')?.value;
            const delta = parseFloat(document.getElementById('xpAdjustDelta')?.value);
            const reason = document.getElementById('xpAdjustReason')?.value.trim() || '';
            if (!userId || !Number.isFinite(delta) || delta === 0 || reason.length < 3) {
                alert('Selecciona jugador, indica XP distinto de 0 y un motivo válido.');
                return;
            }
            const { error } = await api.adjustUserXpV2({
                userId,
                delta,
                reason,
                idempotencyKey: createIdempotencyKey('xpadj')
            });
            if (error) {
                alert('Error al ajustar XP: ' + error.message);
                return;
            }
            adjustForm.reset();
            alert('Ajuste compensatorio registrado en auditoría.');
            initAdminXpPanel(api);
        });
    }
};
