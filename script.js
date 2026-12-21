/**
 * AGOGE ELITE — Main Orchestrator (Bootstrapper)
 */

import { initSupabase, api } from './js/api.js';
import * as ui from './js/ui.js';
import * as profile from './js/profile.js';
import * as admin from './js/admin.js';
import * as secretary from './js/secretary.js';
import * as xpModule from './js/xp.js';
import { initBackground } from './js/background.js';
import { escapeHTML } from './js/utils.js';

// 1. GLOBAL STATE
let supabase = null;
let currentUser = null;
let userProfile = null;
let enrollments = {};
let clans = [];

// 2. UTILS
const getNextSunday = () => {
    const d = new Date();
    d.setDate(d.getDate() + (7 - d.getDay()) % 7);
    if (d.getDay() !== 0 || (d.getHours() > 14)) d.setDate(d.getDate() + 7);
    const options = { weekday: 'long', day: 'numeric', month: 'long' };
    return d.toLocaleDateString('es-ES', options);
};

const getNextSundayKey = () => {
    const d = new Date();
    d.setDate(d.getDate() + (7 - d.getDay()) % 7);
    return d.toISOString().split('T')[0];
};

// 3. CORE LOGIC
const refreshData = async () => {
    try {
        const [dbEnrollments, dbClans] = await Promise.all([
            api.getEnrollments(),
            api.getClans()
        ]);
        enrollments = dbEnrollments;
        clans = dbClans;

        if (currentUser) {
            userProfile = await api.getProfile(currentUser.id);
            if (!userProfile) {
                // Auto-repair profile
                const defaultProfile = {
                    id: currentUser.id,
                    email: currentUser.email,
                    name: currentUser.email.split('@')[0],
                    callsign: 'RECLUTA',
                    specialty: 'assault',
                    exp: 0,
                    is_admin: false
                };
                if (await api.saveProfile(defaultProfile)) {
                    userProfile = defaultProfile;
                }
            }
        } else {
            userProfile = null;
        }
    } catch (err) {
        console.error('Data Sync Error:', err);
    }
    updateUI();
};

