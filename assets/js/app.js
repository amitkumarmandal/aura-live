/**
 * Aura Live - Web Application State Machine & Dynamic Telemetry Controller
 */

import {
    initFirebaseService,
    fetchTourData,
    fetchMemberById,
    decryptAuraToken,
    findMatchingMember,
    writeLivePosition,
    recordMemberLinkOpened,
    markMemberOffline
} from './firebase.js';

import {
    formatCoordinates,
    formatSpeed,
    formatHeading,
    evaluateAccuracy,
    formatTime,
    maskPhoneNumber,
    createPositionThrottler,
    getBatteryLevel,
    WakeLockController
} from './geo.js';

const THEME_STORAGE_KEY = 'aura_theme';

const PHASE_STYLES = {
    emerald: 'inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-bold tracking-wide uppercase bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/70 dark:text-emerald-300 dark:border-emerald-800/80',
    sky: 'inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-bold tracking-wide uppercase bg-sky-50 text-sky-700 border border-sky-200 dark:bg-sky-950/70 dark:text-sky-300 dark:border-sky-800/80',
    slate: 'inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-bold tracking-wide uppercase bg-slate-100 text-slate-700 border border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
    indigo: 'inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-bold tracking-wide uppercase bg-indigo-50 text-indigo-700 border border-indigo-200 dark:bg-indigo-950/70 dark:text-indigo-300 dark:border-indigo-800/80'
};

const STATUS_BADGE_STYLES = {
    idle: {
        badge: 'flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold tracking-wide bg-slate-100 text-slate-700 border border-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700 shadow-sm',
        dot: 'w-2 h-2 rounded-full bg-slate-400',
        text: 'STANDBY'
    },
    acquiring: {
        badge: 'flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold tracking-wide bg-indigo-50 text-indigo-700 border border-indigo-200 dark:bg-indigo-950/70 dark:text-indigo-300 dark:border-indigo-800 shadow-sm',
        dot: 'w-2 h-2 rounded-full bg-indigo-600 dark:bg-indigo-400 radar-active-light',
        text: 'ACQUIRING'
    },
    live: {
        badge: 'flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold tracking-wide bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/70 dark:text-emerald-300 dark:border-emerald-800 shadow-sm',
        dot: 'w-2 h-2 rounded-full bg-emerald-500 live-pulse-emerald',
        text: 'LIVE ACTIVE'
    }
};

const CTA_STYLES = {
    idle: 'w-full min-h-[48px] py-3 px-4 rounded-xl font-bold text-xs sm:text-sm uppercase tracking-wider bg-gradient-to-r from-indigo-600 via-violet-600 to-indigo-700 hover:brightness-105 text-white shadow-md shadow-indigo-500/25 active:scale-[0.99] transition-all flex items-center justify-center gap-2 border border-white/20 select-none',
    acquiring: 'w-full min-h-[48px] py-3 px-4 rounded-xl font-bold text-xs sm:text-sm uppercase tracking-wider bg-gradient-to-r from-amber-500 to-orange-600 hover:brightness-105 text-white shadow-md shadow-amber-500/25 active:scale-[0.99] transition-all flex items-center justify-center gap-2 border border-white/20 select-none',
    live: 'w-full min-h-[48px] py-3 px-4 rounded-xl font-bold text-xs sm:text-sm uppercase tracking-wider bg-gradient-to-r from-red-600 via-rose-600 to-red-700 hover:brightness-105 text-white shadow-md shadow-red-500/25 active:scale-[0.99] transition-all flex items-center justify-center gap-2 border border-white/20 select-none',
    confirmStop: 'w-full min-h-[48px] py-3 px-4 rounded-xl font-bold text-xs sm:text-sm uppercase tracking-wider bg-red-700 ring-2 ring-red-400/70 text-white shadow-lg shadow-red-500/35 active:scale-[0.99] transition-all flex items-center justify-center gap-2 border border-white/30 select-none'
};

// Application State
const state = {
    tourId: null,
    phone: null,
    memberIdParam: null,
    memberNameParam: null,
    tokenParam: null,
    customDbUrl: null,
    urlTourParams: {
        flags: null,
        title: null,
        dest: null,
        duration: null,
        start: null,
        end: null,
        host: null,
        members: null,
        est: null,
        pp: null,
        exp: null
    },
    matchedMember: null,
    tourMeta: null,
    liveLocations: {},
    cloudSyncStatus: 'syncing', // 'syncing' | 'synced' | 'offline'
    trackingStatus: 'idle', // 'idle' | 'acquiring' | 'live'
    isTracking: false,
    confirmingStop: false,
    stopConfirmTimer: null,
    usingLowAccuracyFallback: false,
    watchId: null,
    pingCount: 0,
    wakeLock: new WakeLockController(),
    throttler: createPositionThrottler(10000, 20),
    currentCoords: null,
    currentBattery: null,
    map: null,
    mapMarker: null,
    accuracyCircle: null,
    peerMarkers: new Map(),
    mapResizeObserver: null,
    userPannedMap: false,
    isProgrammaticMapMove: false,
    initialBoundsFitted: false,
    tourCollapsedMobile: false,
    userToggledTourDetails: false,
    copyResetTimer: null,
    logHistory: [],
    lastModalTrigger: null,
    themePreference: 'auto'
};

