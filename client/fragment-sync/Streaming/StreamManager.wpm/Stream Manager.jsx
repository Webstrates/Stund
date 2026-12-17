import React from 'react';
const { useEffect, useCallback } = React;

import { useDOMState, getDOMState, mutateDOMMap } from '#CoreHelpers .dom-store';
import { useGlobalEvents, subscribeGlobalEvent } from '#CoreHelpers .global-events';
import { getStundUser } from '#StundUser .stund-user';
import { startICEServerSync, refreshICEServers, ICE_SERVERS_APPLIED_EVENT } from '#SessionHistory .ice-config';



if (!window.clientStreams) {
    window.clientStreams = new Map();
}

if (!window.streamShares) {
    window.streamShares = { active: new Map(), pending: new Map() };
}
const streamShares = window.streamShares;

// webstrates installs the signaling API asynchronously after the element is
// added to the DOM, so a synchronous check fails for the creating client.
const SIGNALING_API_TIMEOUT_MS = 10000;
const ICE_READY_TIMEOUT_MS = 2500;
const RE_REQUEST_DELAY_MS = 1000;
const OWN_CLIENT_ID_CHECK_INTERVAL_MS = 5000;
const CLEANUP_INTERVAL_MS = 30000;

const generateStreamId = (clientId, streamKey) => {
    return streamKey + clientId;
};

const addStreamObjectToWindowMap = (clientId, stream, streamKey) => {
    const streamId = generateStreamId(clientId, streamKey);
    window.clientStreams.set(streamId, stream);
};

const removeStreamObjectToWindowMap = (clientId, streamKey) => {
    const streamId = generateStreamId(clientId, streamKey);
    const stream = window.clientStreams.get(streamId);
    if (stream) {
        stream.getTracks().forEach(track => track.stop());
        window.clientStreams.delete(streamId);
    }
};

const ownDisplayName = () => getStundUser().displayName;

