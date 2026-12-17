import React from 'react';
const { useContext, createContext } = React;



// Shared event bus, kept on window so all importers and hot reloads use the same instance
const bus = window.globalEventBus || (window.globalEventBus = {
    listeners: new Map(),
    latestPayloads: new Map()
});



/**
 * Emits an event to all subscribers. Usable from React and non-React code.
 */
export const triggerGlobalEvent = (eventName, data) => {
    bus.latestPayloads.set(eventName, data);
    const callbacks = bus.listeners.get(eventName);
    if (!callbacks) return;

    // Copy so callbacks can unsubscribe while the event is dispatched
    [...callbacks].forEach((callback) => {
        try {
            callback(data);
        } catch (error) {
            console.error(`Global event handler for "${eventName}" failed:`, error);
        }
    });
};

/**
 * Subscribes to an event and returns an unsubscribe function. Usable from React and non-React code.
 * Options:
 * - replayLatest: immediately call the callback with the latest payload of the event, if any
 * - consumeReplay: forget the latest payload after replaying it
 */
export const subscribeGlobalEvent = (eventName, callback, options = {}) => {
    if (!bus.listeners.has(eventName)) {
        bus.listeners.set(eventName, new Set());
    }
    bus.listeners.get(eventName).add(callback);

    if (options?.replayLatest && bus.latestPayloads.has(eventName)) {
        callback(bus.latestPayloads.get(eventName));
        if (options?.consumeReplay) {
            bus.latestPayloads.delete(eventName);
        }
    }

    return () => {
        const callbacks = bus.listeners.get(eventName);
        if (!callbacks) return;
        callbacks.delete(callback);
        if (callbacks.size === 0) {
            bus.listeners.delete(eventName);
        }
    };
};



const globalEventsValue = Object.freeze({
    triggerEvent: triggerGlobalEvent,
    subscribeEvent: subscribeGlobalEvent
});

if (!window.GlobalEventContext) window.GlobalEventContext = createContext(globalEventsValue);

// Kept for compatibility; the hook works without the provider as well
export const GlobalEventProvider = ({ children }) => (
    <GlobalEventContext.Provider value={globalEventsValue}>
        {children}
    </GlobalEventContext.Provider>
);

export const useGlobalEvents = () => useContext(GlobalEventContext) || globalEventsValue;