// DOM Element References
const elements = {
    appContent: document.getElementById('appContent'),
    tourIdChip: document.getElementById('tourIdChip'),
    syncStateChip: document.getElementById('syncStateChip'),
    syncStateIcon: document.getElementById('syncStateIcon'),
    syncStateText: document.getElementById('syncStateText'),
    themeToggleBtn: document.getElementById('themeToggleBtn'),
    themeToggleIcon: document.getElementById('themeToggleIcon'),
    skeletonLoader: document.getElementById('skeletonLoader'),
    errorCard: document.getElementById('errorCard'),
    errorTitle: document.getElementById('errorTitle'),
    errorMessage: document.getElementById('errorMessage'),
    retryBtn: document.getElementById('retryBtn'),
    statusBadge: document.getElementById('statusBadge'),
    statusDot: document.getElementById('statusDot'),
    statusText: document.getElementById('statusText'),
    mainView: document.getElementById('mainView'),
    welcomeMember: document.getElementById('welcomeMember'),
    memberVerificationBadge: document.getElementById('memberVerificationBadge'),
    batteryChip: document.getElementById('batteryChip'),
    batteryIcon: document.getElementById('batteryIcon'),
    batteryText: document.getElementById('batteryText'),
    memberIdIcon: document.getElementById('memberIdIcon'),
    memberPhoneMasked: document.getElementById('memberPhoneMasked'),
    tourDetailsWrapper: document.getElementById('tourDetailsWrapper'),
    tourCollapseBtn: document.getElementById('tourCollapseBtn'),
    tourCollapseTitle: document.getElementById('tourCollapseTitle'),
    tourCollapseActionText: document.getElementById('tourCollapseActionText'),
    tourCollapseChevron: document.getElementById('tourCollapseChevron'),
    tourDetailsContent: document.getElementById('tourDetailsContent'),
    tourSummarySection: document.getElementById('tourSummarySection'),
    tourTitleBlock: document.getElementById('tourTitleBlock'),
    dynamicStatsGrid: document.getElementById('dynamicStatsGrid'),
    tourTitle: document.getElementById('tourTitle'),
    tourDestination: document.getElementById('tourDestination'),
    phaseBadge: document.getElementById('phaseBadge'),
    provisionalMetaBadge: document.getElementById('provisionalMetaBadge'),
    cardDates: document.getElementById('cardDates'),
    tourDates: document.getElementById('tourDates'),
    cardDuration: document.getElementById('cardDuration'),
    tourDuration: document.getElementById('tourDuration'),
    cardMembers: document.getElementById('cardMembers'),
    tourMembers: document.getElementById('tourMembers'),
    cardHost: document.getElementById('cardHost'),
    tourHost: document.getElementById('tourHost'),
    cardEstimate: document.getElementById('cardEstimate'),
    tourTotalEst: document.getElementById('tourTotalEst'),
    tourPerPersonEst: document.getElementById('tourPerPersonEst'),
    tourQuickActions: document.getElementById('tourQuickActions'),
    callHostLink: document.getElementById('callHostLink'),
    openApkLink: document.getElementById('openApkLink'),
    expenseBreakdownSection: document.getElementById('expenseBreakdownSection'),
    expenseBadgeLabel: document.getElementById('expenseBadgeLabel'),
    barLodging: document.getElementById('barLodging'),
    barFood: document.getElementById('barFood'),
    barTravel: document.getElementById('barTravel'),
    barOther: document.getElementById('barOther'),
    pctLodging: document.getElementById('pctLodging'),
    amtLodging: document.getElementById('amtLodging'),
    pctFood: document.getElementById('pctFood'),
    amtFood: document.getElementById('amtFood'),
    pctTravel: document.getElementById('pctTravel'),
    amtTravel: document.getElementById('amtTravel'),
    pctOther: document.getElementById('pctOther'),
    amtOther: document.getElementById('amtOther'),
    onlineRidersBadge: document.getElementById('onlineRidersBadge'),
    onlineRidersDot: document.getElementById('onlineRidersDot'),
    onlineRidersText: document.getElementById('onlineRidersText'),
    radarIcon: document.getElementById('radarIcon'),
    pingCountChip: document.getElementById('pingCountChip'),
    updateTimer: document.getElementById('updateTimer'),
    latVal: document.getElementById('latVal'),
    lngVal: document.getElementById('lngVal'),
    hdgVal: document.getElementById('hdgVal'),
    accVal: document.getElementById('accVal'),
    spdVal: document.getElementById('spdVal'),
    fixVal: document.getElementById('fixVal'),
    logTicker: document.getElementById('logTicker'),
    logExpandBtn: document.getElementById('logExpandBtn'),
    logHistoryList: document.getElementById('logHistoryList'),
    wakeLockBadge: document.getElementById('wakeLockBadge'),
    toggleBtn: document.getElementById('toggleBtn'),
    btnIcon: document.getElementById('btnIcon'),
    btnText: document.getElementById('btnText'),
    mapContainer: document.getElementById('mapContainer'),
    mapStandbyOverlay: document.getElementById('mapStandbyOverlay'),
    fellowRidersBar: document.getElementById('fellowRidersBar'),
    mapZoomInBtn: document.getElementById('mapZoomInBtn'),
    mapZoomOutBtn: document.getElementById('mapZoomOutBtn'),
    recenterMapBtn: document.getElementById('recenterMapBtn'),
    openMapsLink: document.getElementById('openMapsLink'),
    copyCoordsBtn: document.getElementById('copyCoordsBtn'),
    copyCoordsLabel: document.getElementById('copyCoordsLabel'),
    customModal: document.getElementById('customModal'),
    modalTitle: document.getElementById('modalTitle'),
    modalDesc: document.getElementById('modalDesc'),
    modalCloseBtn: document.getElementById('modalCloseBtn')
};

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    }[ch]));
}

function getCanonicalRiderSlug(idOrKey) {
    return String(idOrKey || '').replace(/^member_/i, '').trim().toLowerCase();
}

/* ---------------- THEME MANAGEMENT ---------------- */

function applyTheme(preference) {
    state.themePreference = preference;
    const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    const isDark = preference === 'dark' || (preference === 'auto' && prefersDark);
    document.documentElement.classList.toggle('dark', isDark);

    const iconMap = {
        auto: 'fa-solid fa-circle-half-stroke text-xs',
        light: 'fa-solid fa-sun text-xs text-amber-500',
        dark: 'fa-solid fa-moon text-xs text-indigo-300'
    };
    const labelMap = {
        auto: 'Theme mode: Auto (following system)',
        light: 'Theme mode: Light (Daylight)',
        dark: 'Theme mode: Dark (Night Ride)'
    };

    if (elements.themeToggleIcon) {
        elements.themeToggleIcon.className = iconMap[preference] || iconMap.auto;
    }
    if (elements.themeToggleBtn) {
        elements.themeToggleBtn.setAttribute('aria-label', labelMap[preference] || labelMap.auto);
        elements.themeToggleBtn.title = `${labelMap[preference]} — click to switch`;
    }
}

function initThemeController() {
    let saved = 'auto';
    try {
        saved = localStorage.getItem(THEME_STORAGE_KEY) || 'auto';
    } catch {
        saved = 'auto';
    }
    if (!['auto', 'light', 'dark'].includes(saved)) saved = 'auto';
    applyTheme(saved);

    if (elements.themeToggleBtn) {
        elements.themeToggleBtn.addEventListener('click', () => {
            const order = ['auto', 'light', 'dark'];
            const next = order[(order.indexOf(state.themePreference) + 1) % order.length];
            try {
                localStorage.setItem(THEME_STORAGE_KEY, next);
            } catch {
                // Ignore restricted storage
            }
            applyTheme(next);
        });
    }

    if (window.matchMedia) {
        window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
            if (state.themePreference === 'auto') {
                applyTheme('auto');
            }
        });
    }
}

/* ---------------- URL PARAMETER PARSING ---------------- */

function getQueryParamCaseInsensitive(params, candidateKeys) {
    const lowerCandidates = candidateKeys.map(k => k.toLowerCase());
    for (const [key, value] of params.entries()) {
        if (lowerCandidates.includes(key.toLowerCase()) && value && value.trim() !== '') {
            return value.trim();
        }
    }
    return null;
}

async function parseUrlParameters() {
    const params = new URLSearchParams(window.location.search);

    const rawTourId = getQueryParamCaseInsensitive(params, ['tourid', 'tour_id', 'tour', 'tid', 't', 'id']);
    const rawMemberId = getQueryParamCaseInsensitive(params, ['memberid', 'member_id', 'mid', 'm']);
    const rawPhone = getQueryParamCaseInsensitive(params, ['phonenumber', 'phone_number', 'phone', 'mobile', 'contact', 'p']);
    const rawToken = getQueryParamCaseInsensitive(params, ['token', 'k', 'code']);

    state.tourId = rawTourId ? await decryptAuraToken(rawTourId) : null;
    state.memberIdParam = rawMemberId ? await decryptAuraToken(rawMemberId) : null;
    state.phone = rawPhone ? await decryptAuraToken(rawPhone) : null;
    state.tokenParam = rawToken ? await decryptAuraToken(rawToken) : null;
    state.memberNameParam = getQueryParamCaseInsensitive(params, ['name', 'membername', 'member_name']);
    state.customDbUrl = getQueryParamCaseInsensitive(params, ['db', 'database', 'rtdb']);

    state.urlTourParams = {
        flags: getQueryParamCaseInsensitive(params, ['flags', 'display', 'show']),
        title: getQueryParamCaseInsensitive(params, ['title', 'tourtitle']),
        dest: getQueryParamCaseInsensitive(params, ['dest', 'destination', 'location']),
        duration: getQueryParamCaseInsensitive(params, ['duration', 'dur']),
        start: getQueryParamCaseInsensitive(params, ['start', 'startdate']),
        end: getQueryParamCaseInsensitive(params, ['end', 'enddate']),
        host: getQueryParamCaseInsensitive(params, ['host', 'leader']),
        members: getQueryParamCaseInsensitive(params, ['members', 'pax', 'totalmembers']),
        est: getQueryParamCaseInsensitive(params, ['est', 'estimate', 'totalestimate']),
        pp: getQueryParamCaseInsensitive(params, ['pp', 'perperson']),
        exp: getQueryParamCaseInsensitive(params, ['exp', 'expenses', 'breakdown'])
    };
}

/* ---------------- TOUR DATA & DISPLAY LOGIC ---------------- */