const updateUI = async () => {
    const els = {
        authTrigger: document.getElementById('authTrigger'),
        userMenu: document.getElementById('userMenu'),
        userNameDisplay: document.getElementById('userName'),
        dashboard: document.getElementById('dashboard'),
        adminBtn: document.getElementById('adminBtn'),
        enrollBtn: document.getElementById('enrollBtn'),
        enrollStatus: document.getElementById('enrollStatus'),
        playerCount: document.getElementById('playerCount'),
        nextMissionDate: document.getElementById('nextMissionDate'),
        rulesWaiver: document.getElementById('rulesWaiver'),
        enrollActionWrap: document.getElementById('enrollActionWrap'),
        userRankBadge: document.getElementById('userRankBadge'),
        userSpecialtyTag: document.getElementById('userSpecialtyTag'),
        userMissionView: document.getElementById('userMissionView'),
        adminPanel: document.getElementById('adminPanel'),
        profilePanel: document.getElementById('profilePanel')
    };
    if (currentUser && userProfile) {
        els.authTrigger?.classList.add('hidden');
        els.userMenu?.classList.remove('hidden');
        els.dashboard?.classList.remove('hidden'); // Fix: Show dashboard when logged in
        if (els.userNameDisplay) els.userNameDisplay.textContent = userProfile.callsign || userProfile.name;
        
        // Dynamic Navbar Links
        const navAdmin = document.getElementById('navAdminLink');
        const hasAdminAccess = ['admin', 'jefe_operaciones', 'secretario'].includes(userProfile.role) || userProfile.is_admin;
        if (navAdmin && hasAdminAccess) navAdmin.classList.remove('hidden');

        // Page-specific UI Logic
        const path = window.location.pathname;
        if (path.includes('perfil.html')) {
            window._api_instance = api;
            
            // Get user's real attendance history (via public non-financial RPC)
            const allLogs = await api.getPublicPlayerAttendance();
            const userCallsign = userProfile.callsign ? userProfile.callsign.toLowerCase() : '';
            const userRealName = userProfile.name ? userProfile.name.toLowerCase() : '';
            const userLogs = allLogs.filter(log => {
                if (!log || !log.name) return false;
                if (log.type === 'inyeccion' || log.type === 'bono') return false;
                const logName = log.name.toLowerCase().trim();
                if (logName.includes('[bono') || logName.includes('bono')) return false;
                if (logName.includes('ingreso') || logName.includes('pago') || logName.includes('extra') || logName.includes('transferencia')) return false;
                return (userCallsign && (logName === userCallsign || logName.startsWith(userCallsign + ' '))) || 
                       (userRealName && (logName === userRealName || logName.startsWith(userRealName + ' ')));
            });

            profile.updateProfileView(userProfile, userLogs);
            profile.renderMedals(userProfile, enrollments, getNextSundayKey(), userLogs);
            xpModule.loadPlayerXpPanel(api, userProfile.id);
        } else if (path.includes('admin.html')) {
            if (!hasAdminAccess) window.location.href = 'index.html';
            const sunKey = getNextSundayKey();
            window._api_instance = api; // Global bridge for nested admin calls
            admin.updateAdminDashboard(api, sunKey);
            admin.setupMissionConfig(api, sunKey);
            admin.renderAdminPhotos(api);
            admin.attachAdminGlobals(api, sunKey);
            admin.applyPermissions(userProfile);
            secretary.initSecretary(api);
            if (userProfile.role === 'admin' || userProfile.is_admin) {
                xpModule.initAdminXpPanel(api);
            }

            // Download Manifesto Listener
            document.getElementById('downloadManifestoBtn')?.addEventListener('click', () => {
                admin.downloadManifesto(api, sunKey);
            });
        } else if (path.includes('operaciones.html')) {
            renderActiveMission();
            renderVoting();
            setupVotingListeners();
        } else if (path.includes('logistica.html')) {
            const allUsers = await api.getUsers();
            profile.renderClanView(userProfile, clans, allUsers, {
                leaderboardId: 'clanLeaderboardBody',
                tfProgressId: 'tfProgress',
                upProgressId: 'upProgress',
                tfStatsId: 'tfStats',
                upStatsId: 'upStats'
            });
            profile.renderClanLeaderboard(api, allUsers);
            profile.renderOperatorLeaderboard(api, allUsers);
        }

        if (document.getElementById('approvedPhotosGrid')) {
            renderCommunityBoard();
        }

        // Enrollment Logic
        const sunKey = getNextSundayKey();
        const missionEnrollments = enrollments[sunKey] || [];
        const isEnrolled = missionEnrollments.some(e => e.user_id === currentUser.id);
        const count = missionEnrollments.length;
        const capacity = 20;

        if (els.playerCount) els.playerCount.textContent = `${count}/${capacity}`;
        if (els.nextMissionDate) els.nextMissionDate.textContent = getNextSunday().toUpperCase();

        // Faction Balance Logic
        if (document.getElementById('tfBar')) {
            const allUsers = await api.getUsers();
            const enrolledUsers = missionEnrollments.map(e => allUsers.find(u => u.id === e.user_id)).filter(Boolean);
            
            const tfCount = enrolledUsers.filter(u => u.faction === 'taskforce').length;
            const upCount = enrolledUsers.filter(u => u.faction === 'uprising').length;
            const total = tfCount + upCount || 1; // Avoid div by zero

            document.getElementById('tfCount').textContent = tfCount;
            document.getElementById('upCount').textContent = upCount;
            document.getElementById('tfBar').style.width = `${(tfCount / total) * 100}%`;
            document.getElementById('upBar').style.width = `${(upCount / total) * 100}%`;

            const msgEl = document.getElementById('factionIntelMsg');
            if (tfCount > upCount + 2) msgEl.textContent = 'INTEL: TASK FORCE DOMINA EL DESPLIEGUE. REFUERZOS UPRISING NECESARIOS.';
            else if (upCount > tfCount + 2) msgEl.textContent = 'INTEL: UPRISING EN SUPERIORIDAD NUMÉRICA. TASK FORCE SOLICITA APOYO.';
            else msgEl.textContent = 'INTEL: FUERZAS EQUILIBRADAS. SE PREVÉ COMBATE INTENSO.';
        }

        if (isEnrolled) {
            if (els.enrollStatus) {
                els.enrollStatus.textContent = 'ESTADO: INSCRITO — TE VEO EN EL CAMPO';
                els.enrollStatus.style.color = '#2ecc71';
            }
            els.enrollActionWrap?.classList.add('hidden');
        } else {
            els.enrollBtn?.classList.remove('hidden');
            els.enrollStatus?.classList.add('hidden');
            els.enrollActionWrap?.classList.remove('hidden');
        }

        // Rank Display
        if (els.userRankBadge) {
            const exp = userProfile.exp || 0;
            let rank = 'RECLUTA';
            if (exp >= 10) rank = 'ÉLITE';
            else if (exp >= 6) rank = 'VETERANO';
            else if (exp >= 3) rank = 'OPERADOR';
            els.userRankBadge.textContent = rank;
            els.userRankBadge.dataset.rank = rank.toLowerCase();
        }

        // Leaderboard (only if in index or logistica)
        if (path.includes('index.html') || path === '/' || path.includes('logistica.html')) {
            const allUsers = await api.getUsers();
            profile.renderClanView(userProfile, clans, allUsers, {
                leaderboardId: 'clanLeaderboardBody',
                tfProgressId: 'tfProgress',
                upProgressId: 'upProgress',
                tfStatsId: 'tfStats',
                upStatsId: 'upStats',
                createClan: profile.createClan,
                joinClan: profile.joinClan,
                leaveClan: profile.leaveClan
            });
            profile.renderMedals(userProfile, enrollments, sunKey);
        }
    } else {
        els.authTrigger?.classList.remove('hidden');
        els.userMenu?.classList.add('hidden');
        els.dashboard?.classList.add('hidden');
        els.adminPanel?.classList.add('hidden');
        els.profilePanel?.classList.add('hidden');
        els.userMissionView?.classList.remove('hidden');
    }

    // Remaining Slots Logic (works for logged-in and anonymous visitors)
    const slotsSunKey = getNextSundayKey();
    const slotsEnrolled = enrollments[slotsSunKey] || [];
    const maxAforo = 20;
    const remaining = Math.max(0, maxAforo - slotsEnrolled.length);
    const slotsEl = document.getElementById('slotsRemaining');
    if (slotsEl) {
        slotsEl.textContent = `PLAZAS DISPONIBLES: ${remaining}`;
        if (remaining <= 5) slotsEl.style.color = 'var(--blood)';
        else slotsEl.style.color = 'var(--bronze)';
    }
};

// 4. ACTIONS (EVENT HANDLERS)
const createClan = async () => {
    const name = prompt('Nombre de tu nueva Fuerza de Tareas:');
    if (!name) return;
    clans = await api.getClans();
    if (clans.some(c => c.name.toLowerCase() === name.toLowerCase())) return ui.showToast('Error', 'Ese nombre de clan ya está en uso.', 'error');
    if (await api.createClan(name, userProfile.id, userProfile.email)) {
        userProfile.clan = name;
        await api.saveProfile(userProfile);
        refreshData();
    }
};

const joinClan = async () => {
    const name = prompt('Nombre del Clan:');
    if (!name) return;
    clans = await api.getClans();
    const clan = clans.find(c => c.name.toLowerCase() === name.toLowerCase());
    if (!clan) return ui.showToast('Error', 'Ese clan no existe en la base de datos.', 'error');
    userProfile.clan = clan.name;
    await api.saveProfile(userProfile);
    refreshData();
};

