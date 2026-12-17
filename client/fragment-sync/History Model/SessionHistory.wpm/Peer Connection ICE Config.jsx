// Merges the meeting's STUN/TURN servers into webstrate.config.peerConnectionConfig.
// See README.md in this package for the full behavior.

import { triggerGlobalEvent, subscribeGlobalEvent } from '#CoreHelpers .global-events';

const SESSION_HISTORY_LOCAL_CHANGE_EVENT = 'stund-history-local-change';
const APPLY_MARGIN_MS = 60000;
const MIN_REFRESH_MS = 30000;
const MAX_REFRESH_MS = 300000;
const RETRY_AFTER_FAILURE_MS = 65000;
const ANNOUNCE_GRACE_MS = 5000;

export const ICE_SERVERS_APPLIED_EVENT = 'stund-ice-servers-applied';

// Page-lifetime state on the window so it survives re-evaluation of this fragment.
if (!window.peerConnectionICEState) {
    window.peerConnectionICEState = {
        appliedKeys: new Set(), // canonical keys of every entry we applied
        stundServers: [], // entries from the latest successful fetch
        configured: false, // whether peerConnectionConfig is writable on this page
        started: false,
        warned: false,
        warnedLegacyClient: false,
        session: null,
        timer: null,
        announceGraceUntil: Date.now() + ANNOUNCE_GRACE_MS,
        readyPromise: null,
        readyResolvers: null
    };
}
const state = window.peerConnectionICEState;

const urlsOf = (entry) => (
    Array.isArray(entry?.urls) ? entry.urls : (entry?.urls ? [entry.urls] : [])
);

const urlsKey = (entry) => JSON.stringify(urlsOf(entry).slice().sort());

const canonicalKey = (entry) => JSON.stringify({
    urls: urlsOf(entry).slice().sort(),
    username: entry?.username ?? null
});

const hasCredentials = (entry) => typeof entry?.username === 'string' && entry.username !== '';

// coturn short-lived usernames start with their expiry timestamp.
const expiryOf = (entry) => {
    const match = /^\s*(\d{9,13})\s*:/.exec(String(entry?.username ?? ''));
    if (!match) return null;
    const value = Number(match[1]);
    return match[1].length > 10 ? value : value * 1000;
};

const peerConnectionConfig = () => {
    try {
        return window.webstrate?.config?.peerConnectionConfig;
    } catch {
        return undefined;
    }
};

const currentSession = () => window.sessionHistory?.session || null;

// Releases everyone waiting on refreshICEServers, whether or not a list was applied.
const wakeWaiters = () => {
    if (state.readyResolvers) {
        const resolvers = state.readyResolvers;
        state.readyResolvers = null;
        state.readyPromise = null;
        for (const resolve of resolvers) resolve();
    }
};

// Announced entries first, then the fetched ones. Returns false when the merge must be retried.
const applyStundServers = (servers) => {
    if (!state.configured || !Array.isArray(servers)) return false;

    const config = peerConnectionConfig();
    if (!config && Date.now() < state.announceGraceUntil) return false;

    const firstApply = state.stundServers.length === 0;
    state.stundServers = servers;

    const announced = config && Array.isArray(config.iceServers) ? config.iceServers : [];
    const fetchedUrlSets = new Set(servers.filter(hasCredentials).map(urlsKey));
    const base = announced.filter((entry) => (
        !state.appliedKeys.has(canonicalKey(entry))
        && !(fetchedUrlSets.has(urlsKey(entry)) && !hasCredentials(entry))
    ));
    const baseUrlSets = new Set(base.map(urlsKey));
    const additions = servers.filter((entry) => !baseUrlSets.has(urlsKey(entry)));

    for (const entry of servers) {
        state.appliedKeys.add(canonicalKey(entry));
    }

    const iceServers = [...base, ...additions];
    const changed = JSON.stringify(config?.iceServers ?? []) !== JSON.stringify(iceServers);
    if (changed) {
        try {
            window.webstrate.config.peerConnectionConfig = config
                ? { ...config, iceServers }
                : { iceServers };
        } catch (error) {
            console.warn('Stund could not apply the session ICE servers:', error?.message ?? error);
            return false;
        }
    }
    wakeWaiters();
    if (firstApply || changed) {
        triggerGlobalEvent(ICE_SERVERS_APPLIED_EVENT);
    }
    return true;
};