function resolveDisplayVisibility(meta = {}) {
    const rawFlags = meta.webDisplayFlags || state.urlTourParams.flags;
    const opts = meta.webDisplayOptions;

    if (opts && typeof opts === 'object' && !state.urlTourParams.flags) {
        return {
            title: opts.showTourTitle !== false,
            duration: opts.showDuration !== false,
            dates: opts.showDates !== false,
            host: opts.showHost !== false,
            members: opts.showTotalMembers !== false,
            estimate: opts.showTotalEstimate !== false,
            expenses: opts.showExpenseBreakdown !== false
        };
    }

    if (rawFlags) {
        const lower = String(rawFlags).toLowerCase();
        if (lower === 'none') {
            return { title: false, duration: false, dates: false, host: false, members: false, estimate: false, expenses: false };
        }
        const tokens = lower.split(',').map(s => s.trim()).filter(Boolean);
        return {
            title: tokens.includes('title'),
            duration: tokens.includes('duration'),
            dates: tokens.includes('dates'),
            host: tokens.includes('host'),
            members: tokens.includes('members'),
            estimate: tokens.includes('estimate'),
            expenses: tokens.includes('expenses')
        };
    }

    return {
        title: true,
        duration: true,
        dates: true,
        host: true,
        members: true,
        estimate: Boolean(meta.totalEstimate > 0 || state.urlTourParams.est),
        expenses: Boolean(meta.lodgingPct > 0 || meta.foodPct > 0 || meta.travelPct > 0 || meta.otherPct > 0 || state.urlTourParams.exp)
    };
}

function formatINR(amount) {
    const num = Number(amount) || 0;
    return '₹' + Math.round(num).toLocaleString('en-IN');
}

function formatTourDates(startStr, endStr) {
    if (!startStr && !endStr) return 'Dates Flexible';
    const parse = (str) => {
        if (!str) return null;
        const d = new Date(str);
        return isNaN(d) ? null : d;
    };
    const s = parse(startStr);
    const e = parse(endStr);
    const opts = { day: 'numeric', month: 'short', year: 'numeric' };

    if (s && e) {
        return `${s.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} – ${e.toLocaleDateString('en-GB', opts)}`;
    }
    if (s) return `Departs ${s.toLocaleDateString('en-GB', opts)}`;
    return 'Active Schedule';
}

function evaluateTourPhase(startStr, endStr) {
    if (!startStr || !endStr) return { label: 'Active Expedition', color: 'indigo' };
    const now = new Date();
    const s = new Date(startStr);
    const e = new Date(endStr);
    e.setHours(23, 59, 59, 999);

    if (now < s) return { label: 'Upcoming Tour', color: 'sky' };
    if (now > e) return { label: 'Tour Completed', color: 'slate' };
    return { label: 'Live Expedition', color: 'emerald' };
}

function parseExpenseBreakdown(meta = {}) {
    const rawExp = state.urlTourParams.exp;
    if (rawExp) {
        const parts = rawExp.split(',');
        const parsePair = (str, defaultPct) => {
            if (!str) return { pct: defaultPct, amt: 0 };
            const [p, a] = str.split(':');
            return {
                pct: Math.max(0, Math.min(100, Number(p) || 0)),
                amt: Math.max(0, Number(a) || 0)
            };
        };
        return {
            lodging: parsePair(parts[0], 40),
            food: parsePair(parts[1], 20),
            travel: parsePair(parts[2], 30),
            other: parsePair(parts[3], 10)
        };
    }

    const hasCloudBreakdown =
        (meta.lodgingPct || 0) + (meta.foodPct || 0) + (meta.travelPct || 0) + (meta.otherPct || 0) > 0;

    if (hasCloudBreakdown) {
        return {
            lodging: { pct: Number(meta.lodgingPct || 0), amt: Number(meta.lodgingAmount || 0) },
            food: { pct: Number(meta.foodPct || 0), amt: Number(meta.foodAmount || 0) },
            travel: { pct: Number(meta.travelPct || 0), amt: Number(meta.travelAmount || 0) },
            other: { pct: Number(meta.otherPct || 0), amt: Number(meta.otherAmount || 0) }
        };
    }

    const total = Number(meta.totalEstimate || state.urlTourParams.est || 0);
    return {
        lodging: { pct: 40, amt: Math.round(total * 0.4) },
        food: { pct: 20, amt: Math.round(total * 0.2) },
        travel: { pct: 30, amt: Math.round(total * 0.3) },
        other: { pct: 10, amt: Math.round(total * 0.1) }
    };
}

function buildInitialMetaFromUrl() {
    const p = state.urlTourParams;
    let durationDays = 0;
    let durationNights = 0;
    if (p.duration) {
        const match = String(p.duration).match(/(\d+)\s*D[^\d]*(\d+)?\s*N?/i);
        if (match) {
            durationDays = Number(match[1] || 0);
            durationNights = Number(match[2] !== undefined ? match[2] : Math.max(0, durationDays - 1));
        }
    }

    let addedMembersCount = 0;
    let memberCapacity = 0;
    if (p.members) {
        const parts = String(p.members).split('/');
        addedMembersCount = Number(parts[0] || 0);
        memberCapacity = Number(parts[1] || addedMembersCount || 0);
    }

    return {
        title: p.title || `Aura Expedition #${state.tourId}`,
        destination: p.dest || 'Live Expedition Route',
        leaderName: p.host || 'Tour Leader',
        leaderContact: '',
        startDate: p.start || '',
        endDate: p.end || '',
        durationDays,
        durationNights,
        addedMembersCount,
        memberCapacity,
        totalEstimate: Number(p.est || 0),
        perPersonEstimate: Number(p.pp || 0),
        webDisplayFlags: p.flags || null,
        apkLink: '',
        isExpirationEnabled: false,
        expiresAt: 0
    };
}

function mergeCloudAndUrlMeta(cloudMeta, syncedFromCloud) {
    const urlMeta = buildInitialMetaFromUrl();
    if (!syncedFromCloud) return urlMeta;
    return {
        ...urlMeta,
        ...cloudMeta,
        title: (cloudMeta.title && !cloudMeta.title.startsWith('Aura Expedition #')) ? cloudMeta.title : urlMeta.title,
        destination: (cloudMeta.destination && cloudMeta.destination !== 'Live Expedition Route') ? cloudMeta.destination : urlMeta.destination,
        leaderName: (cloudMeta.leaderName && cloudMeta.leaderName !== 'Tour Leader') ? cloudMeta.leaderName : urlMeta.leaderName,
        startDate: cloudMeta.startDate || urlMeta.startDate,
        endDate: cloudMeta.endDate || urlMeta.endDate,
        durationDays: cloudMeta.durationDays || urlMeta.durationDays,
        durationNights: cloudMeta.durationNights || urlMeta.durationNights,
        addedMembersCount: cloudMeta.addedMembersCount || urlMeta.addedMembersCount,
        memberCapacity: cloudMeta.memberCapacity || urlMeta.memberCapacity,
        totalEstimate: cloudMeta.totalEstimate || urlMeta.totalEstimate,
        perPersonEstimate: cloudMeta.perPersonEstimate || urlMeta.perPersonEstimate,
        webDisplayFlags: state.urlTourParams.flags || cloudMeta.webDisplayFlags
    };
}

/* ---------------- MODAL, LOGS & SYNC INDICATORS ---------------- */

export function showModal(title, desc) {
    state.lastModalTrigger = document.activeElement;
    elements.modalTitle.textContent = title;
    elements.modalDesc.textContent = desc;
    elements.customModal.classList.remove('hidden');
    if (elements.modalCloseBtn) elements.modalCloseBtn.focus();
}

export function closeModal() {
    elements.customModal.classList.add('hidden');
    if (state.lastModalTrigger && typeof state.lastModalTrigger.focus === 'function') {
        state.lastModalTrigger.focus();
        state.lastModalTrigger = null;
    }
}
window.closeModal = closeModal;

function setLog(message) {
    if (elements.logTicker) {
        elements.logTicker.textContent = message;
    }
    const stamp = formatTime(Date.now());
    state.logHistory.unshift(`[${stamp}] ${message}`);
    if (state.logHistory.length > 15) state.logHistory.pop();

    if (elements.logHistoryList) {
        elements.logHistoryList.replaceChildren(
            ...state.logHistory.map((entry) => {
                const li = document.createElement('li');
                li.textContent = entry;
                return li;
            })
        );
    }
}

/**
 * Renders fatal error safely using DOM nodes (prevents HTML injection from URL query params)
 */