const leaveClan = async () => {
    if (!confirm('¿Abandonar clan?')) return;
    userProfile.clan = null;
    await api.saveProfile(userProfile);
    refreshData();
};



const setupAuthUI = () => {
    const els = {
        authTrigger: document.getElementById('authTrigger'),
        authModal: document.getElementById('authModal'),
        modalClose: document.getElementById('modalClose'),
        modalOverlay: document.getElementById('modalOverlay'),
        loginForm: document.getElementById('loginForm'),
        registerForm: document.getElementById('registerForm'),
        toRegister: document.getElementById('toRegister'),
        toLogin: document.getElementById('toLogin'),
        logoutBtn: document.getElementById('logoutBtn'),
        enrollBtn: document.getElementById('enrollBtn'),
        adminBtn: document.getElementById('adminBtn'),
        profileBtn: document.getElementById('profileBtn'),
        closeAdminBtn: document.getElementById('closeAdminBtn'),
        closeProfileBtn: document.getElementById('closeProfileBtn'),
        downloadManifestoBtn: document.getElementById('downloadManifestoBtn'),
        openIntelBtn: document.getElementById('openIntelBtn'),
        closeIntelBtn: document.getElementById('closeIntelBtn')
    };

    els.authTrigger?.addEventListener('click', () => els.authModal.classList.add('is-open'));
    els.modalClose?.addEventListener('click', () => els.authModal.classList.remove('is-open'));
    els.modalOverlay?.addEventListener('click', () => els.authModal.classList.remove('is-open'));

    // Toggle between Login / Register / Recovery forms
    els.toRegister?.addEventListener('click', () => {
        document.getElementById('loginFormWrap')?.classList.add('hidden');
        document.getElementById('recoveryFormWrap')?.classList.add('hidden');
        document.getElementById('registerFormWrap')?.classList.remove('hidden');
    });
    els.toLogin?.addEventListener('click', () => {
        document.getElementById('registerFormWrap')?.classList.add('hidden');
        document.getElementById('recoveryFormWrap')?.classList.add('hidden');
        document.getElementById('loginFormWrap')?.classList.remove('hidden');
    });
    document.getElementById('toRecover')?.addEventListener('click', () => {
        document.getElementById('loginFormWrap')?.classList.add('hidden');
        document.getElementById('registerFormWrap')?.classList.add('hidden');
        document.getElementById('recoveryFormWrap')?.classList.remove('hidden');
    });
    document.getElementById('backToLogin')?.addEventListener('click', () => {
        document.getElementById('recoveryFormWrap')?.classList.add('hidden');
        document.getElementById('registerFormWrap')?.classList.add('hidden');
        document.getElementById('loginFormWrap')?.classList.remove('hidden');
    });

    els.logoutBtn?.addEventListener('click', () => supabase.auth.signOut());

    els.loginForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const email = document.getElementById('loginEmail').value;
        const pass = document.getElementById('loginPass').value;
        const { data, error } = await supabase.auth.signInWithPassword({ email, password: pass });
        if (error) ui.showToast('Error de Enlace', error.message, 'error');
        else {
            els.authModal.classList.remove('is-open');
            ui.showToast('Enlace Establecido', 'Bienvenido de nuevo, Operador.', 'success');
        }
    });

    els.registerForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const email = document.getElementById('regEmail').value;
        const pass = document.getElementById('regPass').value;
        const { data, error } = await supabase.auth.signUp({ email, password: pass });
        if (error) ui.showToast('Fallo en Reclutamiento', error.message, 'error');
        else {
            await api.saveProfile({
                id: data.user.id,
                email,
                name: document.getElementById('regName').value,
                callsign: document.getElementById('regCallsign').value,
                specialty: document.getElementById('regSpecialty').value,
                faction: document.getElementById('regFaction').value || 'none',
                exp: 0, is_admin: false
            });
            ui.showToast('Reclutamiento OK', 'Verifica tu email para acceder.', 'success');
            localStorage.setItem('show_onboarding', 'true');
            els.authModal.classList.remove('is-open');
        }
    });

    els.enrollBtn?.addEventListener('click', async () => {
        const waiver = document.getElementById('rulesWaiver');
        const roleSelect = document.getElementById('enrollRole');
        if (!waiver?.checked) return ui.showToast('Atención', 'Acepta la normativa de seguridad.', 'warning');
        
        const selectedRole = roleSelect?.value || 'assault';
        const sunKey = getNextSundayKey();
        try {
            const matchesV2 = api.getActiveMatchesV2 ? await api.getActiveMatchesV2() : [];
            const activeMatch = matchesV2.find(m => m.legacy_sun_key === sunKey || m.match_date === sunKey);

            if (activeMatch && api.enrollInMatchV2) {
                const { data, error } = await api.enrollInMatchV2(activeMatch.id, userProfile.gear || 'own');
                if (error) {
                    ui.showToast('Error', error.message || 'No se pudo procesar la inscripción.', 'error');
                    return;
                }
                userProfile.specialty = selectedRole;
                await api.saveProfile(userProfile);
                refreshData();

                if (data?.already_enrolled) {
                    ui.showToast('Ya inscrito', `Ya estás registrado en esta partida (${data.status}, 0 XP extra).`, 'info');
                } else if (data?.status === 'waitlist') {
                    ui.showToast('Lista de Espera', `Partida completa. Posición en lista de espera: #${data.waitlist_position || '-'} (0 XP hasta promoción).`, 'warning');
                } else {
                    const xp = Number(data?.xp_granted || 0);
                    const xpMsg = xp > 0 ? ` (+${xp} XP)` : '';
                    ui.showToast('Inscripción Confirmada', `Te vemos en el campo, operador${xpMsg}.`, 'success');
                }
                return;
            }

            // Fallback temporal solo si aún no existe partida V2 en `matches` para este domingo
            const success = await api.enroll(sunKey, currentUser.id, userProfile.email, userProfile.gear || 'own');
            if (success) {
                // Sin mutación de userProfile.exp en cliente: la XP la gestiona exclusivamente el servidor (xp_ledger)
                userProfile.specialty = selectedRole;
                await api.saveProfile(userProfile);
                refreshData();
                ui.showToast('Inscripción Confirmada', 'Te vemos en el campo, operador.', 'success');
            } else {
                ui.showToast('Error', 'No se pudo procesar la inscripción.', 'error');
            }
        } catch (err) {
            console.error('Enrollment crash:', err);
            ui.showToast('Error Crítico', 'Fallo en la comunicación con el Centro de Mando.', 'error');
        }
    });

    els.adminBtn?.addEventListener('click', () => {
        document.getElementById('userMissionView').classList.add('hidden');
        document.getElementById('profilePanel').classList.add('hidden'); // Fix overlap
        document.getElementById('adminPanel').classList.remove('hidden');
        admin.updateAdminDashboard(api, getNextSundayKey());
        admin.setupMissionConfig(api, getNextSundayKey());
    });

    els.closeAdminBtn?.addEventListener('click', () => {
        document.getElementById('adminPanel').classList.add('hidden');
        document.getElementById('userMissionView').classList.remove('hidden');
    });

    els.profileBtn?.addEventListener('click', () => {
        document.getElementById('userMissionView').classList.add('hidden');
        document.getElementById('adminPanel').classList.add('hidden'); // Fix overlap
        document.getElementById('profilePanel').classList.remove('hidden');
        profile.updateProfileView(userProfile);
    });

    els.closeProfileBtn?.addEventListener('click', () => {
        document.getElementById('profilePanel').classList.add('hidden');
        document.getElementById('userMissionView').classList.remove('hidden');
    });

    // Profile Edit Logic
    const editBtn = document.getElementById('editProfileBtn');
    const cancelEditBtn = document.getElementById('cancelEditBtn');
    const profileView = document.getElementById('profileViewMode');
    const profileEditForm = document.getElementById('profileEditForm');

    editBtn?.addEventListener('click', () => {
        profileView.classList.add('hidden');
        profileEditForm.classList.remove('hidden');
        
        // Populate form
        document.getElementById('editCallsign').value = userProfile.callsign || '';
        document.getElementById('editSpecialty').value = userProfile.specialty || 'assault';
        document.getElementById('editFaction').value = userProfile.faction || 'none';
        const gearRadios = document.getElementsByName('editGear');
        gearRadios.forEach(r => {
            if (r.value === (userProfile.gear || 'own')) r.checked = true;
        });
        document.getElementById('editArmeria').value = userProfile.armeria || '';
    });

    cancelEditBtn?.addEventListener('click', () => {
        profileEditForm.classList.add('hidden');
        profileView.classList.remove('hidden');
    });

    profileEditForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const updatedProfile = {
            ...userProfile,
            callsign: document.getElementById('editCallsign').value,
            specialty: document.getElementById('editSpecialty').value,
            faction: document.getElementById('editFaction').value,
            armeria: document.getElementById('editArmeria').value,
            gear: Array.from(document.getElementsByName('editGear')).find(r => r.checked)?.value || 'own'
        };

        if (await api.saveProfile(updatedProfile)) {
            userProfile = updatedProfile;
            profile.updateProfileView(userProfile);
            profileEditForm.classList.add('hidden');
            profileView.classList.remove('hidden');
            ui.showToast('Actualización', 'SITREP Actualizado, Operador.', 'success');
        }
    });

    // QR Logic
    const showQrBtn = document.getElementById('showQrBtn');
    const qrModal = document.getElementById('qrModal');
    const qrContainer = document.getElementById('qrcode');
    const closeQrBtns = [document.getElementById('closeQrModal'), document.getElementById('closeQrModalBtn'), document.getElementById('qrModalOverlay')];

    let qrCodeInstance = null;

    showQrBtn?.addEventListener('click', () => {
        if (!currentUser) return;
        
        qrContainer.innerHTML = ''; // Clear previous
        qrCodeInstance = new QRCode(qrContainer, {
            text: currentUser.id,
            width: 200,
            height: 200,
            colorDark : "#000000",
            colorLight : "#ffffff",
            correctLevel : QRCode.CorrectLevel.H
        });
        
        qrModal.classList.add('is-open');
        document.body.classList.add('nav-open');
    });

    const closeQr = () => {
        qrModal.classList.remove('is-open');
        document.body.classList.remove('nav-open');
    };

    closeQrBtns.forEach(btn => btn?.addEventListener('click', closeQr));

    // Subida de Fotos Comunitarias
    const uploadPhotoForm = document.getElementById('uploadPhotoForm');
    const uploadFeedback = document.getElementById('uploadFeedback');

    uploadPhotoForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fileInput = document.getElementById('photoUpload');
        const captionInput = document.getElementById('photoCaption');
        const file = fileInput.files[0];
        
        if(!file) return;
        
        const submitBtn = document.getElementById('submitPhotoBtn');
        const originalText = submitBtn.textContent;
        submitBtn.textContent = 'SUBIENDO...';
        submitBtn.disabled = true;
        uploadFeedback.style.display = 'block';
        uploadFeedback.style.color = 'var(--text-muted)';
        uploadFeedback.textContent = 'Estableciendo conexión encriptada y subiendo imagen...';

        const result = await api.uploadCommunityPhoto(file, userProfile.id, captionInput.value);
        
        if (result) {
            uploadFeedback.style.color = '#2ecc71';
            uploadFeedback.textContent = '¡Archivo enviado! El Mando revisará la foto antes de publicarla.';
            uploadPhotoForm.reset();
        } else {
            uploadFeedback.style.color = 'var(--blood)';
            uploadFeedback.textContent = 'Error en la transmisión. Revisa la consola o reintenta.';
        }
        
        submitBtn.textContent = originalText;
        submitBtn.disabled = false;
        
        setTimeout(() => {
            uploadFeedback.style.display = 'none';
        }, 6000);
    });

    els.downloadManifestoBtn?.addEventListener('click', () => admin.downloadManifesto(api, getNextSundayKey()));

    els.openIntelBtn?.addEventListener('click', () => {
        document.getElementById('intelBoard').classList.remove('hidden');
        renderVoting();
        renderActiveMission();
    });
    els.closeIntelBtn?.addEventListener('click', () => {
        document.getElementById('intelBoard').classList.add('hidden');
    });
};