const schedule = (delayMs) => {
    if (state.timer) clearTimeout(state.timer);
    state.timer = setTimeout(() => {
        state.timer = null;
        refreshFromSession();
    }, Math.max(0, delayMs));
};

const refreshFromSession = async () => {
    const session = state.session;
    if (!session || session.disposed) {
        wakeWaiters();
        return;
    }
    if (typeof session.requestICEServers !== 'function') {
        if (!state.warnedLegacyClient) {
            state.warnedLegacyClient = true;
            console.warn('Stund: the connected history server does not support requestICEServers; client-to-client streams use the webstrates defaults only.');
        }
        wakeWaiters();
        return;
    }

    let servers;
    try {
        servers = await session.requestICEServers();
    } catch {
        wakeWaiters();
        return;
    }
    if (state.session !== session) return;

    if (!Array.isArray(servers) || servers.length === 0) {
        wakeWaiters();
        schedule(RETRY_AFTER_FAILURE_MS);
        return;
    }

    if (!applyStundServers(servers)) {
        const waitingForAnnounce = !peerConnectionConfig() && Date.now() < state.announceGraceUntil;
        if (!waitingForAnnounce) wakeWaiters();
        schedule(waitingForAnnounce ? 1000 : RETRY_AFTER_FAILURE_MS);
        return;
    }

    let refreshIn = MAX_REFRESH_MS;
    for (const entry of servers) {
        const expiry = expiryOf(entry);
        if (expiry !== null) {
            refreshIn = Math.min(refreshIn, expiry - Date.now() - APPLY_MARGIN_MS);
        }
    }
    schedule(Math.max(MIN_REFRESH_MS, refreshIn));
};

// Binds the refresh loop to the session the SessionHistory runtime currently holds.
const driveFromRuntime = () => {
    const session = currentSession();
    if (session === state.session) return;

    if (state.timer) {
        clearTimeout(state.timer);
        state.timer = null;
    }
    state.session = session;
    if (!session) {
        wakeWaiters();
        return;
    }
    refreshFromSession();
};

/**
 * Starts keeping the meeting's ICE servers merged into the peer connection config
 * for the lifetime of the page. Safe to call any number of times.
 */
export const startICEServerSync = () => {
    if (state.started) return;
    state.started = true;

    try {
        const descriptor = Object.getOwnPropertyDescriptor(window.webstrate?.config ?? {}, 'peerConnectionConfig');
        state.configured = !!descriptor && (!!descriptor.set || descriptor.writable === true);
    } catch {
        state.configured = false;
    }
    if (!state.configured) {
        if (!state.warned) {
            state.warned = true;
            console.warn('Stund: the webstrates peer connection config is not writable on this page; client-to-client streams use the webstrates defaults only.');
        }
        return;
    }

    // Throttled timers can miss a credential refresh while the tab is in the background.
    const wake = () => {
        driveFromRuntime();
        if (state.session && document.visibilityState === 'visible') {
            refreshFromSession();
        }
    };
    subscribeGlobalEvent(SESSION_HISTORY_LOCAL_CHANGE_EVENT, driveFromRuntime);
    window.addEventListener('focus', wake);
    document.addEventListener('visibilitychange', wake);
    driveFromRuntime();
};

/**
 * Fetches the meeting's ICE servers now. Resolves once a list is applied, or as soon
 * as it is clear none will be (no session, legacy server, empty list, failed fetch).
 */
export const refreshICEServers = () => {
    if (!state.configured) return Promise.resolve();
    const session = currentSession();
    if (!session || session.disposed) return Promise.resolve();
    if (state.readyPromise) return state.readyPromise;
    state.readyPromise = new Promise((resolve) => {
        (state.readyResolvers ??= []).push(resolve);
    });
    if (state.session !== session) {
        driveFromRuntime();
    } else {
        refreshFromSession();
    }
    return state.readyPromise;
};