function displayFatalError(title, segments) {
    if (elements.skeletonLoader) elements.skeletonLoader.classList.add('hidden');
    if (elements.mainView) elements.mainView.classList.add('hidden');
    if (elements.syncStateChip) {
        elements.syncStateChip.classList.add('hidden');
        elements.syncStateChip.classList.remove('sm:inline-flex');
    }
    elements.errorCard.classList.remove('hidden');
    if (elements.errorTitle) elements.errorTitle.textContent = title;

    const nodes = [];
    for (const seg of segments) {
        if (typeof seg === 'string') {
            nodes.push(document.createTextNode(seg));
        } else if (seg && seg.code) {
            const codeEl = document.createElement('code');
            codeEl.className = 'px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-indigo-700 dark:text-indigo-300 font-mono text-[11px]';
            codeEl.textContent = seg.code;
            nodes.push(codeEl);
        }
    }
    elements.errorMessage.replaceChildren(...nodes);
}

function updateCloudSyncUI(status) {
    state.cloudSyncStatus = status;
    if (!elements.syncStateChip || !elements.syncStateIcon || !elements.syncStateText) return;

    if (status === 'syncing') {
        elements.syncStateChip.className = 'hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-700 border border-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700';
        elements.syncStateIcon.className = 'fa-solid fa-arrows-rotate fa-spin text-[10px]';
        elements.syncStateText.textContent = 'Syncing';
    } else if (status === 'synced') {
        elements.syncStateChip.className = 'hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800/70';
        elements.syncStateIcon.className = 'fa-solid fa-cloud-check text-[10px]';
        elements.syncStateText.textContent = 'Cloud Synced';
    } else {
        elements.syncStateChip.className = 'hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-800 border border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800/70';
        elements.syncStateIcon.className = 'fa-solid fa-cloud-slash text-[10px]';
        elements.syncStateText.textContent = 'Offline Preview';
    }
}

function updateStatusBadge(mode) {
    const cfg = STATUS_BADGE_STYLES[mode] || STATUS_BADGE_STYLES.idle;
    elements.statusBadge.className = cfg.badge;
    elements.statusDot.className = cfg.dot;
    elements.statusText.textContent = cfg.text;
}

function updateButtonUI(mode) {
    const iconEl = elements.btnIcon;
    const textEl = elements.btnText;
    if (mode === 'acquiring') {
        elements.toggleBtn.className = CTA_STYLES.acquiring;
        iconEl.className = 'fa-solid fa-circle-notch fa-spin text-xs';
        textEl.textContent = 'Acquiring GPS... (Tap to Cancel)';
    } else if (mode === 'live') {
        elements.toggleBtn.className = CTA_STYLES.live;
        iconEl.className = 'fa-solid fa-stop text-xs';
        textEl.textContent = 'Stop Sharing Telemetry';
    } else if (mode === 'confirmStop') {
        elements.toggleBtn.className = CTA_STYLES.confirmStop;
        iconEl.className = 'fa-solid fa-triangle-exclamation text-xs';
        textEl.textContent = 'Tap Again to Confirm Stop';
    } else {
        elements.toggleBtn.className = CTA_STYLES.idle;
        iconEl.className = 'fa-solid fa-play text-xs';
        textEl.textContent = 'Start Live Tracking';
    }
}

function setTourDetailsCollapsed(collapsed, isManual = false) {
    if (isManual) state.userToggledTourDetails = true;
    state.tourCollapsedMobile = collapsed;
    if (!elements.tourDetailsContent || !elements.tourCollapseBtn) return;

    if (collapsed) {
        elements.tourDetailsContent.classList.remove('flex');
        elements.tourDetailsContent.classList.add('hidden', 'lg:flex');
        elements.tourCollapseBtn.setAttribute('aria-expanded', 'false');
        elements.tourCollapseActionText.textContent = 'Show';
        elements.tourCollapseChevron.classList.add('rotate-180');
    } else {
        elements.tourDetailsContent.classList.remove('hidden', 'lg:flex');
        elements.tourDetailsContent.classList.add('flex');
        elements.tourCollapseBtn.setAttribute('aria-expanded', 'true');
        elements.tourCollapseActionText.textContent = 'Hide';
        elements.tourCollapseChevron.classList.remove('rotate-180');
    }
}

/* ---------------- RENDERING UI ---------------- */

function renderMemberBadge(matched) {
    if (!elements.memberVerificationBadge) return;
    if (matched.matchedFromCloud) {
        elements.memberVerificationBadge.className = 'inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300';
        elements.memberVerificationBadge.innerHTML = '<i class="fa-solid fa-shield-check text-[10px]" aria-hidden="true"></i><span>Cloud Verified Member</span>';
    } else if (state.cloudSyncStatus === 'syncing') {
        elements.memberVerificationBadge.className = 'inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600 dark:text-slate-300';
        elements.memberVerificationBadge.innerHTML = '<i class="fa-solid fa-circle-notch fa-spin text-[10px]" aria-hidden="true"></i><span>Verifying with tour roster...</span>';
    } else {
        elements.memberVerificationBadge.className = 'inline-flex items-center gap-1 text-[11px] font-semibold text-amber-700 dark:text-amber-300';
        elements.memberVerificationBadge.innerHTML = '<i class="fa-solid fa-link text-[10px]" aria-hidden="true"></i><span>URL Guest Identity</span>';
    }
}

function updateExpenseSegment(barEl, pctEl, amtEl, data, scaleDenom) {
    if (data.pct <= 0) {
        barEl.style.width = '0%';
        barEl.classList.add('hidden');
    } else {
        barEl.classList.remove('hidden');
        const normalizedPct = (data.pct / scaleDenom) * 100;
        barEl.style.width = `${normalizedPct.toFixed(2)}%`;
    }
    pctEl.textContent = `${data.pct}%`;
    amtEl.textContent = formatINR(data.amt);
}