const renderActiveMission = async () => {
    const sunKey = getNextSundayKey();
    const settings = await api.getMissionSettings(sunKey);
    const enrolled = (await api.getEnrollments())[sunKey] || [];
    
    // 1. Update Mission Briefing
    const sit = document.getElementById('opordSituation');
    const mis = document.getElementById('opordMission');
    const gear = document.getElementById('opordGear');
    const mapImg = document.getElementById('intelMapImg');

    if (settings) {
        if (sit) sit.textContent = settings.situation;
        if (mis) mis.textContent = settings.mission;
        if (gear) gear.textContent = settings.gear_rules;
        if (mapImg && settings.map_url) mapImg.src = settings.map_url;
    }

    // 2. Team Balance (Role Distribution)
    const roleStats = { assault: 0, medic: 0, support: 0, sniper: 0 };
    // Fetch user profiles for roles if not in enrollment
    const profiles = await api.getUsers();
    enrolled.forEach(e => {
        const p = profiles.find(pr => (e.user_id && pr.id === e.user_id) || (e.user_email && pr.email === e.user_email));
        const role = p?.specialty || 'assault';
        if (roleStats[role] !== undefined) roleStats[role]++;
    });

    const roleContainer = document.getElementById('roleDistribution');
    if (roleContainer) {
        roleContainer.innerHTML = Object.entries(roleStats).map(([role, count]) => `
            <div class="role-stat-card" style="background:rgba(255,255,255,0.05); border:1px solid var(--border); padding:10px; text-align:center;">
                <div style="font-size:0.6rem; color:var(--text-muted); text-transform:uppercase;">${role}</div>
                <div style="font-size:1.2rem; color:var(--bronze); font-weight:bold; font-family:var(--font-display);">${count}</div>
            </div>
        `).join('');
    }
};