const ensureSignalingElement = async (signalingElementSelector) => {
    let element = document.querySelector(signalingElementSelector);
    if (!element) {
        const tagName = signalingElementSelector.replace(/^[#.]/, '').split(/[.#\s]/)[0] || 'div';
        element = document.createElement(tagName);
        if (signalingElementSelector.startsWith('#')) {
            element.id = signalingElementSelector.slice(1).split(/[.\s]/)[0];
        }
        document.body.appendChild(element);
        WPMv2.stripProtection(element);
    }

    const deadline = Date.now() + SIGNALING_API_TIMEOUT_MS;
    while (!element.webstrate?.signalStream) {
        if (Date.now() > deadline) {
            console.warn('StreamManager: The webstrate implementation or element does not support webstrate stream signalling, stream sharing is disabled', element);
            return null;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return element;
};

/**
 * Returns the MediaStream a client shares under a stream key, or null.
 * Looks the stream up through the shared map first, so a stream keeps
 * resolving after its streamer reconnected with a new clientId.
 */
export const getClientStream = (streamKey, clientId) => {
    if (!clientId) return null;
    const sharedStreamId = getDOMState('client-streams-' + streamKey)?.get?.(clientId);
    return (sharedStreamId && window.clientStreams.get(sharedStreamId))
        || window.clientStreams.get(generateStreamId(clientId, streamKey))
        || null;
};


/**
 * StreamManager component that sets up stream signalling and management
 * @param {string} signalingElementSelector - Selector for the signaling element
 * @param {string} streamKey - Key for storing streams in DOM Store
 */
export function StreamManager({ signalingElementSelector, streamKey }) {
    const [clientStreams] = useDOMState('client-streams-' + streamKey, new Map());
    const { triggerEvent, subscribeEvent } = useGlobalEvents();

    useEffect(() => {
        startICEServerSync();
    }, []);

    // The shared maps are only ever changed entry by entry: writing a whole
    // map from this page's state would delete entries other clients added.
    const addOwnStream = useCallback((clientId, stream) => {
        console.log('StreamManager: addOwnStream called for client', clientId, stream);

        addStreamObjectToWindowMap(clientId, stream, streamKey);
        mutateDOMMap('client-streams-' + streamKey, { set: [[clientId, generateStreamId(clientId, streamKey)]] });
        mutateDOMMap('client-names-' + streamKey, { set: [[clientId, ownDisplayName()]] });
        triggerEvent('stream-added-' + streamKey, { clientId, stream });
    }, [streamKey, triggerEvent]);

    const removeOwnStream = useCallback((clientId) => {
        console.log('StreamManager: removeOwnStream called for client', clientId);

        removeStreamObjectToWindowMap(clientId, streamKey);
        mutateDOMMap('client-streams-' + streamKey, { remove: [clientId] });
        mutateDOMMap('client-names-' + streamKey, { remove: [clientId] });
        triggerEvent('stream-removed-' + streamKey, { clientId });
    }, [streamKey, triggerEvent]);

    useEffect(() => {
        const unsubscribeAdded = subscribeEvent('local-stream-added-' + streamKey, (event) => {
            console.log('StreamManager: local-stream-added event received:', event);
            addOwnStream(event.clientId, event.stream);
        });
        const unsubscribeRemoved = subscribeEvent('local-stream-removed-' + streamKey, (event) => {
            console.log('StreamManager: local-stream-removed event received:', event);
            removeOwnStream(event.clientId);
        });
        return () => {
            unsubscribeAdded();
            unsubscribeRemoved();
        };
    }, [subscribeEvent, streamKey, addOwnStream, removeOwnStream]);

    // Receive the streams other clients share. A closed connection is only
    // cleaned up locally (the shared entry belongs to the streamer), and the
    // streams are re-requested so the connection is rebuilt.
    useEffect(() => {
        let cancelled = false;
        let element = null;
        let reRequestTimer = null;

        const handler = (clientId, meta, accept) => {
            let receivedStream = null;
            const connection = accept((stream) => {
                console.log('StreamManager: Received new stream from client', clientId, stream);
                receivedStream = stream;
                addStreamObjectToWindowMap(clientId, stream, streamKey);
                triggerEvent('stream-added-' + streamKey, { clientId, stream });
            });
            connection?.onclose?.(() => {
                console.log('StreamManager: connection to client', clientId, 'closed');
                const streamId = generateStreamId(clientId, streamKey);
                // A rebuilt connection may already have delivered a new stream.
                if (receivedStream && window.clientStreams.get(streamId) === receivedStream) {
                    removeStreamObjectToWindowMap(clientId, streamKey);
                    triggerEvent('stream-removed-' + streamKey, { clientId });
                }
                scheduleReRequest();
            });
        };

        // Re-registering the listener re-requests all streams; connections
        // that are still alive are not affected.
        const reRequest = () => {
            reRequestTimer = null;
            if (cancelled || !element) return;
            try {
                element.webstrate.off('signalStream', handler);
                element.webstrate.on('signalStream', handler);
            } catch (error) {
                console.warn('StreamManager: could not re-request streams:', error?.message ?? error);
            }
        };

        const scheduleReRequest = () => {
            if (cancelled || reRequestTimer) return;
            reRequestTimer = setTimeout(reRequest, RE_REQUEST_DELAY_MS);
        };

        (async () => {
            const signalingElement = await ensureSignalingElement(signalingElementSelector);
            if (cancelled || !signalingElement) return;
            element = signalingElement;
            element.webstrate.on('signalStream', handler);
        })();

        const unsubscribeICEServersApplied = subscribeGlobalEvent(ICE_SERVERS_APPLIED_EVENT, scheduleReRequest);
        webstrate.on('clientJoin', scheduleReRequest);

        return () => {
            cancelled = true;
            if (reRequestTimer) clearTimeout(reRequestTimer);
            unsubscribeICEServersApplied();
            webstrate.off('clientJoin', scheduleReRequest);
            if (element) {
                try {
                    element.webstrate.off('signalStream', handler);
                } catch {
                    // The element or its API is already gone.
                }
            }
        };
    }, [signalingElementSelector, streamKey, triggerEvent]);

    // A websocket reconnect gives this client a new clientId while its peer
    // connections keep running. Move the own share's entries to the new id;
    // the shared stream id stays the same so other clients keep resolving it.
    useEffect(() => {
        let lastOwnClientId = webstrate.clientId;

        const checkOwnClientId = () => {
            const currentClientId = webstrate.clientId;
            if (!currentClientId || currentClientId === lastOwnClientId) return;
            const previousClientId = lastOwnClientId;
            lastOwnClientId = currentClientId;

            const share = streamShares.active.get(streamKey);
            if (!share) return;

            console.log('StreamManager: own clientId changed from', previousClientId, 'to', currentClientId, '- moving the share');
            window.clientStreams.set(generateStreamId(currentClientId, streamKey), share.stream);
            mutateDOMMap('client-streams-' + streamKey, {
                remove: [previousClientId],
                set: [[currentClientId, share.streamId]]
            });
            mutateDOMMap('client-names-' + streamKey, {
                remove: [previousClientId],
                set: [[currentClientId, ownDisplayName()]]
            });
            triggerEvent('stream-added-' + streamKey, { clientId: currentClientId, stream: share.stream });
            triggerEvent('stream-client-changed-' + streamKey, { previousClientId, clientId: currentClientId });
        };

        webstrate.on('clientJoin', checkOwnClientId);
        const intervalId = setInterval(checkOwnClientId, OWN_CLIENT_ID_CHECK_INTERVAL_MS);

        return () => {
            webstrate.off('clientJoin', checkOwnClientId);
            clearInterval(intervalId);
        };
    }, [streamKey, triggerEvent]);

    // Remove entries of clients that left, unless their stream is still
    // alive (a reconnecting streamer moves its entry to its new id itself).
    useEffect(() => {
        const cleanup = () => {
            if (!(clientStreams instanceof Map)) return;
            const removals = [];
            for (const [clientId, streamId] of clientStreams.entries()) {
                if (webstrate.clients.includes(clientId)) continue;
                if (window.clientStreams.get(streamId)?.active) continue;
                if (window.clientStreams.get(generateStreamId(clientId, streamKey))?.active) continue;
                removals.push(clientId);
            }
            if (removals.length === 0) return;

            mutateDOMMap('client-streams-' + streamKey, { remove: removals });
            mutateDOMMap('client-names-' + streamKey, { remove: removals });
            for (const clientId of removals) {
                triggerEvent('stream-removed-' + streamKey, { clientId });
            }
        };

        webstrate.on('clientPart', cleanup);
        webstrate.on('clientJoin', cleanup);
        const intervalId = setInterval(cleanup, CLEANUP_INTERVAL_MS);
        cleanup();

        return () => {
            webstrate.off('clientPart', cleanup);
            webstrate.off('clientJoin', cleanup);
            clearInterval(intervalId);
        };
    }, [clientStreams, streamKey, triggerEvent]);

    return <div className={'stream-manager-' + streamKey} style={{ display: 'none' }}></div>;
};


/**
 * Custom hook for sharing and stopping media streams (display or user media)
 * @param {string} signalingElementSelector - Selector for the signaling element
 * @param {string} streamKey - Key for storing streams in DOM Store
 * @param {string} media - Type of media to share ('displayMedia' or 'userMedia')
 * @param {Object} displayOptions - Options for media display
 * @returns {Array} - [startStreamSharing, stopStreamSharing]
 */
export function useStreamSharing(signalingElementSelector, streamKey, media, displayOptions = null) {
    const { triggerEvent } = useGlobalEvents();

    // Stops the page's share for this key, whichever component started it.
    const stopStreamSharing = useCallback(() => {
        const share = streamShares.active.get(streamKey);
        if (share) {
            streamShares.active.delete(streamKey);
            // stopStreamSignal only withdraws the registration; close the
            // listeners' connections too so they do not linger until reload.
            for (const connection of share.connections.values()) {
                try {
                    connection?.close?.();
                } catch {
                    // The connection is already gone.
                }
            }
            try {
                share.element.webstrate.stopStreamSignal(share.signalFunction);
            } catch {
                // The element or its API is already gone.
            }
            share.stream.getTracks().forEach((track) => track.stop());
            for (const [streamId, stream] of window.clientStreams.entries()) {
                if (stream === share.stream) window.clientStreams.delete(streamId);
            }
        }
        triggerEvent('local-stream-removed-' + streamKey, { clientId: webstrate.clientId });
    }, [streamKey, triggerEvent]);

    const startStreamSharing = useCallback(() => {
        console.log('useStreamSharing: startStreamSharing called', media, displayOptions);

        // A second start while the permission prompt is still open joins the
        // first one instead of registering a second, unstoppable stream.
        const pendingStart = streamShares.pending.get(streamKey);
        if (pendingStart) return pendingStart;

        if (!displayOptions) {
            console.error('useStreamSharing: displayOptions are required to share a stream.');
            return Promise.resolve(null);
        }

        const start = (async () => {
            try {
                // Fetch the meeting's ICE servers during the permission prompt.
                const iceReady = refreshICEServers();

                const element = await ensureSignalingElement(signalingElementSelector);
                if (!element) return null;

                let newStream;
                if (media === 'displayMedia') {
                    newStream = await navigator.mediaDevices.getDisplayMedia(displayOptions);
                } else {
                    newStream = await navigator.mediaDevices.getUserMedia(displayOptions);
                }

                // Peer connections read the ICE config once at creation, so wait
                // briefly for it; a slow history server never blocks the share.
                await Promise.race([iceReady, new Promise((resolve) => setTimeout(resolve, ICE_READY_TIMEOUT_MS))]);

                // A new share replaces the existing one.
                if (streamShares.active.has(streamKey)) {
                    stopStreamSharing();
                }

                const connections = new Map();
                // Track which clients have already received the stream to prevent duplicate signaling
                const signaledClients = new Set();
                const signalFunction = function signalStream(clientId, accept) {
                    // Prevent signaling to self or re-signaling to same client
                    if (clientId === webstrate.clientId || signaledClients.has(clientId)) {
                        return;
                    }
                    signaledClients.add(clientId);

                    const connection = accept(newStream, {}, () => {
                        console.log('useStreamSharing: client ' + clientId + ' started receiving our stream');
                    });
                    connections.set(clientId, connection);
                    connection?.onclose?.(() => {
                        console.log('useStreamSharing: client ' + clientId + ' stopped receiving our stream');
                        signaledClients.delete(clientId);
                        connections.delete(clientId);
                    });
                };

                // The browser can end the capture on its own (Chrome's "Stop
                // sharing" bar, an unplugged camera, a closed shared tab).
                const onTrackEnded = () => {
                    if (streamShares.active.get(streamKey)?.stream !== newStream) return;
                    if (newStream.getTracks().every((track) => track.readyState === 'ended')) {
                        stopStreamSharing();
                    }
                };
                newStream.getTracks().forEach((track) => track.addEventListener('ended', onTrackEnded));

                console.log('useStreamSharing: Starting stream');
                element.webstrate.signalStream(signalFunction);

                streamShares.active.set(streamKey, {
                    element,
                    signalFunction,
                    stream: newStream,
                    streamId: generateStreamId(webstrate.clientId, streamKey),
                    connections
                });
                triggerEvent('local-stream-added-' + streamKey, { clientId: webstrate.clientId, stream: newStream });

                return newStream;
            } catch (error) {
                console.error('Error sharing stream:', error);
                return null;
            } finally {
                streamShares.pending.delete(streamKey);
            }
        })();

        streamShares.pending.set(streamKey, start);
        return start;
    }, [media, displayOptions, signalingElementSelector, streamKey, stopStreamSharing, triggerEvent]);

    return [startStreamSharing, stopStreamSharing];
}

export function createStreamModule({ streamKey, signalingElementSelector, mediaAcquisitionMethod, constraints }) {
    const Main = () => (
        <StreamManager signalingElementSelector={signalingElementSelector} streamKey={streamKey} />
    );

    // Empty maps as initial values so consumers bind to the store from their
    // first render instead of staying undefined on a fresh document.
    const useClientStreams = () => {
        const [clientStreams] = useDOMState('client-streams-' + streamKey, new Map());
        return clientStreams;
    };

    const useClientNames = () => {
        const [clientNames] = useDOMState('client-names-' + streamKey, new Map());
        return clientNames;
    };

    const useConfiguredStreamSharing = () => (
        useStreamSharing(signalingElementSelector, streamKey, mediaAcquisitionMethod, constraints)
    );

    return {
        Main,
        streamKey,
        useClientStreams,
        useClientNames,
        useStreamSharing: useConfiguredStreamSharing
    };
}