function renderTourAndMemberUI(tourData, matched) {
    if (elements.skeletonLoader) elements.skeletonLoader.classList.add('hidden');
    if (elements.errorCard) elements.errorCard.classList.add('hidden');
    if (elements.mainView) elements.mainView.classList.remove('hidden');

    if (elements.tourIdChip && state.tourId) {
        elements.tourIdChip.textContent = `TOUR #${state.tourId}`;
    }

    const meta = tourData.meta;
    const visibility = resolveDisplayVisibility(meta);
    const activeRiders = extractUniqueOnlineRiders(tourData.liveLocations || {});
    state.liveLocations = tourData.liveLocations || {};

    // 1. Member Identity Card
    elements.welcomeMember.textContent = `Welcome, ${matched.memberName}`;
    renderMemberBadge(matched);

    const rawContact = matched.contact || state.phone || '';
    const displayId = (matched.rawMemberId || matched.memberId || '').replace(/^member_/i, '');
    if (rawContact) {
        elements.memberIdIcon.className = 'fa-solid fa-phone text-[10px] text-slate-500 dark:text-slate-400';
        elements.memberPhoneMasked.textContent = maskPhoneNumber(rawContact);
    } else {
        elements.memberIdIcon.className = 'fa-solid fa-id-badge text-[10px] text-slate-500 dark:text-slate-400';
        elements.memberPhoneMasked.textContent = `ID #${displayId || matched.memberId}`;
    }

    // 2. Online Riders Count Badge (emerald only when > 0, neutral slate otherwise)
    const totalOnline = Math.max(activeRiders.length, tourData.activeRidersCount || 0);
    if (totalOnline > 0) {
        elements.onlineRidersBadge.className = 'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800/70';
        elements.onlineRidersDot.className = 'w-1.5 h-1.5 rounded-full bg-emerald-500 live-pulse-emerald';
        elements.onlineRidersText.textContent = `${totalOnline} ${totalOnline === 1 ? 'Rider' : 'Riders'} Online`;
    } else {
        elements.onlineRidersBadge.className = 'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 text-slate-700 border border-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700';
        elements.onlineRidersDot.className = 'w-1.5 h-1.5 rounded-full bg-slate-400';
        elements.onlineRidersText.textContent = '0 Riders Online';
    }

    // 3. Tour Title & Route Header Block
    const resolvedTitle = meta.title || `Aura Expedition #${state.tourId}`;
    if (elements.tourCollapseTitle) {
        elements.tourCollapseTitle.textContent = resolvedTitle;
    }

    if (visibility.title) {
        elements.tourTitleBlock.classList.remove('hidden');
        elements.tourTitle.textContent = resolvedTitle;
        elements.tourDestination.textContent = meta.destination || 'Live Expedition Route';

        const phase = evaluateTourPhase(meta.startDate, meta.endDate);
        elements.phaseBadge.textContent = phase.label;
        elements.phaseBadge.className = PHASE_STYLES[phase.color] || PHASE_STYLES.indigo;

        if (state.cloudSyncStatus === 'offline') {
            elements.provisionalMetaBadge.classList.remove('hidden');
            elements.provisionalMetaBadge.classList.add('inline-flex');
        } else {
            elements.provisionalMetaBadge.classList.add('hidden');
            elements.provisionalMetaBadge.classList.remove('inline-flex');
        }
    } else {
        elements.tourTitleBlock.classList.add('hidden');
    }

    // 4. Stat Cards (Single duration display — no duplicate pill)
    const days = meta.durationDays || 0;
    const nights = meta.durationNights !== undefined ? meta.durationNights : Math.max(0, days - 1);
    const durationLabel = state.urlTourParams.duration
        ? state.urlTourParams.duration.replace('/', ' • ')
        : (days > 0 ? `${days} ${days === 1 ? 'Day' : 'Days'} • ${nights} ${nights === 1 ? 'Night' : 'Nights'}` : 'Flexible Duration');

    elements.cardDuration.classList.toggle('hidden', !visibility.duration);
    if (visibility.duration) elements.tourDuration.textContent = durationLabel;

    elements.cardDates.classList.toggle('hidden', !visibility.dates);
    if (visibility.dates) elements.tourDates.textContent = formatTourDates(meta.startDate, meta.endDate);

    elements.cardMembers.classList.toggle('hidden', !visibility.members);
    if (visibility.members) {
        const added = meta.addedMembersCount || 0;
        const cap = meta.memberCapacity || added;
        if (added === 0 && cap === 0) {
            elements.tourMembers.textContent = state.cloudSyncStatus === 'syncing' ? 'Checking roster...' : 'Open Roster';
        } else {
            elements.tourMembers.textContent = added === cap
                ? `${cap} ${cap === 1 ? 'Rider' : 'Riders'} (PAX)`
                : `${added} of ${cap} Riders`;
        }
    }

    elements.cardHost.classList.toggle('hidden', !visibility.host);
    if (visibility.host) elements.tourHost.textContent = meta.leaderName || 'Tour Leader';

    // Balance odd number of visible 1-col metric cards so none leave an orphan blank slot
    const pairedCards = [elements.cardDates, elements.cardDuration, elements.cardMembers, elements.cardHost];
    pairedCards.forEach(c => c.classList.remove('col-span-2'));
    const visiblePaired = pairedCards.filter(c => !c.classList.contains('hidden'));
    if (visiblePaired.length % 2 === 1) {
        visiblePaired[visiblePaired.length - 1].classList.add('col-span-2');
    }

    elements.cardEstimate.classList.toggle('hidden', !visibility.estimate);
    if (visibility.estimate) {
        const totalEst = Number(meta.totalEstimate || state.urlTourParams.est || 0);
        const ppEst = Number(meta.perPersonEstimate || state.urlTourParams.pp || 0);
        elements.tourTotalEst.textContent = totalEst > 0 ? formatINR(totalEst) : 'Budget Flexible';
        elements.tourPerPersonEst.textContent = ppEst > 0 ? `${formatINR(ppEst)} / PAX` : 'Shared Split';
    }

    // Host Contact & Aura App Quick Actions
    const cleanHostDigits = meta.leaderContact ? String(meta.leaderContact).replace(/[^+\d]/g, '') : '';
    const hasHostCall = cleanHostDigits.length >= 6;
    const hasApk = typeof meta.apkLink === 'string' && /^https?:\/\//i.test(meta.apkLink.trim());
    if (hasHostCall) {
        elements.callHostLink.href = `tel:${cleanHostDigits}`;
        elements.callHostLink.classList.remove('hidden');
        elements.callHostLink.classList.add('inline-flex');
    } else {
        elements.callHostLink.classList.add('hidden');
        elements.callHostLink.classList.remove('inline-flex');
    }
    if (hasApk) {
        elements.openApkLink.href = meta.apkLink.trim();
        elements.openApkLink.classList.remove('hidden');
        elements.openApkLink.classList.add('inline-flex');
    } else {
        elements.openApkLink.classList.add('hidden');
        elements.openApkLink.classList.remove('inline-flex');
    }
    elements.tourQuickActions.classList.toggle('hidden', !hasHostCall && !hasApk);

    const anyStatCardVisible =
        visibility.dates || visibility.duration || visibility.members || visibility.host || visibility.estimate;
    elements.dynamicStatsGrid.classList.toggle('hidden', !anyStatCardVisible);
    const showTourCard = visibility.title || anyStatCardVisible || hasHostCall || hasApk;
    elements.tourSummarySection.classList.toggle('hidden', !showTourCard);

    // 5. Category-Wise Expense Breakdown
    if (visibility.expenses) {
        elements.expenseBreakdownSection.classList.remove('hidden');
        const exp = parseExpenseBreakdown(meta);
        const totalPct = exp.lodging.pct + exp.food.pct + exp.travel.pct + exp.other.pct;
        const scaleDenom = Math.max(100, totalPct);

        updateExpenseSegment(elements.barLodging, elements.pctLodging, elements.amtLodging, exp.lodging, scaleDenom);
        updateExpenseSegment(elements.barFood, elements.pctFood, elements.amtFood, exp.food, scaleDenom);
        updateExpenseSegment(elements.barTravel, elements.pctTravel, elements.amtTravel, exp.travel, scaleDenom);
        updateExpenseSegment(elements.barOther, elements.pctOther, elements.amtOther, exp.other, scaleDenom);

        const sumAmt = exp.lodging.amt + exp.food.amt + exp.travel.amt + exp.other.amt;
        if (elements.expenseBadgeLabel) {
            elements.expenseBadgeLabel.textContent = sumAmt > 0 ? formatINR(sumAmt) : '100% Split';
        }
    } else {
        elements.expenseBreakdownSection.classList.add('hidden');
    }

    elements.tourDetailsWrapper.classList.toggle('hidden', !showTourCard && !visibility.expenses);

    // 6. Ensure Map Is Initialized & Synced With Fellow Online Riders
    ensureMapInitialized();
    updateFellowRidersOnMap(activeRiders);
}

/* ---------------- EXPEDITION MAP & FELLOW RIDERS ---------------- */

function extractUniqueOnlineRiders(liveLocations) {
    if (!liveLocations || typeof liveLocations !== 'object') return [];
    const bySlug = new Map();

    for (const [key, entry] of Object.entries(liveLocations)) {
        if (!entry || entry.is_online !== true) continue;
        const lat = Number(entry.latitude);
        const lng = Number(entry.longitude);
        if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) continue;

        const slug = getCanonicalRiderSlug(entry.member_id || key);
        if (!slug) continue;

        const existing = bySlug.get(slug);
        if (!existing || Number(entry.timestamp || 0) >= Number(existing.timestamp || 0)) {
            bySlug.set(slug, {
                slug,
                memberName: entry.member_name || `Rider #${slug}`,
                latitude: lat,
                longitude: lng,
                speedKmh: Number(entry.speed_kmh || 0),
                timestamp: Number(entry.timestamp || 0)
            });
        }
    }
    return Array.from(bySlug.values());
}

function ensureMapInitialized() {
    if (typeof L === 'undefined' || state.map) return;

    state.map = L.map('miniMap', {
        zoomControl: false,
        attributionControl: true
    }).setView([20.5937, 78.9629], 4);

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '© OpenStreetMap'
    }).addTo(state.map);

    state.map.on('dragstart', () => {
        if (!state.isProgrammaticMapMove) {
            state.userPannedMap = true;
            updateRecenterButtonVisibility();
        }
    });

    if (typeof ResizeObserver !== 'undefined' && elements.mapContainer) {
        state.mapResizeObserver = new ResizeObserver(() => {
            if (state.map) state.map.invalidateSize({ animate: false });
        });
        state.mapResizeObserver.observe(elements.mapContainer);
    }

    setTimeout(() => {
        if (state.map) state.map.invalidateSize({ animate: false });
    }, 150);
}