const renderVoting = async () => {
    const sunKey = getNextSundayKey();
    const votes = await api.getVotes(sunKey);
    const userVote = userProfile ? (votes[userProfile.email] || votes[userProfile.id]) : null;
    const opt = document.getElementById('votingOptions');
    const res = document.getElementById('votingResults');
    const list = document.getElementById('resultsList');

    if (userVote) {
        opt?.classList.add('hidden');
        res?.classList.remove('hidden');
        const labels = { tdm: 'Eliminación', ctf: 'Bandera', vip: 'VIP', dom: 'Dominación' };
        const allVotes = Object.values(votes);
        const total = allVotes.length;
        const counts = {};
        allVotes.forEach(v => counts[v] = (counts[v] || 0) + 1);
        
        if (list) {
            list.innerHTML = Object.entries(labels).map(([k, l]) => {
                const c = counts[k] || 0;
                const p = total ? (c / total) * 100 : 0;
                return `<div class="result-item" style="margin-bottom:10px;">
                    <div style="display:flex; justify-content:space-between; font-size:0.7rem; margin-bottom:4px;">
                        <span>${l}</span>
                        <span>${c} (${Math.round(p)}%)</span>
                    </div>
                    <div class="result-bar-wrap" style="height:6px; background:rgba(0,0,0,0.3); border-radius:3px; overflow:hidden;">
                        <div class="result-bar-fill" style="width:${p}%; height:100%; background:var(--bronze);"></div>
                    </div>
                </div>`;
            }).join('');
        }
    } else {
        opt?.classList.remove('hidden');
        res?.classList.add('hidden');
    }
};

const renderCommunityBoard = async () => {
    const grid = document.getElementById('approvedPhotosGrid');
    const uploadBtn = document.getElementById('openUploadBtn');
    if (!grid) return;

    if (currentUser) {
        uploadBtn?.classList.remove('hidden');
    }

    const photos = await api.getCommunityPhotos('approved');
    
    if (photos.length === 0) {
        grid.innerHTML = '<div style="grid-column:1/-1; text-align:center; color:var(--text-muted); padding:40px;">No hay reportes visuales disponibles en este momento.</div>';
        return;
    }

    grid.innerHTML = photos.map(photo => `
        <article class="community-card" style="background:rgba(255,255,255,0.03); border:1px solid var(--border); border-radius:8px; overflow:hidden; transition:all 0.3s ease; position:relative;">
            <div class="community-card__img-wrap" style="aspect-ratio:1/1; overflow:hidden; position:relative; cursor:pointer;" onclick="openLightbox('${photo.image_url}', '${photo.caption || 'Intel'}')">
                <img src="${photo.image_url}" alt="Intel" style="width:100%; height:100%; object-fit:cover; transition:transform 0.5s ease;" loading="lazy">
                <div class="community-card__overlay" style="position:absolute; bottom:0; left:0; width:100%; padding:15px; background:linear-gradient(transparent, rgba(0,0,0,0.9));">
                    <span class="community-card__user" style="font-size:0.7rem; color:var(--bronze); font-weight:bold; text-transform:uppercase; display:block;">OP: ${photo.users?.callsign || (photo.user_id ? photo.user_id.split('-')[0] : 'ANÓNIMO')}</span>
                </div>
            </div>
            <div class="community-card__content" style="padding:15px; position:relative;">
                <p class="community-card__caption" style="font-size:0.8rem; line-height:1.4; color:var(--white); margin-bottom:15px;">"${photo.caption || 'Sin reporte adicional.'}"</p>
                <div style="display:flex; justify-content:space-between; align-items:center;">
                    <div class="community-card__meta" style="font-size:0.6rem; color:var(--text-muted);">${new Date(photo.created_at).toLocaleDateString()}</div>
                    <button class="respect-btn" onclick="castRespect('${photo.id}')" style="background:none; border:none; color:var(--text-muted); font-size:0.75rem; cursor:pointer; display:flex; align-items:center; gap:5px; transition:color 0.2s;">
                        <i class="fas fa-fist-raised"></i> <span>RESPECTS (${photo.respects || 0})</span>
                    </button>
                </div>
            </div>
        </article>
    `).join('');

    // Global helper for respects
    window.castRespect = async (photoId) => {
        if (!currentUser) return ui.showToast('Acceso Denegado', 'Debes estar logueado para dar respetos.', 'warning');
        if (await api.addRespect(photoId)) {
            renderCommunityBoard(); // Quick refresh
        }
    };
};

