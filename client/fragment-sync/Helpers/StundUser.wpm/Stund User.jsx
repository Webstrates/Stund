import React from 'react';
const { useState, useEffect } = React;

import { getWebstrateCookie, setWebstrateCookie } from '#CoreHelpers .webstrate-cookie-store';
import { triggerGlobalEvent, subscribeGlobalEvent } from '#CoreHelpers .global-events';



const COOKIE_KEY = 'stund-user';
const STUND_PROVIDER = 'stund';
const ANONYMOUS_USER_ID = 'anonymous:';
const MAX_NAME_LENGTH = 60;
const MAX_SLUG_LENGTH = 40;

export const STUND_USER_CHANGED_EVENT = 'stund-user-changed';

// Shared across all importers and hot reloads of this module.
const state = window.stundUser || (window.stundUser = {
    stored: {},
    user: null,
    readyPromise: null,
    pendingGuestId: null,
    cookieHandler: null
});



function isObjectRecord(value) {
    return value && typeof value === 'object' && !Array.isArray(value);
}

function getWebstrateUserId() {
    return (typeof webstrate !== 'undefined' && webstrate.user?.userId) || ANONYMOUS_USER_ID;
}

function isLoggedIn() {
    return getWebstrateUserId() !== ANONYMOUS_USER_ID;
}

// Four-digit number (1000-9999) so guest names read as "Guest 4821"
function generateGuestId() {
    const values = new Uint32Array(1);
    crypto.getRandomValues(values);
    return String(1000 + (values[0] % 9000));
}

function getPendingGuestId() {
    if (!state.pendingGuestId) {
        state.pendingGuestId = generateGuestId();
    }
    return state.pendingGuestId;
}

export function slugifyUserName(name) {
    const slug = String(name || '')
        .normalize('NFKD')
        .replace(/\p{Diacritic}/gu, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, MAX_SLUG_LENGTH)
        .replace(/-+$/g, '');
    return slug || 'user';
}

function normalizeName(name) {
    return String(name || '').trim().replace(/\s+/g, ' ').slice(0, MAX_NAME_LENGTH);
}

export function resolveStundUser(stored) {
    const webstrateUserId = getWebstrateUserId();
    const customName = normalizeName(stored?.customName);

    if (customName) {
        return {
            userId: `${slugifyUserName(customName)}:${STUND_PROVIDER}`,
            displayName: customName,
            isCustom: true,
            isGuest: false,
            webstrateUserId
        };
    }

    if (webstrateUserId !== ANONYMOUS_USER_ID) {
        return {
            userId: webstrateUserId,
            displayName: webstrate.user?.displayName || webstrateUserId,
            isCustom: false,
            isGuest: false,
            webstrateUserId
        };
    }

    const guestId = stored?.guestId || getPendingGuestId();
    return {
        userId: `guest-${guestId}:${STUND_PROVIDER}`,
        displayName: `Guest ${guestId}`,
        isCustom: false,
        isGuest: true,
        webstrateUserId
    };
}

function applyStoredUser(stored) {
    state.stored = isObjectRecord(stored) ? stored : {};
    const previousUser = state.user;
    const nextUser = Object.freeze(resolveStundUser(state.stored));
    if (previousUser
        && previousUser.userId === nextUser.userId
        && previousUser.displayName === nextUser.displayName
        && previousUser.isCustom === nextUser.isCustom
        && previousUser.webstrateUserId === nextUser.webstrateUserId) {
        return;
    }

    state.user = nextUser;
    triggerGlobalEvent(STUND_USER_CHANGED_EVENT, nextUser);
}

async function persistStoredUser(stored) {
    try {
        await setWebstrateCookie(COOKIE_KEY, stored);
    } catch (error) {
        console.warn('Failed to persist the Stund user:', error);
    }
}

async function loadStoredUser() {
    let stored = null;
    try {
        stored = await getWebstrateCookie(COOKIE_KEY);
    } catch (error) {
        console.warn('Failed to load the Stund user:', error);
    }

    stored = isObjectRecord(stored) ? stored : {};
    if (!isLoggedIn() && !stored.guestId) {
        stored = { ...stored, guestId: getPendingGuestId() };
        await persistStoredUser(stored);
    }

    applyStoredUser(stored);
}

function listenForRemoteChanges() {
    if (typeof webstrate === 'undefined' || typeof webstrate.on !== 'function') return;

    if (state.cookieHandler) {
        webstrate.off('cookieUpdateAnywhere', state.cookieHandler);
    }

    state.cookieHandler = (key, value) => {
        if (key === COOKIE_KEY) {
            applyStoredUser(value);
        }
    };
    webstrate.on('cookieUpdateAnywhere', state.cookieHandler);
}



/**
 * Returns the current Stund user synchronously.
 * Before the stored user has loaded, this is the Webstrates user or a temporary guest.
 */
export function getStundUser() {
    if (!state.user) {
        state.user = Object.freeze(resolveStundUser(state.stored));
    }
    return state.user;
}

/**
 * Sets a custom display name. An empty name resets to the Webstrates or guest default.
 */
export async function setStundUserName(name) {
    await stundUserReady;

    const customName = normalizeName(name);
    const nextStored = { ...state.stored };
    if (customName) {
        nextStored.customName = customName;
    } else {
        delete nextStored.customName;
    }

    applyStoredUser(nextStored);
    await persistStoredUser(nextStored);
}

/**
 * React hook returning [stundUser, setStundUserName].
 */
export function useStundUser() {
    const [user, setUser] = useState(getStundUser);

    useEffect(() => {
        const update = () => setUser(getStundUser());
        const unsubscribe = subscribeGlobalEvent(STUND_USER_CHANGED_EVENT, update);
        update();
        return unsubscribe;
    }, []);

    return [user, setStundUserName];
}

if (!state.readyPromise) {
    state.readyPromise = loadStoredUser();
}
listenForRemoteChanges();

export const stundUserReady = state.readyPromise;