function updateRecenterButtonVisibility() {
    if (!elements.recenterMapBtn) return;
    const shouldShow = Boolean(state.currentCoords && state.userPannedMap);
    elements.recenterMapBtn.classList.toggle('hidden', !shouldShow);
    elements.recenterMapBtn.classList.toggle('inline-flex', shouldShow);
}

function updateStandbyOverlay(fellowCount) {
    if (!elements.mapStandbyOverlay) return;
    const hasAnyPins = Boolean(state.currentCoords) || fellowCount > 0;
    elements.mapStandbyOverlay.classList.toggle('hidden', hasAnyPins);
}

function buildSelfPinIcon(headingDeg) {
    const hasHeading = typeof headingDeg === 'number' && !isNaN(headingDeg) && headingDeg >= 0;
    const arrowStyle = hasHeading ? `style="transform: translateX(-50%) rotate(${Math.round(headingDeg)}deg);"` : '';
    const arrowMarkup = hasHeading ? `<div class="aura-self-heading" ${arrowStyle}></div>` : '';
    return L.divIcon({
        className: 'custom-self-pin',
        html: `<div class="aura-self-pin"><div class="aura-self-pin-pulse"></div>${arrowMarkup}<div class="aura-self-pin-core"></div></div>`,
        iconSize: [24, 24],
        iconAnchor: [12, 12]
    });
}

function updateFellowRidersOnMap(riders) {
    if (!state.map) return;
    const selfSlug = state.matchedMember ? getCanonicalRiderSlug(state.matchedMember.memberId) : null;
    const fellows = riders.filter(r => !selfSlug || r.slug !== selfSlug);
    const activeSlugs = new Set(fellows.map(r => r.slug));

    // Remove offline peer markers
    for (const [slug, marker] of state.peerMarkers.entries()) {
        if (!activeSlugs.has(slug)) {
            state.map.removeLayer(marker);
            state.peerMarkers.delete(slug);
        }
    }

    // Add or update peer markers
    for (const rider of fellows) {
        const initial = escapeHtml((rider.memberName || 'R').trim().charAt(0).toUpperCase());
        const speedLabel = `${rider.speedKmh.toFixed(0)} km/h`;
        const tooltipHtml = `${escapeHtml(rider.memberName)} • ${speedLabel}`;

        let marker = state.peerMarkers.get(rider.slug);
        if (!marker) {
            const icon = L.divIcon({
                className: 'custom-peer-pin',
                html: `<div class="aura-peer-pin">${initial}</div>`,
                iconSize: [26, 26],
                iconAnchor: [13, 13]
            });
            marker = L.marker([rider.latitude, rider.longitude], { icon }).addTo(state.map);
            marker.bindTooltip(tooltipHtml, {
                direction: 'top',
                offset: [0, -14],
                className: 'aura-map-tooltip'
            });
            state.peerMarkers.set(rider.slug, marker);
        } else {
            marker.setLatLng([rider.latitude, rider.longitude]);
            marker.setTooltipContent(tooltipHtml);
        }
    }

    // Render quick chips for fellow online riders
    if (elements.fellowRidersBar) {
        if (fellows.length === 0) {
            elements.fellowRidersBar.classList.remove('flex');
            elements.fellowRidersBar.classList.add('hidden');
            elements.fellowRidersBar.replaceChildren();
        } else {
            elements.fellowRidersBar.classList.remove('hidden');
            elements.fellowRidersBar.classList.add('flex');
            const chips = fellows.map((rider) => {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 dark:bg-emerald-950/60 dark:hover:bg-emerald-900/60 dark:text-emerald-200 dark:border-emerald-800/70 shrink-0 transition select-none';
                btn.innerHTML = `<span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span><span>${escapeHtml(rider.memberName)}</span><span class="font-mono opacity-80">${rider.speedKmh.toFixed(0)} km/h</span>`;
                btn.addEventListener('click', () => {
                    if (!state.map) return;
                    state.userPannedMap = true;
                    updateRecenterButtonVisibility();
                    state.isProgrammaticMapMove = true;
                    state.map.flyTo([rider.latitude, rider.longitude], 15, { duration: 0.6 });
                    setTimeout(() => { state.isProgrammaticMapMove = false; }, 650);
                });
                return btn;
            });
            elements.fellowRidersBar.replaceChildren(...chips);
        }
    }

    // Auto-fit map bounds to active riders once on standby before self fix arrives
    if (!state.currentCoords && !state.initialBoundsFitted && !state.userPannedMap && fellows.length > 0) {
        state.initialBoundsFitted = true;
        state.isProgrammaticMapMove = true;
        if (fellows.length === 1) {
            state.map.setView([fellows[0].latitude, fellows[0].longitude], 14);
        } else {
            const bounds = L.latLngBounds(fellows.map(r => [r.latitude, r.longitude]));
            state.map.fitBounds(bounds, { padding: [36, 36], maxZoom: 15 });
        }
        state.isProgrammaticMapMove = false;
    }

    updateStandbyOverlay(fellows.length);
}

function updateSelfOnMap(lat, lng, accuracy, headingDeg) {
    ensureMapInitialized();
    if (!state.map) return;

    const icon = buildSelfPinIcon(headingDeg);
    if (!state.mapMarker) {
        state.mapMarker = L.marker([lat, lng], { icon, zIndexOffset: 500 }).addTo(state.map);
        state.mapMarker.bindTooltip('You (Live)', {
            direction: 'top',
            offset: [0, -14],
            className: 'aura-map-tooltip'
        });
        state.accuracyCircle = L.circle([lat, lng], {
            radius: accuracy || 20,
            color: '#4F46E5',
            fillColor: '#818CF8',
            fillOpacity: 0.14,
            weight: 1.5
        }).addTo(state.map);

        state.isProgrammaticMapMove = true;
        state.map.setView([lat, lng], 16);
        state.isProgrammaticMapMove = false;
    } else {
        state.mapMarker.setLatLng([lat, lng]);
        state.mapMarker.setIcon(icon);
        state.accuracyCircle.setLatLng([lat, lng]);
        state.accuracyCircle.setRadius(accuracy || 20);

        if (!state.userPannedMap) {
            state.isProgrammaticMapMove = true;
            state.map.setView([lat, lng], Math.max(state.map.getZoom(), 15));
            state.isProgrammaticMapMove = false;
        }
    }

    updateStandbyOverlay(state.peerMarkers.size);
    updateRecenterButtonVisibility();
}

function removeSelfFromMap() {
    if (!state.map) return;
    if (state.mapMarker) {
        state.map.removeLayer(state.mapMarker);
        state.mapMarker = null;
    }
    if (state.accuracyCircle) {
        state.map.removeLayer(state.accuracyCircle);
        state.accuracyCircle = null;
    }
    state.userPannedMap = false;
    updateRecenterButtonVisibility();
    updateStandbyOverlay(state.peerMarkers.size);
}

/* ---------------- LIVE TELEMETRY CONTROLLER ---------------- */

function updateBatteryUI(level) {
    if (!elements.batteryChip || typeof level !== 'number') return;
    elements.batteryChip.classList.remove('hidden');
    elements.batteryChip.classList.add('inline-flex');
    elements.batteryText.textContent = `${level}%`;
    if (level <= 20) {
        elements.batteryChip.className = 'inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-mono font-semibold bg-amber-50 text-amber-800 border border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800/70';
        elements.batteryIcon.className = 'fa-solid fa-battery-quarter text-[10px] text-amber-600 dark:text-amber-400';
    } else {
        elements.batteryChip.className = 'inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-mono font-semibold bg-slate-100 text-slate-700 border border-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700';
        elements.batteryIcon.className = 'fa-solid fa-battery-three-quarters text-[10px] text-emerald-600 dark:text-emerald-400';
    }
}