const setupUploadUI = () => {
    const els = {
        modal: document.getElementById('uploadModal'),
        openBtn: document.getElementById('openUploadBtn'),
        closeBtn: document.getElementById('uploadModalClose'),
        overlay: document.getElementById('uploadModalOverlay'),
        form: document.getElementById('uploadPhotoForm')
    };

    if (!els.modal) return;

    els.openBtn?.addEventListener('click', () => els.modal.classList.add('is-open'));
    [els.closeBtn, els.overlay].forEach(e => e?.addEventListener('click', () => els.modal.classList.remove('is-open')));

    els.form?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const file = document.getElementById('photoFile').files[0];
        const caption = document.getElementById('photoCaption').value;
        const submitBtn = document.getElementById('uploadSubmitBtn');

        if (!file) return;

        submitBtn.disabled = true;
        submitBtn.textContent = 'TRANSMITIENDO...';

        try {
            const result = await api.uploadCommunityPhoto(currentUser.id, file, caption);
            if (result) {
                ui.showToast('Misión Completada', 'Reporte visual enviado para revisión.', 'success');
                els.modal.classList.remove('is-open');
                els.form.reset();
            }
        } catch (err) {
            ui.showToast('Error de Enlace', err.message, 'error');
        } finally {
            submitBtn.disabled = false;
            submitBtn.textContent = 'TRANSMITIR ARCHIVO';
        }
    });

    // Onboarding close logic
    const onboardingModal = document.getElementById('onboardingModal');
    const onboardingClose = document.getElementById('closeOnboarding');
    const onboardingOverlay = document.getElementById('onboardingOverlay');

    const closeOnboarding = () => {
        onboardingModal.classList.remove('is-open');
        document.body.classList.remove('nav-open');
    };

    onboardingClose?.addEventListener('click', closeOnboarding);
    onboardingOverlay?.addEventListener('click', closeOnboarding);

    // Check for onboarding trigger
    if (localStorage.getItem('show_onboarding') === 'true') {
        localStorage.removeItem('show_onboarding');
        onboardingModal.classList.add('is-open');
        document.body.classList.add('nav-open');
    }
};

const showMissionDetails = async (dateKey) => {
    const modal = document.getElementById('missionModal');
    const body = document.getElementById('missionModalBody');
    const overlay = document.getElementById('missionModalOverlay');
    const closeBtn = document.getElementById('missionModalClose');

    if (!modal || !body) return;

    modal.classList.add('is-open');
    body.innerHTML = `
        <div style="padding:40px; text-align:center; color:var(--bronze);">
            <div class="scan-spinner" style="margin:0 auto 15px;"></div>
            <p>ESTABLECIENDO ENLACE TÁCTICO...</p>
        </div>
    `;

    const [mission, enrollments] = await Promise.all([
        api.getMissionSettings(dateKey),
        api.getEnrollments()
    ]);

    const usersEnrolled = enrollments[dateKey] || [];
    const missionTitle = mission?.title_loc || 'OPERACIÓN ESTÁNDAR';
    const missionObj = mission?.objective || 'Misión de reconocimiento y combate CQB.';
    const missionGear = mission?.gear || 'Réplica 1J max, gafas homologadas.';
    
    body.innerHTML = `
        <div class="mission-details">
            <div class="mission-details__header" style="padding:30px; background:rgba(205, 127, 50, 0.1); border-bottom:1px solid var(--border);">
                <span style="font-size:0.7rem; color:var(--bronze); font-weight:bold; letter-spacing:2px; text-transform:uppercase;">Intel Report — ${dateKey}</span>
                <h2 style="font-family:var(--font-display); color:var(--white); margin:10px 0 0; font-size:1.8rem;">${missionTitle}</h2>
            </div>
            <div class="mission-details__content" style="padding:30px; display:grid; grid-template-columns: 1.5fr 1fr; gap:30px;">
                <div class="mission-details__info">
                    <h4 style="color:var(--bronze); text-transform:uppercase; font-size:0.8rem; margin-bottom:10px;">Objetivo de Misión</h4>
                    <p style="font-size:0.9rem; line-height:1.6; color:var(--text-muted); margin-bottom:20px;">${missionObj}</p>
                    
                    <h4 style="color:var(--bronze); text-transform:uppercase; font-size:0.8rem; margin-bottom:10px;">Equipamiento Requerido</h4>
                    <p style="font-size:0.8rem; color:var(--text-muted);">${missionGear}</p>
                </div>
                <div class="mission-details__enrollments" style="background:rgba(0,0,0,0.3); padding:20px; border-radius:8px; border:1px solid var(--border);">
                    <h4 style="color:var(--white); text-transform:uppercase; font-size:0.75rem; margin-bottom:15px; display:flex; justify-content:space-between;">
                        OPERADORES <span>${usersEnrolled.length}</span>
                    </h4>
                    <ul style="list-style:none; padding:0; margin:0; display:flex; flex-direction:column; gap:8px; max-height:200px; overflow-y:auto; padding-right:10px;">
                        ${usersEnrolled.length > 0 ? 
                            usersEnrolled.map(e => `
                                <li style="font-size:0.8rem; color:var(--white); display:flex; justify-content:space-between; align-items:center;">
                                    <span><i class="fas fa-user-shield" style="color:var(--bronze); margin-right:8px;"></i> ${escapeHTML((e.callsign || e.guest_name || (e.user_email ? e.user_email.split('@')[0] : 'OPERADOR')).toUpperCase())}</span>
                                    <span style="font-size:0.6rem; opacity:0.6;">${e.gear === 'rent' ? 'ALQUILER' : 'PROPIO'}</span>
                                </li>
                            `).join('') : 
                            '<li style="font-size:0.8rem; color:var(--text-muted); text-align:center; padding:10px;">Nadie se ha apuntado todavía.</li>'
                        }
                    </ul>
                </div>
            </div>
            <div style="padding:20px; background:rgba(0,0,0,0.2); border-top:1px solid var(--border); text-align:center;">
                <button class="btn btn--primary btn--full" onclick="document.getElementById('missionModal').classList.remove('is-open')">CERRAR INFORME</button>
            </div>
        </div>
    `;

    [overlay, closeBtn].forEach(e => e?.addEventListener('click', () => modal.classList.remove('is-open')));
};

