/**
 * AGOGE ELITE - API Service Module
 * Handles all communications with Supabase.
 */

const supabaseUrl = 'https://vekyfzeiijhgjazwkdlk.supabase.co';
const supabaseKey = 'sb_publishable_bYKU5Yd3oKbnYC5uT2CNJg_oTOTQp_x';

let supabase = null;

export const initSupabase = () => {
    try {
        if (window.supabase) {
            supabase = window.supabase.createClient(supabaseUrl, supabaseKey);
            console.log('Supabase client initialized successfully.');
            return supabase;
        } else {
            console.error('Supabase library not found!');
            return null;
        }
    } catch (e) {
        console.error('Error creating Supabase client:', e);
        return null;
    }
};

export const api = {
    async getProfile(userId) {
        const { data } = await supabase.from('users').select('*').eq('id', userId).single();
        return data || null;
    },
    async deletePhoto(id) {
        const { error } = await supabase.from('community_photos').delete().eq('id', id);
        return !error;
    },

    // --- SECRETARY ATTENDANCE LOGS ---
    async getAttendanceLogs() {
        const { data, error } = await supabase.from('attendance_logs').select('*').order('date', { ascending: false });
        if (error) {
            console.warn('Supabase getAttendanceLogs:', error.message);
            return [];
        }
        return data || [];
    },
    async getPublicPlayerAttendance() {
        const { data, error } = await supabase.rpc('get_player_attendance_public');
        if (error) {
            console.warn('Supabase getPublicPlayerAttendance:', error.message);
            return [];
        }
        return data || [];
    },
    async saveAttendanceLog(log) {
        const { error } = await supabase.from('attendance_logs').upsert(log);
        if (error) console.error('Supabase saveAttendanceLog Error:', error);
        return !error;
    },
    async deleteAttendanceLog(logId) {
        const { error } = await supabase.from('attendance_logs').delete().eq('id', logId);
        return !error;
    },
    async updateAttendanceLog(logId, updates) {
        const { error } = await supabase.from('attendance_logs').update(updates).eq('id', logId);
        if (error) console.error('Supabase updateAttendanceLog Error:', error);
        return !error;
    },
    // --- EXPENSES ---
    async getExpenseLogs() {
        const { data } = await supabase.from('expense_logs').select('*').order('date', { ascending: false });
        return data || [];
    },
    async saveExpenseLog(log) {
        const { error } = await supabase.from('expense_logs').upsert(log);
        if (error) {
            console.error('Supabase saveExpenseLog Error:', error);
            alert('Error al guardar Gasto: ' + error.message);
        }
        return !error;
    },
    async deleteExpenseLog(logId) {
        const { error } = await supabase.from('expense_logs').delete().eq('id', logId);
        return !error;
    },
    async updateExpenseLog(logId, updates) {
        const { error } = await supabase.from('expense_logs').update(updates).eq('id', logId);
        if (error) console.error('Supabase updateExpenseLog Error:', error);
        return !error;
    },
    // --- FUND TRANSFERS ---
    async getFundTransfers() {
        const { data, error } = await supabase.from('fund_transfers').select('*').order('created_at', { ascending: false });
        if (error) {
            console.warn('Supabase getFundTransfers Warning:', error.message);
            return [];
        }
        return data || [];
    },
    async saveFundTransfer(transfer) {
        const { error } = await supabase.from('fund_transfers').insert(transfer);
        if (error) {
            console.error('Supabase saveFundTransfer Error:', error);
            if (error.code === 'PGRST205' || (error.message && error.message.includes('fund_transfers'))) {
                alert('Falta crear la tabla "fund_transfers" en Supabase. Ejecuta el script scratch/create_fund_transfers.sql en el SQL Editor de Supabase.');
            } else {
                alert('Error al guardar transferencia: ' + error.message);
            }
        }
        return !error;
    },
    async deleteFundTransfer(id) {
        const { error } = await supabase.from('fund_transfers').delete().eq('id', id);
        return !error;
    },
    // --- GROUP BONUSES ---
    async getGroupBonuses() {
        const { data } = await supabase.from('group_bonuses').select('*').order('created_at', { ascending: false });
        return data || [];
    },
    async saveGroupBonus(bonus) {
        const { error } = await supabase.from('group_bonuses').upsert(bonus);
        if (error) console.error('Supabase saveGroupBonus Error:', error);
        return !error;
    },
    async updateGroupBonus(bonusId, updates) {
        const { error } = await supabase.from('group_bonuses').update(updates).eq('id', bonusId);
        if (error) console.error('Supabase updateGroupBonus Error:', error);
        return !error;
    },
    async deleteGroupBonus(bonusId) {
        const { error } = await supabase.from('group_bonuses').delete().eq('id', bonusId);
        return !error;
    },
    // --- NEW ARCHITECTURE READ & RPC WRAPPERS (V2) ---
    async getAccountMovementsV2() {
        const { data, error } = await supabase
            .from('account_movements')
            .select('*')
            .order('movement_date', { ascending: false })
            .order('created_at', { ascending: false });
        if (error) {
            console.warn('Supabase getAccountMovementsV2:', error.message);
            return [];
        }
        return data || [];
    },
    async getExpensesV2() {
        const { data, error } = await supabase
            .from('expenses')
            .select('*, expense_items(*)')
            .order('expense_date', { ascending: false })
            .order('created_at', { ascending: false });
        if (error) {
            console.warn('Supabase getExpensesV2:', error.message);
            return [];
        }
        return data || [];
    },
    async getBonusesV2() {
        const { data, error } = await supabase
            .from('bonuses')
            .select('*')
            .order('created_at', { ascending: false });
        if (error) {
            console.warn('Supabase getBonusesV2:', error.message);
            return [];
        }
        return data || [];
    },
    async getBonusMovementsV2(bonusId) {
        const { data, error } = await supabase
            .from('bonus_movements')
            .select('*')
            .eq('bonus_id', bonusId)
            .order('created_at', { ascending: false });
        if (error) {
            console.warn('Supabase getBonusMovementsV2:', error.message);
            return [];
        }
        return data || [];
    },
    async getProductCatalogV2() {
        const { data, error } = await supabase
            .from('product_catalog')
            .select('*')
            .eq('is_active', true)
            .order('price', { ascending: true });
        if (error) {
            console.warn('Supabase getProductCatalogV2:', error.message);
            return [];
        }
        return data || [];
    },
    async getPeopleV2() {
        const { data, error } = await supabase
            .from('guests')
            .select('*')
            .order('display_name', { ascending: true });
        if (error) {
            console.warn('Supabase getPeopleV2:', error.message);
            return [];
        }
        return data || [];
    },
    async createManualPersonV2(payload) {
        const { data, error } = await supabase.rpc('create_manual_person_v2', {
            p_first_name: payload.firstName,
            p_last_name: payload.lastName || '',
            p_phone: payload.phone || null,
            p_email: payload.email || null,
            p_notes: payload.notes || null
        });
        if (error) console.error('RPC create_manual_person_v2 Error:', error.message);
        return { data, error };
    },
    async updateManualPersonV2(payload) {
        const { data, error } = await supabase.rpc('update_manual_person_v2', {
            p_person_id: payload.personId,
            p_first_name: payload.firstName,
            p_last_name: payload.lastName || '',
            p_phone: payload.phone || null,
            p_email: payload.email || null,
            p_notes: payload.notes || null
        });
        if (error) console.error('RPC update_manual_person_v2 Error:', error.message);
        return { data, error };
    },
    async linkPersonToUserV2(guestId, userId) {
        const { data, error } = await supabase.rpc('link_person_to_user_v2', {
            p_guest_id: guestId,
            p_user_id: userId
        });
        if (error) console.error('RPC link_person_to_user_v2 Error:', error.message);
        return { data, error };
    },
    async assignCatalogProductV2(payload) {
        const { data, error } = await supabase.rpc('assign_catalog_product_v2', {
            p_product_code: payload.productCode,
            p_owner_user_id: payload.ownerUserId || null,
            p_holder_guest_id: payload.holderGuestId || null,
            p_titulares_count: payload.titularesCount || 1,
            p_payment_status: payload.paymentStatus || 'paid',
            p_account_code: payload.accountCode || 'bank',
            p_start_date: payload.startDate || new Date().toISOString().split('T')[0],
            p_note: payload.note || null,
            p_idempotency_key: payload.idempotencyKey || null
        });
        if (error) console.error('RPC assign_catalog_product_v2 Error:', error.message);
        return { data, error };
    },
    async consumeCatalogProductV2(payload) {
        const { data, error } = await supabase.rpc('consume_catalog_product_v2', {
            p_bonus_id: payload.bonusId,
            p_match_date: payload.matchDate || new Date().toISOString().split('T')[0],
            p_registration_id: payload.registrationId || null,
            p_is_additional: Boolean(payload.isAdditional),
            p_account_code: payload.accountCode || 'cash',
            p_note: payload.note || null
        });
        if (error) console.error('RPC consume_catalog_product_v2 Error:', error.message);
        return { data, error };
    },
    async createAccountTransferV2(fromAccount, toAccount, amount, note = null, date = undefined) {
        const { data, error } = await supabase.rpc('create_account_transfer', {
            p_from_account: fromAccount,
            p_to_account: toAccount,
            p_amount: amount,
            p_note: note,
            p_date: date || new Date().toISOString().split('T')[0]
        });
        if (error) console.error('RPC create_account_transfer Error:', error.message);
        return { data, error };
    },
    async getFinancialSummaryV2(year, month) {
        const { data, error } = await supabase.rpc('get_financial_summary', {
            p_year: year,
            p_month: month
        });
        if (error) {
            console.warn('RPC get_financial_summary:', error.message);
            return null;
        }
        return data;
    },
    async confirmMatchAttendanceV2(registrationId, method = 'manual') {
        const { data, error } = await supabase.rpc('confirm_match_attendance', {
            p_registration_id: registrationId,
            p_method: method
        });
        if (error) console.error('RPC confirm_match_attendance Error:', error.message);
        return { data, error };
    },
    async getActiveMatchesV2() {
        const { data, error } = await supabase
            .from('matches')
            .select('*')
            .eq('status', 'active')
            .order('match_date', { ascending: false });
        if (error) {
            console.warn('Supabase getActiveMatchesV2:', error.message);
            return [];
        }
        return data || [];
    },
    async enrollInMatchV2(matchId, gear = 'own') {
        const { data, error } = await supabase.rpc('enroll_in_match_v2', {
            p_match_id: matchId,
            p_gear: gear
        });
        if (error) console.error('RPC enroll_in_match_v2 Error:', error.message);
        return { data, error };
    },
    async confirmMatchRegistrationV2(registrationId) {
        const { data, error } = await supabase.rpc('confirm_match_registration_v2', {
            p_registration_id: registrationId
        });
        if (error) console.error('RPC confirm_match_registration_v2 Error:', error.message);
        return { data, error };
    },
    async checkInUserByQrV2(matchId, userId) {
        const { data, error } = await supabase.rpc('check_in_user_by_qr_v2', {
            p_match_id: matchId,
            p_user_id: userId
        });
        if (error) console.error('RPC check_in_user_by_qr_v2 Error:', error.message);
        return { data, error };
    },
    async grantMissionObjectiveXpV2(matchId, userId, objectiveKey, note = null) {
        const { data, error } = await supabase.rpc('grant_mission_objective_xp_v2', {
            p_match_id: matchId,
            p_user_id: userId,
            p_objective_key: objectiveKey,
            p_note: note
        });
        if (error) console.error('RPC grant_mission_objective_xp_v2 Error:', error.message);
        return { data, error };
    },
    async addCommentWithXpV2({ matchId = null, photoId = null, body }) {
        const { data, error } = await supabase.rpc('add_comment_with_xp_v2', {
            p_match_id: matchId,
            p_photo_id: photoId,
            p_body: body
        });
        if (error) console.error('RPC add_comment_with_xp_v2 Error:', error.message);
        return { data, error };
    },
    async recordIncomeMovementV2(payload) {
        const { data, error } = await supabase.rpc('record_income_movement', {
            p_account_code: payload.accountCode,
            p_amount: payload.amount,
            p_movement_date: payload.date,
            p_source_type: payload.sourceType || 'manual_income',
            p_note: payload.note || '',
            p_idempotency_key: payload.idempotencyKey,
            p_payer_name: payload.payerName || null,
            p_payer_user_id: payload.payerUserId || null,
            p_registration_id: payload.registrationId || null
        });
        if (error) console.error('RPC record_income_movement Error:', error.message);
        return { data, error };
    },
    async recordExpenseWithItemsV2(payload) {
        const { data, error } = await supabase.rpc('record_expense_with_items', {
            p_account_code: payload.accountCode,
            p_expense_date: payload.date,
            p_items: payload.items,
            p_note: payload.note || null,
            p_idempotency_key: payload.idempotencyKey || null
        });
        if (error) console.error('RPC record_expense_with_items Error:', error.message);
        return { data, error };
    },
    async voidAccountMovementV2(movementId, reason) {
        const { data, error } = await supabase.rpc('void_account_movement', {
            p_movement_id: movementId,
            p_reason: reason
        });
        if (error) console.error('RPC void_account_movement Error:', error.message);
        return { data, error };
    },
    async createBonusPurchaseV2(payload) {
        const { data, error } = await supabase.rpc('create_bonus_purchase', {
            p_label: payload.label,
            p_total_sessions: payload.totalSessions,
            p_players: payload.players || 1,
            p_price_total: payload.priceTotal,
            p_account_code: payload.accountCode,
            p_owner_user_id: payload.ownerUserId || null
        });
        if (error) console.error('RPC create_bonus_purchase Error:', error.message);
        return { data, error };
    },
    async consumeBonusSessionV2(bonusId, registrationId = null, accountCode = 'bank', note = null) {
        const { data, error } = await supabase.rpc('consume_bonus_session', {
            p_bonus_id: bonusId,
            p_registration_id: registrationId,
            p_account_code: accountCode,
            p_note: note
        });
        if (error) console.error('RPC consume_bonus_session Error:', error.message);
        return { data, error };
    },
    async grantXpEventV2(payload) {
        const { data, error } = await supabase.rpc('grant_xp_event', {
            p_user_id: payload.userId,
            p_reason_code: payload.reasonCode,
            p_idempotency_key: payload.idempotencyKey,
            p_match_id: payload.matchId || null,
            p_note: payload.note || null,
            p_source_ref: payload.sourceRef || null
        });
        if (error) console.warn('RPC grant_xp_event:', error.message);
        return { data, error };
    },
    async getUserXpSummaryV2(userId) {
        const { data, error } = await supabase.rpc('get_user_xp_summary', {
            p_user_id: userId
        });
        if (error) {
            console.warn('RPC get_user_xp_summary:', error.message);
            return null;
        }
        return data;
    },
    async getXpRulesV2() {
        const { data, error } = await supabase.from('xp_rules').select('*').order('created_at', { ascending: false });
        if (error) {
            console.warn('Supabase getXpRulesV2:', error.message);
            return [];
        }
        return data || [];
    },
    async getRankDefinitionsV2() {
        const { data, error } = await supabase.from('rank_definitions').select('*').order('min_xp', { ascending: true });
        if (error) {
            console.warn('Supabase getRankDefinitionsV2:', error.message);
            return [];
        }
        return data || [];
    },
    async getXpEventsLogV2() {
        const { data, error } = await supabase.from('xp_events_log').select('*').order('created_at', { ascending: false }).limit(50);
        if (error) {
            console.warn('Supabase getXpEventsLogV2:', error.message);
            return [];
        }
        return data || [];
    },
    async adjustUserXpV2(payload) {
        const { data, error } = await supabase.rpc('adjust_user_xp', {
            p_user_id: payload.userId,
            p_delta: payload.delta,
            p_reason: payload.reason,
            p_idempotency_key: payload.idempotencyKey,
            p_reverses_entry_id: payload.reversesEntryId || null
        });
        if (error) console.error('RPC adjust_user_xp Error:', error.message);
        return { data, error };
    },
    async submitContactMessageV2(payload) {
        const { data, error } = await supabase.rpc('submit_contact_message', {
            p_mission_type: payload.missionType || 'consulta',
            p_name: payload.name,
            p_email: payload.email,
            p_message: payload.message
        });
        if (error) console.error('RPC submit_contact_message Error:', error.message);
        return { data, error };
    },
    async generateOpordViaEdge() {
        const { data, error } = await supabase.functions.invoke('generate-opord', {
            body: {}
        });
        if (error) {
            console.error('Edge Function generate-opord Error:', error.message);
            return null;
        }
        return data;
    },
    async syncToSheets() {
        // Sincronización automática Google Sheets (no-cors) retirada por decisión aprobada.
        // Usar exportación CSV bajo demanda desde Secretaría.
        return { ok: false, deprecated: true };
    },
    async getUsers() {
        const { data: sessionData } = await supabase.auth.getSession();
        const cols = sessionData?.session
            ? '*'
            : 'id, name, callsign, specialty, gear, exp, social_level, clan, faction, role, avatar, created_at';
        const { data } = await supabase.from('users').select(cols);
        return data || [];
    },
    async saveProfile(profile) {
        const { error } = await supabase.from('users').upsert(profile);
        if (error) console.error('Supabase saveProfile Error:', error.message, error.details, error.hint);
        return !error;
    },
    async getEnrollments() {
        const { data: sessionData } = await supabase.auth.getSession();
        let rows = [];
        if (sessionData?.session) {
            const { data } = await supabase.from('enrollments').select('*');
            rows = data || [];
        } else {
            const { data, error } = await supabase.rpc('get_public_enrollments');
            if (!error && data) {
                rows = data;
            } else {
                const { data: fallback } = await supabase
                    .from('enrollments')
                    .select('id, sun_key, user_id, gear, is_guest, guest_name, created_at');
                rows = fallback || [];
            }
        }
        const transformed = {};
        rows.forEach(e => {
            if (!transformed[e.sun_key]) transformed[e.sun_key] = [];
            transformed[e.sun_key].push(e);
        });
        return transformed;
    },
    async enroll(sunKey, userId, email, gear) {
        // Check if already enrolled for this date (Safe check)
        const { data: existingRecords } = await supabase
            .from('enrollments')
            .select('id')
            .eq('sun_key', sunKey)
            .eq('user_id', userId);

        const existing = existingRecords && existingRecords.length > 0 ? existingRecords[0] : null;

        if (existing) {
            // Update existing record
            const { error } = await supabase
                .from('enrollments')
                .update({ 
                    gear: gear, 
                    user_email: email
                })
                .eq('id', existing.id);
            return !error;
        } else {
            // New enrollment
            const { error } = await supabase.from('enrollments').insert({
                sun_key: sunKey,
                user_id: userId,
                user_email: email,
                gear: gear
            });
            if (error) console.error('Supabase enroll Error:', error.message);
            return !error;
        }
    },
    async enrollGuest(sunKey, name, email, gear) {
        const { error } = await supabase.from('enrollments').insert({
            sun_key: sunKey,
            is_guest: true,
            guest_name: name,
            user_email: email,
            gear: gear
        });
        if (error) console.error('Supabase enrollGuest Error:', error.message, error.details, error.hint);
        return !error;
    },
    async unenroll(enrollmentId) {
        const { error } = await supabase.from('enrollments').delete().eq('id', enrollmentId);
        if (error) console.error('Supabase unenroll Error:', error.message, error.details, error.hint);
        return !error;
    },
    async getClans() {
        const { data: sessionData } = await supabase.auth.getSession();
        const cols = sessionData?.session ? '*' : 'id, name, leader_id, level, created_at';
        const { data } = await supabase.from('clans').select(cols);
        return data || [];
    },
    async createClan(name, leaderId, leaderEmail) {
        const { error } = await supabase.from('clans').insert({ name, leader_id: leaderId, leader_email: leaderEmail });
        return !error;
    },
    async getVotes(sunKey) {
        const { data: sessionData } = await supabase.auth.getSession();
        const cols = sessionData?.session ? '*' : 'id, sun_key, user_id, mode';
        const { data } = await supabase.from('votes').select(cols).eq('sun_key', sunKey);
        const votesObj = {};
        data?.forEach(v => {
            const key = v.user_email || v.user_id;
            if (key) votesObj[key] = v.mode;
        });
        return votesObj;
    },
    async castVote(sunKey, userId, email, mode) {
        const { error } = await supabase.from('votes').upsert({ sun_key: sunKey, user_id: userId, user_email: email, mode });
        return !error;
    },
    async getMissionSettings(sunKey) {
        const { data } = await supabase.from('missions').select('*').eq('sun_key', sunKey).single();
        return data || null;
    },
    async saveMissionSettings(mission) {
        const { error } = await supabase
            .from('missions')
            .upsert(mission, { onConflict: 'sun_key' });

        if (error) console.error('Supabase saveMission Error:', error.message, error.details, error.hint);
        return !error;
    },
    async setMissionStatus(sunKey, status) {
        if (!['active', 'cancelled', 'archived'].includes(status)) return false;
        const { error } = await supabase
            .from('missions')
            .update({ status })
            .eq('sun_key', sunKey);
        if (error) console.error('Supabase setMissionStatus Error:', error.message);
        return !error;
    },
    async uploadMissionMap(file, sunKey) {
        const fileExt = file.name.split('.').pop();
        const fileName = `map_${sunKey}_${Date.now()}.${fileExt}`;
        
        const { error: uploadError } = await supabase.storage
            .from('mission_maps')
            .upload(fileName, file);

        if (uploadError) {
            console.error('Storage Upload Map Error:', uploadError);
            return null;
        }

        const { data: urlData } = supabase.storage
            .from('mission_maps')
            .getPublicUrl(fileName);

        return urlData.publicUrl;
    },
    async generateMissionWithGemini(apiKey) {
        const cleanKey = apiKey ? apiKey.trim() : '';
        const promptText = `Eres un oficial de operaciones de Airsoft. Genera una misión breve, directa y con mucho ambiente táctico en ESPAÑOL.
        Párrafos cortos. Sin listas.
        JSON: {"title_loc":"...","objective":"...","gear":"...","map_prompt":"..."}.
        En map_prompt describe un mapa militar con zonas marcadas como 'SECTOR ALFA', 'ZONA DE EXTRACCIÓN', 'PUNTO BRAVO'.`;

        const normalize = (data, source) => ({
            title_loc: data.title_loc || data.title || data.situation || 'OPERACIÓN AGOGE - SECTOR X',
            objective: data.objective || data.mission || data.description || 'Objetivos tácticos pendientes.',
            gear: data.gear || data.equipment || data.rules || 'Equipación estándar.',
            map_prompt: data.map_prompt || data.map || 'Tactical airsoft map',
            is_fallback: data.is_fallback || false,
            source: source
        });

        // --- INTENTO 1: GOOGLE GEMINI ---
        if (cleanKey.length > 10) {
            // Solo modelos que existen en tu cuenta (verificado)
            const models = ['gemini-2.0-flash-lite', 'gemini-2.0-flash', 'gemini-2.5-flash'];
            for (const model of models) {
                try {
                    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${cleanKey}`;
                    let resp = await fetch(url, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ contents: [{ parts: [{ text: promptText }] }] })
                    });

                    // Si Google dice "espera" (429), reintentar una vez tras 3 segundos
                    if (resp.status === 429) {
                        console.warn(`Gemini ${model}: Rate limit. Reintentando en 3s...`);
                        await new Promise(r => setTimeout(r, 3000));
                        resp = await fetch(url, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ contents: [{ parts: [{ text: promptText }] }] })
                        });
                    }

                    if (resp.ok) {
                        const result = await resp.json();
                        const text = result.candidates[0].content.parts[0].text;
                        const jsonMatch = text.match(/\{[\s\S]*\}/);
                        if (jsonMatch) return normalize(JSON.parse(jsonMatch[0]), `Google ${model}`);
                    } else if (resp.status === 403 || resp.status === 400) {
                        console.error(`Error Google (${model}): ${resp.status}`);
                        break;
                    }
                } catch (e) { console.error(`Fallo en modelo ${model}:`, e); }
            }
        }

        // --- INTENTO 2: IA RESPALDO ---
        try {
            const pollUrl = `https://text.pollinations.ai/${encodeURIComponent(promptText)}?model=openai&json=true`;
            const resp = await fetch(pollUrl);
            if (resp.ok) {
                const text = await resp.text();
                const jsonMatch = text.match(/\{[\s\S]*\}/);
                if (jsonMatch) return normalize(JSON.parse(jsonMatch[0]), 'IA de Respaldo');
            }
        } catch (e) { console.error('Respaldo Error:', e); }

        // --- INTENTO 3: LOCAL DB ---
        const backup = [
            {
                title_loc: "OPERACIÓN CENTINELA - Sector Bravo",
                objective: "Infiltración silenciosa para asegurar inteligencia crítica.",
                gear: "Uniforme multicam y radio obligatoria.",
                map_prompt: "Tactical forest map",
                is_fallback: true
            },
            {
                title_loc: "SABOTAJE EN LA FRONTERA - Delta",
                objective: "Neutralizar comunicaciones enemigas en 120 min.",
                gear: "Uniforme boscoso y gafas de protección.",
                map_prompt: "Mountain border map",
                is_fallback: true
            }
        ];
        return backup[Math.floor(Math.random() * backup.length)];
    },
    async proxyUploadFromUrl(imageUrl, sunKey) {
        try {
            const response = await fetch(imageUrl);
            const blob = await response.blob();
            const file = new File([blob], `ai_map_${sunKey}.jpg`, { type: 'image/jpeg' });
            return await this.uploadMissionMap(file, sunKey);
        } catch (e) {
            console.error('Proxy Upload Error:', e);
            return null;
        }
    },
    async uploadCommunityPhoto(file, userId, caption) {
        // 1. Upload to Storage
        const fileExt = file.name.split('.').pop();
        const safeUserId = String(userId).replace(/\s+/g, '_').replace(/[^a-zA-Z0-9_]/g, '');
        const fileName = `${safeUserId}-${Date.now()}.${fileExt}`;
        const filePath = `${fileName}`;

        const { data: uploadData, error: uploadError } = await supabase.storage
            .from('community_photos')
            .upload(filePath, file);

        if (uploadError) {
            console.error('Storage Upload Error:', uploadError);
            return null;
        }

        // Get public URL
        const { data: urlData } = supabase.storage
            .from('community_photos')
            .getPublicUrl(filePath);

        // 2. Insert into DB
        const { data: dbData, error: dbError } = await supabase.from('community_photos').insert({
            user_id: userId,
            image_url: urlData.publicUrl,
            caption: caption,
            status: 'pending'
        }).select().single();

        if (dbError) {
            console.error('DB Insert Error:', dbError);
            return null;
        }
        return dbData;
    },
    async getCommunityPhotos(status = 'approved') {
        const { data } = await supabase.from('community_photos').select('*').eq('status', status).order('created_at', { ascending: false });
        return data || [];
    },
    async updateCommunityPhotoStatus(id, newStatus) {
        const { error } = await supabase.from('community_photos').update({ status: newStatus }).eq('id', id);
        if (error) console.error('Supabase updatePhoto Error:', error.message, error.details, error.hint);
        return !error;
    },
    async deleteCommunityPhoto(id, imageUrl) {
        try {
            // 1. Delete from DB
            const { error: dbError } = await supabase.from('community_photos').delete().eq('id', id);
            if (dbError) throw dbError;

            // 2. Extract path and delete from Storage
            const pathParts = imageUrl.split('/community_photos/');
            if (pathParts.length > 1) {
                const filePath = pathParts[1];
                await supabase.storage.from('community_photos').remove([filePath]);
            }
            return true;
        } catch (error) {
            console.error('Delete photo error:', error);
            return false;
        }
    },
    async addRespect(photoId) {
        try {
            const { data, error: readErr } = await supabase.from('community_photos').select('respects').eq('id', photoId).single();
            if (readErr) return false;
            const newRespects = (data?.respects || 0) + 1;
            const { error } = await supabase.from('community_photos').update({ respects: newRespects }).eq('id', photoId);
            return !error;
        } catch (err) {
            console.error('Respect error:', err);
            return false;
        }
    },

    // --- SOCIAL SYSTEM ---
    async searchUsers(query) {
        // Usamos una consulta más robusta para el OR
        const { data, error } = await supabase.from('users')
            .select('id, callsign, name, specialty, faction, exp')
            .or(`callsign.ilike.%${query}%,name.ilike.%${query}%`)
            .limit(15);
        
        if (error) {
            console.error('Supabase Search Error:', error.message);
            // Reintento simplificado por callsign
            const { data: retryData } = await supabase.from('users')
                .select('id, callsign, name, specialty, faction, exp')
                .ilike('callsign', `%${query}%`)
                .limit(10);
            return retryData || [];
        }
        return data || [];
    },
    async sendFriendRequest(userId, friendId) {
        const { error } = await supabase.from('friendships').insert({ user_id: userId, friend_id: friendId, status: 'pending' });
        return !error;
    },
    async getFriendships(userId) {
        const { data } = await supabase.from('friendships')
            .select(`
                id, status, user_id, friend_id,
                user:user_id(id, callsign, avatar, specialty, faction, exp),
                friend:friend_id(id, callsign, avatar, specialty, faction, exp)
            `)
            .or(`user_id.eq.${userId},friend_id.eq.${userId}`);
        return data || [];
    },
    async updateFriendship(id, status) {
        const { error } = await supabase.from('friendships').update({ status }).eq('id', id);
        return !error;
    },
    async deleteFriendship(id) {
        const { error } = await supabase.from('friendships').delete().eq('id', id);
        return !error;
    }
};