function setCoordActionsEnabled(enabled, lat, lng) {
    if (enabled && typeof lat === 'number' && typeof lng === 'number') {
        elements.copyCoordsBtn.disabled = false;
        elements.openMapsLink.href = `https://www.google.com/maps?q=${lat},${lng}`;
        elements.openMapsLink.classList.remove('pointer-events-none', 'opacity-50');
        elements.openMapsLink.setAttribute('aria-disabled', 'false');
    } else {
        elements.copyCoordsBtn.disabled = true;
        elements.openMapsLink.href = '#';
        elements.openMapsLink.classList.add('pointer-events-none', 'opacity-50');
        elements.openMapsLink.setAttribute('aria-disabled', 'true');
    }
}

function clearStopConfirmation() {
    state.confirmingStop = false;
    if (state.stopConfirmTimer) {
        clearTimeout(state.stopConfirmTimer);
        state.stopConfirmTimer = null;
    }
}

function toggleLiveTracking() {
    if (state.trackingStatus === 'idle') {
        startLiveTracking();
        return;
    }
    if (state.trackingStatus === 'acquiring') {
        stopLiveTracking({ userCancelled: true });
        return;
    }
    if (state.trackingStatus === 'live') {
        if (!state.confirmingStop) {
            state.confirmingStop = true;
            updateButtonUI('confirmStop');
            state.stopConfirmTimer = setTimeout(() => {
                state.confirmingStop = false;
                if (state.trackingStatus === 'live') {
                    updateButtonUI('live');
                }
            }, 3500);
        } else {
            clearStopConfirmation();
            stopLiveTracking();
        }
    }
}

async function startLiveTracking() {
    if (!navigator.geolocation) {
        showModal('GPS Not Supported', 'Geolocation is not supported by your browser.');
        return;
    }

    state.trackingStatus = 'acquiring';
    state.usingLowAccuracyFallback = false;
    state.userPannedMap = false;
    state.pingCount = 0;

    setLog('Requesting device GPS permission...');
    updateStatusBadge('acquiring');
    updateButtonUI('acquiring');
    elements.radarIcon.className = 'w-3.5 h-3.5 rounded-full bg-indigo-100 dark:bg-indigo-950/70 flex items-center justify-center radar-active-light';
    elements.fixVal.textContent = 'Searching...';
    elements.fixVal.className = 'text-lg sm:text-xl font-mono font-extrabold text-amber-600 dark:text-amber-400 mt-0.5';

    // Auto-collapse static tour details on mobile so live map & controls fit in one screen
    if (window.innerWidth < 1024 && !state.userToggledTourDetails) {
        setTourDetailsCollapsed(true, false);
    }

    const wakeOk = await state.wakeLock.acquire();
    if (elements.wakeLockBadge) {
        elements.wakeLockBadge.classList.toggle('hidden', !wakeOk);
        elements.wakeLockBadge.classList.toggle('inline-flex', wakeOk);
    }

    state.currentBattery = await getBatteryLevel();
    updateBatteryUI(state.currentBattery);

    const handlePositionUpdate = async (position) => {
        if (state.trackingStatus === 'idle') return;
        state.trackingStatus = 'live';
        state.isTracking = true;

        const coords = position.coords;
        state.currentCoords = coords;
        const timestamp = formatTime(position.timestamp);

        const formatted = formatCoordinates(coords.latitude, coords.longitude);
        elements.latVal.textContent = formatted.latStr;
        elements.lngVal.textContent = formatted.lngStr;
        elements.hdgVal.textContent = formatHeading(coords.heading);
        elements.accVal.textContent = `±${Math.round(coords.accuracy)} m`;
        elements.spdVal.textContent = formatSpeed(coords.speed);
        elements.updateTimer.textContent = timestamp;

        const fix = evaluateAccuracy(coords.accuracy);
        elements.fixVal.textContent = fix.label;
        elements.fixVal.className = `text-lg sm:text-xl font-mono font-extrabold ${fix.className} mt-0.5`;

        setCoordActionsEnabled(true, coords.latitude, coords.longitude);
        updateSelfOnMap(coords.latitude, coords.longitude, coords.accuracy, coords.heading);
        updateStatusBadge('live');
        if (!state.confirmingStop) {
            updateButtonUI('live');
        }

        if (state.throttler.shouldSend(coords)) {
            try {
                await writeLivePosition(
                    state.tourId,
                    state.matchedMember.memberId,
                    state.matchedMember.memberName,
                    coords,
                    state.currentBattery ?? 100,
                    maskPhoneNumber(state.matchedMember.contact || state.phone)
                );
                state.throttler.recordSent(coords);
                state.pingCount += 1;
                if (elements.pingCountChip) {
                    elements.pingCountChip.classList.remove('hidden');
                    elements.pingCountChip.textContent = `${state.pingCount} ${state.pingCount === 1 ? 'ping' : 'pings'}`;
                }
                setLog(`Broadcast #${state.pingCount} at ${timestamp} (±${Math.round(coords.accuracy)}m)`);
            } catch {
                setLog(`GPS fix active at ${timestamp} (waiting for network sync)`);
            }
        } else {
            setLog(`GPS fix updated at ${timestamp} (±${Math.round(coords.accuracy)}m)`);
        }
    };

    const startWatcher = (geoOptions) => {
        if (state.watchId !== null) {
            navigator.geolocation.clearWatch(state.watchId);
        }
        state.watchId = navigator.geolocation.watchPosition(
            handlePositionUpdate,
            (error) => {
                if (error.code === error.TIMEOUT && !state.usingLowAccuracyFallback) {
                    state.usingLowAccuracyFallback = true;
                    setLog('High-accuracy GPS timed out; switching to network/WiFi positioning...');
                    startWatcher({ enableHighAccuracy: false, maximumAge: 15000, timeout: 20000 });
                    return;
                }
                let userMessage = 'Unable to acquire GPS fix.';
                if (error.code === error.PERMISSION_DENIED) {
                    userMessage = 'Location permission was denied. On iOS: Settings > Safari > Location > Allow. On Android: tap lock icon in address bar > Permissions > Location.';
                } else if (error.code === error.POSITION_UNAVAILABLE) {
                    userMessage = 'GPS hardware unavailable. Ensure Location Services are turned on.';
                } else if (error.code === error.TIMEOUT) {
                    userMessage = 'Location request timed out. Move to an open sky view and retry.';
                }
                showModal('Location Notice', userMessage);
                stopLiveTracking();
            },
            geoOptions
        );
    };

    navigator.geolocation.getCurrentPosition(
        handlePositionUpdate,
        () => { /* Watch fallback handles retries */ },
        { enableHighAccuracy: true, timeout: 6000, maximumAge: 0 }
    );

    startWatcher({ enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 });
}

async function stopLiveTracking({ userCancelled = false } = {}) {
    clearStopConfirmation();
    if (state.watchId !== null) {
        navigator.geolocation.clearWatch(state.watchId);
        state.watchId = null;
    }

    const wasLive = state.trackingStatus === 'live';
    state.trackingStatus = 'idle';
    state.isTracking = false;
    state.usingLowAccuracyFallback = false;
    state.currentCoords = null;
    state.wakeLock.release();
    state.throttler.reset();

    if (elements.wakeLockBadge) {
        elements.wakeLockBadge.classList.add('hidden');
        elements.wakeLockBadge.classList.remove('inline-flex');
    }

    if (wasLive && state.tourId && state.matchedMember) {
        await markMemberOffline(state.tourId, state.matchedMember.memberId);
    }

    updateStatusBadge('idle');
    updateButtonUI('idle');
    elements.radarIcon.className = 'w-3.5 h-3.5 rounded-full bg-slate-200 dark:bg-slate-700 flex items-center justify-center';
    elements.spdVal.textContent = '-- km/h';
    elements.accVal.textContent = '-- m';
    elements.fixVal.textContent = 'Standby';
    elements.fixVal.className = 'text-lg sm:text-xl font-mono font-extrabold text-slate-600 dark:text-slate-300 mt-0.5';
    elements.latVal.textContent = '--.----°';
    elements.lngVal.textContent = '--.----°';
    elements.hdgVal.textContent = '--°';
    elements.updateTimer.textContent = '--:--:--';
    if (elements.pingCountChip) elements.pingCountChip.classList.add('hidden');

    setCoordActionsEnabled(false);
    removeSelfFromMap();
    setLog(userCancelled ? 'GPS acquisition cancelled.' : 'Live telemetry broadcast stopped.');
}