const setupVotingListeners = () => {
    document.querySelectorAll('.vote-btn').forEach(btn => {
        // Remove existing to avoid duplicates if re-rendered
        const newBtn = btn.cloneNode(true);
        btn.parentNode.replaceChild(newBtn, btn);
        newBtn.addEventListener('click', async () => {
            if (!currentUser) return ui.showToast('Acceso Denegado', 'Debes estar logueado para votar.', 'warning');
            if (await api.castVote(getNextSundayKey(), currentUser.id, userProfile.email, newBtn.dataset.mode)) {
                renderVoting();
            }
        });
    });
};

// 5. INITIALIZATION
document.addEventListener('DOMContentLoaded', async () => {
    // a. Component Inits (Vanilla UI)
    initBackground();
    ui.initScrollProgress();
    ui.initStickyHeader();
    ui.initHamburger();
    ui.initDropdowns();
    ui.initReveal();
    ui.initSmoothScroll();
    ui.initActiveNav();
    ui.initContactForm();

    // Scroll suave al ancla de URL si existe (ej: index.html#contact)
    if (window.location.hash) {
        setTimeout(() => {
            try {
                const targetEl = document.querySelector(window.location.hash);
                if (targetEl) {
                    targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }
            } catch (err) {
                console.warn('Hash navigation error:', err);
            }
        }, 250);
    }
    setupUploadUI();
    ui.initFAQ();
    ui.initTerminalLog();
    ui.initCountdown();
    ui.initParallax();
    ui.initStatsCounter();
    ui.initCalendar((date) => showMissionDetails(date));
    ui.initLightbox();
    initNotifications();

    // b. Supabase & Data Logic
    supabase = initSupabase();
    window._api_instance = api;
    if (supabase) {
        // Auth UI Bindings
        setupAuthUI();

        // Check current session
        currentUser = (await supabase.auth.getUser()).data.user;
        refreshData();
        
        // Listen for auth changes
        supabase.auth.onAuthStateChange(async (event, session) => {
            currentUser = session?.user || null;
            refreshData();
        });
    }

    // c. Page specific listeners
    const path = window.location.pathname;
    const sunKey = getNextSundayKey();
    
    if (path.includes('operaciones.html')) {
        if (typeof profile.initMissionVoting === 'function') {
            profile.initMissionVoting();
        }
        ui.initTacticalMap();
    } else if (path.includes('admin.html')) {
        // Admin globals & logic already handled by setupAuthUI calling admin.update...
        // But we ensure globals are attached
        admin.attachAdminGlobals(api, sunKey);
        initAdminScanner();
    } else if (path.includes('perfil.html')) {
        profile.initSocial(api, currentUser);
    }
});