async function copyCoordinatesToClipboard() {
    if (!state.currentCoords) return;
    const text = `${state.currentCoords.latitude.toFixed(6)}, ${state.currentCoords.longitude.toFixed(6)}`;
    let copied = false;

    try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(text);
            copied = true;
        }
    } catch {
        copied = false;
    }

    if (!copied) {
        try {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.setAttribute('readonly', '');
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            copied = document.execCommand('copy');
            document.body.removeChild(ta);
        } catch {
            copied = false;
        }
    }

    if (elements.copyCoordsLabel) {
        elements.copyCoordsLabel.textContent = copied ? 'Copied!' : 'Copy failed';
        if (state.copyResetTimer) clearTimeout(state.copyResetTimer);
        state.copyResetTimer = setTimeout(() => {
            elements.copyCoordsLabel.textContent = 'Copy Coords';
        }, 2000);
    }
    if (copied) {
        setLog(`Copied coordinates (${text}) to clipboard.`);
    }
}

/* ---------------- INITIALIZATION & EVENT WIRING ---------------- */

function bindUIEvents() {
    elements.toggleBtn.addEventListener('click', toggleLiveTracking);
    elements.copyCoordsBtn.addEventListener('click', copyCoordinatesToClipboard);

    if (elements.retryBtn) {
        elements.retryBtn.addEventListener('click', () => window.location.reload());
    }

    if (elements.tourCollapseBtn) {
        elements.tourCollapseBtn.addEventListener('click', () => {
            setTourDetailsCollapsed(!state.tourCollapsedMobile, true);
        });
    }

    if (elements.logExpandBtn && elements.logHistoryList) {
        elements.logExpandBtn.addEventListener('click', () => {
            const willOpen = elements.logHistoryList.classList.contains('hidden');
            elements.logHistoryList.classList.toggle('hidden', !willOpen);
            elements.logExpandBtn.setAttribute('aria-expanded', String(willOpen));
            elements.logExpandBtn.textContent = willOpen ? 'Hide' : 'History';
        });
    }

    if (elements.mapZoomInBtn) {
        elements.mapZoomInBtn.addEventListener('click', () => {
            if (!state.map) return;
            state.isProgrammaticMapMove = true;
            state.map.zoomIn();
            setTimeout(() => { state.isProgrammaticMapMove = false; }, 250);
        });
    }

    if (elements.mapZoomOutBtn) {
        elements.mapZoomOutBtn.addEventListener('click', () => {
            if (!state.map) return;
            state.isProgrammaticMapMove = true;
            state.map.zoomOut();
            setTimeout(() => { state.isProgrammaticMapMove = false; }, 250);
        });
    }

    if (elements.recenterMapBtn) {
        elements.recenterMapBtn.addEventListener('click', () => {
            if (!state.map || !state.currentCoords) return;
            state.userPannedMap = false;
            updateRecenterButtonVisibility();
            state.isProgrammaticMapMove = true;
            state.map.flyTo([state.currentCoords.latitude, state.currentCoords.longitude], 16, { duration: 0.5 });
            setTimeout(() => { state.isProgrammaticMapMove = false; }, 550);
        });
    }

    if (elements.modalCloseBtn) {
        elements.modalCloseBtn.addEventListener('click', closeModal);
    }

    if (elements.customModal) {
        elements.customModal.addEventListener('click', (e) => {
            if (e.target === elements.customModal || e.target === elements.customModal.firstElementChild) {
                closeModal();
            }
        });
    }

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && elements.customModal && !elements.customModal.classList.contains('hidden')) {
            closeModal();
        }
    });
}

async function initApp() {
    initThemeController();
    bindUIEvents();
    await parseUrlParameters();

    if (!state.tourId) {
        displayFatalError('Incomplete Link', [
            'Missing ',
            { code: 'tourid' },
            ' parameter in URL. Example: ',
            { code: '?tourid=6&memberid=1' },
            ' or ',
            { code: '?tourid=6&phonenumber=9876543210' },
            '.'
        ]);
        return;
    }

    if (!state.memberIdParam && !state.phone && !state.tokenParam) {
        displayFatalError('Missing Member Identifier', [
            'Please include ',
            { code: 'memberid' },
            ' or ',
            { code: 'phonenumber' },
            ' in the URL query string (e.g. ',
            { code: `?tourid=${state.tourId}&memberid=1` },
            ' or ',
            { code: `?tourid=${state.tourId}&phonenumber=9876543210` },
            ').'
        ]);
        return;
    }

    updateCloudSyncUI('syncing');

    let initialMember = null;
    try {
        await initFirebaseService(state.customDbUrl);
        const directMember = await fetchMemberById(state.tourId, state.memberIdParam, state.phone);
        if (directMember) initialMember = directMember;
    } catch {
        // Fallback to offline provisional member
    }

    if (!initialMember) {
        initialMember = findMatchingMember(
            {},
            state.phone,
            state.memberIdParam,
            state.tokenParam,
            state.memberNameParam
        );
    }

    state.matchedMember = initialMember;
    state.tourMeta = buildInitialMetaFromUrl();

    renderTourAndMemberUI({ meta: state.tourMeta, activeRidersCount: 0, liveLocations: {} }, initialMember);
    setLog(`Ready as ${initialMember.memberName}. Tap Start Live Tracking to broadcast GPS.`);

    try {
        const tourData = await fetchTourData(state.tourId);
        updateCloudSyncUI(tourData.syncedFromCloud ? 'synced' : 'offline');
        state.tourMeta = mergeCloudAndUrlMeta(tourData.meta, tourData.syncedFromCloud);

        if (state.tourMeta.isExpirationEnabled && state.tourMeta.expiresAt > 0 && Date.now() > state.tourMeta.expiresAt) {
            displayFatalError('Tracking Link Expired', [
                'This tour tracking link has passed its active expiration window. Ask the tour host to extend or refresh the link in Tour Sharing Hub.'
            ]);
            return;
        }

        const matched = findMatchingMember(
            tourData.members,
            state.phone,
            state.memberIdParam,
            state.tokenParam,
            state.memberNameParam
        );

        if (matched && matched.isActive === false) {
            displayFatalError('Account Inactive', [
                'Your member entry has been marked inactive for this tour.'
            ]);
            return;
        }

        if (matched) state.matchedMember = matched;

        renderTourAndMemberUI({ ...tourData, meta: state.tourMeta }, state.matchedMember);
        recordMemberLinkOpened(state.tourId, state.matchedMember);

        if (state.trackingStatus === 'idle') {
            const modeMsg = tourData.syncedFromCloud ? 'Connected' : 'Ready (offline preview)';
            setLog(`${modeMsg} as ${state.matchedMember.memberName}. Tap Start Live Tracking to broadcast GPS.`);
        }
    } catch {
        updateCloudSyncUI('offline');
        renderTourAndMemberUI({ meta: state.tourMeta, activeRidersCount: 0, liveLocations: {} }, state.matchedMember);
    }

    // Periodically refresh fellow online riders on map while tab is visible
    setInterval(async () => {
        if (document.visibilityState !== 'visible' || !state.tourId) return;
        try {
            const refreshed = await fetchTourData(state.tourId);
            if (refreshed && refreshed.syncedFromCloud) {
                state.tourMeta = mergeCloudAndUrlMeta(refreshed.meta, true);
                renderTourAndMemberUI({ ...refreshed, meta: state.tourMeta }, state.matchedMember);
            }
        } catch {
            // Keep current map markers intact on transient polling failure
        }
    }, 20000);

    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && state.isTracking) {
            state.wakeLock.acquire();
        }
    });

    window.addEventListener('pagehide', () => {
        if (state.isTracking && state.tourId && state.matchedMember) {
            markMemberOffline(state.tourId, state.matchedMember.memberId);
        }
    });
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initApp);
} else {
    initApp();
}