/** --- ADMIN QR SCANNER LOGIC --- **/
const initAdminScanner = () => {
    const startBtn = document.getElementById('startScannerBtn');
    const stopBtn = document.getElementById('stopScannerBtn');
    const scannerResult = document.getElementById('scannerResult');
    const scannedOpName = document.getElementById('scannedOpName');
    const confirmBtn = document.getElementById('confirmCheckInBtn');
    const cancelBtn = document.getElementById('cancelScannerBtn');
    
    let html5QrCode = null;
    let currentScannedUserId = null;

    if (!startBtn) return;

    startBtn.addEventListener('click', () => {
        html5QrCode = new Html5Qrcode("reader");
        const qrCodeSuccessCallback = async (decodedText, decodedResult) => {
            // decodedText should be the user ID
            currentScannedUserId = decodedText;
            html5QrCode.stop();
            
            // Fetch operator info
            const operator = await api.getProfile(currentScannedUserId);
            if (operator) {
                scannedOpName.textContent = (operator.callsign || operator.name).toUpperCase();
                scannerResult.classList.remove('hidden');
                ui.showToast('Escáner', 'Operador identificado.', 'success');
            } else {
                ui.showToast('Error', 'ID de operador no válido.', 'error');
                html5QrCode.start({ facingMode: "environment" }, { fps: 10, qrbox: 250 }, qrCodeSuccessCallback);
            }
        };

        html5QrCode.start(
            { facingMode: "environment" }, 
            { fps: 10, qrbox: 250 },
            qrCodeSuccessCallback
        ).catch(err => {
            ui.showToast('Error Cámara', 'No se pudo acceder a la cámara.', 'error');
        });
        
        startBtn.disabled = true;
    });

    stopBtn.addEventListener('click', () => {
        if (html5QrCode) {
            html5QrCode.stop().then(() => {
                startBtn.disabled = false;
            });
        }
    });

    confirmBtn.addEventListener('click', async () => {
        if (!currentScannedUserId) return;

        const sunKey = getNextSundayKey();
        const operator = await api.getProfile(currentScannedUserId);
        if (!operator) {
            ui.showToast('Error', 'Operador no encontrado.', 'error');
            return;
        }

        const opLabel = operator.callsign || operator.name || '';
        const matchesV2 = api.getActiveMatchesV2 ? await api.getActiveMatchesV2() : [];
        const activeMatch = matchesV2.find(m => m.legacy_sun_key === sunKey || m.match_date === sunKey);

        if (activeMatch && api.checkInUserByQrV2) {
            const { data, error } = await api.checkInUserByQrV2(activeMatch.id, currentScannedUserId);
            if (error) {
                ui.showToast('Error Check-in', error.message || 'No se pudo verificar la asistencia.', 'error');
                return;
            }
            if (data?.already_attended) {
                ui.showToast('Ya registrado', `${opLabel} ya tenía asistencia verificada en esta partida (0 XP extra).`, 'info');
            } else {
                const xp = Number(data?.xp_granted || 0);
                const xpMsg = xp > 0 ? ` (+${xp} XP)` : '';
                ui.showToast('Check-in verificado', `Asistencia confirmada para ${opLabel}${xpMsg}.`, 'success');
            }
            scannerResult.classList.add('hidden');
            refreshData();
            startBtn.disabled = false;
            startBtn.click();
            return;
        }

        // Compatibilidad temporal si aún no existe partida en tabla matches para este sunKey
        const success = await api.enroll(sunKey, currentScannedUserId, operator.email || 'qr-checkin', operator.gear || 'own');

        if (success) {
            ui.showToast('Check-in', `Operador ${opLabel} inscrito (sin XP hasta crear la partida V2 y verificar check-in).`, 'success');
            scannerResult.classList.add('hidden');
            refreshData();
            startBtn.disabled = false;
            startBtn.click();
        } else {
            ui.showToast('Error', 'No se pudo registrar el check-in.', 'error');
        }
    });

    cancelBtn.addEventListener('click', () => {
        scannerResult.classList.add('hidden');
        startBtn.disabled = false;
        startBtn.click();
    });
};

/** --- NOTIFICATION SYSTEM LOGIC --- **/
const initNotifications = () => {
    const btn = document.getElementById('notifBtn');
    const panel = document.getElementById('notifPanel');
    const badge = document.getElementById('notifBadge');
    const list = document.getElementById('notifList');

    if (!btn) return;

    btn.addEventListener('click', (e) => {
        e.stopPropagation();
        panel.classList.toggle('hidden');
        if (!panel.classList.contains('hidden')) {
            markNotificationsAsRead();
        }
    });

    document.addEventListener('click', () => panel.classList.add('hidden'));
    panel.addEventListener('click', (e) => e.stopPropagation());

    const markNotificationsAsRead = () => {
        badge.classList.add('hidden');
        badge.textContent = '0';
        localStorage.setItem('lastNotifCheck', new Date().toISOString());
    };

    // Simulated/Real-time Notification Generator
    const checkForNewNotifications = async () => {
        if (!currentUser) return;
        
        const lastCheck = new Date(localStorage.getItem('lastNotifCheck') || 0);
        const notifications = [];

        // 1. Mission Reminder
        const sunKey = getNextSundayKey();
        const enrollments = await api.getEnrollments();
        const isEnrolled = enrollments[sunKey]?.some(e => e.user_id === currentUser.id);
        
        if (!isEnrolled) {
            notifications.push({
                id: 'enroll_remind',
                icon: 'fa-exclamation-triangle',
                title: 'ORDEN DE MOVILIZACIÓN',
                body: 'Aún no te has inscrito para la misión del domingo. ¡El bando te necesita!',
                time: 'URGENTE'
            });
        }

        // 2. XP Milestone (corregido: usar campo real `exp` en lugar de `xp`)
        if (userProfile && (userProfile.exp || 0) >= 10 && lastCheck < new Date()) {
            notifications.push({
                id: 'xp_milestone',
                icon: 'fa-medal',
                title: 'ASCENSO DETECTADO',
                body: 'Has alcanzado el Nivel 10. Revisa tus condecoraciones en el perfil.',
                time: 'SITREP'
            });
        }

        // 3. Community Photos (Recent)
        const photos = await api.getCommunityPhotos();
        const recentPhotos = photos.filter(p => new Date(p.created_at) > lastCheck && p.user_id !== currentUser.id);
        if (recentPhotos.length > 0) {
            notifications.push({
                id: 'new_photos',
                icon: 'fa-images',
                title: 'INTELIGENCIA VISUAL',
                body: `Se han publicado ${recentPhotos.length} nuevas fotos de la comunidad.`,
                time: 'RECIENTE'
            });
        }

        renderNotifications(notifications);
    };

    const renderNotifications = (notifs) => {
        if (notifs.length === 0) {
            list.innerHTML = '<p class="notif-empty">No hay comunicaciones pendientes.</p>';
            badge.classList.add('hidden');
            return;
        }

        badge.textContent = notifs.length;
        badge.classList.remove('hidden');

        list.innerHTML = notifs.map(n => `
            <div class="notif-item unread">
                <div class="notif-icon"><i class="fas ${n.icon}"></i></div>
                <div class="notif-content">
                    <div class="notif-title">${escapeHTML(n.title)}</div>
                    <div class="notif-body">${escapeHTML(n.body)}</div>
                    <div class="notif-time">${escapeHTML(n.time)}</div>
                </div>
            </div>
        `).join('');
    };

    // Check periodically or on load
    setTimeout(checkForNewNotifications, 2000);
};

// PWA Service Worker Registration
if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
        navigator.serviceWorker.register('/sw.js')
            .then(registration => {
                console.log('ServiceWorker registration successful with scope: ', registration.scope);
            })
            .catch(error => {
                console.log('ServiceWorker registration failed: ', error);
            });
    });
}
