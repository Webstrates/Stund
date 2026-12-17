import React from 'react';
const { useEffect, useRef, useMemo, useCallback } = React;
import { T, useEditor, HTMLContainer, BaseBoxShapeUtil, stopEventPropagation } from 'tldraw';

import { useGlobalEvents } from '#CoreHelpers .global-events';
import { getClientStream } from '#StreamManager .default';
import { getStundUser } from '#StundUser .stund-user';



const DEFAULT_SIZE = 300;

const asMap = (value) => (value instanceof Map ? value : new Map());

// A shape whose streamer has been gone this long is cleared. Longer than a
// reconnect, which moves the share to a new clientId within seconds.
const STALE_SHAPE_TIMEOUT_MS = 60000;
const STALE_SHAPE_CHECK_INTERVAL_MS = 10000;

// One client clears stale shapes so they are not all written at once: the
// one with the lowest clientId, which every client agrees on.
const isStaleShapeCleaner = () => {
    const clientIds = Array.isArray(webstrate.clients) ? webstrate.clients.slice().sort() : [];
    return clientIds.length > 0 && clientIds[0] === webstrate.clientId;
};



export function createMediaStreamShape(config) {
    function MediaStreamSelector({ shape, clientId, username }) {
        const editor = useEditor();
        const selected = useMemo(() => clientId === shape.props.client, [clientId, shape.props.client]);

        const selectStream = () => {
            if (!selected) {
                editor.updateShape({
                    id: shape.id,
                    type: config.shapeType,
                    props: {
                        client: clientId,
                        username: username
                    }
                });
            } else {
                editor.updateShape({
                    id: shape.id,
                    type: config.shapeType,
                    props: {
                        client: '',
                        username: ''
                    }
                });
            }
        };

        return <button className="button" data-selected={selected} onClick={selectStream} title={config.labels.selectorTitle}>
            <span className="icon material-icons">{selected ? 'radio_button_checked' : 'radio_button_unchecked'}</span>
            <span>{username} ({clientId})</span>
        </button>;
    }

    function MediaStreamComponent({ shape, isEditing }) {
        const editor = useEditor();
        const videoRef = useRef();
        const playOnClickRef = useRef(null);
        const [startStreamSharing, stopStreamSharing] = config.hooks.useStreamSharing();
        const clientStreams = asMap(config.hooks.useClientStreams());
        const clientNames = asMap(config.hooks.useClientNames());
        const { subscribeEvent } = useGlobalEvents();

        const updateMediaStream = useCallback(async () => {
            const videoElement = videoRef.current;
            if (!videoElement) return;
            if (!shape.props.client) {
                videoElement.srcObject = null;
                return;
            }

            // Bind the stream even if it is not active yet: remote tracks can
            // arrive a moment later, and nothing would retry the binding.
            const mediaStream = getClientStream(config.streamKey, shape.props.client);
            if (videoElement.srcObject !== mediaStream) {
                videoElement.srcObject = mediaStream;
            }

            if (!videoElement.srcObject || !videoElement.paused) return;

            try {
                await videoElement.play();
                console.log('MediaStreamComponent: video playback started successfully');
            } catch (error) {
                // One pending click handler per element, however often this runs.
                if (playOnClickRef.current) return;
                console.warn('MediaStreamComponent: autoplay failed, will play on user interaction:', error);

                const playOnClick = async () => {
                    try {
                        await videoElement.play();
                        removePlayOnClick();
                    } catch (e) {
                        console.error('MediaStreamComponent: play on click failed:', e);
                    }
                };
                playOnClickRef.current = playOnClick;
                document.querySelector('#app-root')?.addEventListener('click', playOnClick);
            }
        }, [shape.props.client]);

        const removePlayOnClick = () => {
            if (!playOnClickRef.current) return;
            document.querySelector('#app-root')?.removeEventListener('click', playOnClickRef.current);
            playOnClickRef.current = null;
        };

        useEffect(() => removePlayOnClick, []);

        useEffect(() => {
            const unsubscribe = subscribeEvent('stream-added-' + config.streamKey, (event) => {
                if (event.clientId === shape.props.client) {
                    console.log('MediaStreamComponent: stream-added event received in MediaStreamComponent:', event);
                    updateMediaStream();
                }
            });
            return () => unsubscribe();
        }, [subscribeEvent, shape.props.client, updateMediaStream]);

        // Also re-resolve when the shared map changes (e.g. a streamer
        // reconnected and its entry moved to a new clientId).
        useEffect(() => {
            updateMediaStream();
        }, [updateMediaStream, clientStreams, editor]);

        // The shape is shared, so only the streamer's own page changes its
        // selection: clear it when the share stops, follow a new clientId
        // after a reconnect. A missing stream elsewhere just shows the
        // placeholder instead of clearing the shape for everyone.
        useEffect(() => {
            const unsubscribeRemoved = subscribeEvent('local-stream-removed-' + config.streamKey, (event) => {
                if (!shape.props.client || shape.props.client !== event.clientId) return;
                editor.updateShape({
                    id: shape.id,
                    type: config.shapeType,
                    props: {
                        client: '',
                        username: ''
                    }
                });
            });
            const unsubscribeChanged = subscribeEvent('stream-client-changed-' + config.streamKey, (event) => {
                if (!shape.props.client || shape.props.client !== event.previousClientId) return;
                editor.updateShape({
                    id: shape.id,
                    type: config.shapeType,
                    props: {
                        client: event.clientId
                    }
                });
            });
            return () => {
                unsubscribeRemoved();
                unsubscribeChanged();
            };
        }, [subscribeEvent, editor, shape.id, shape.props.client]);

        // Clear the shape once its streamer has left for good: not connected,
        // not in the shared map and no live stream, for the whole timeout.
        const clientStreamsRef = useRef(clientStreams);
        clientStreamsRef.current = clientStreams;
        useEffect(() => {
            const clientId = shape.props.client;
            if (!clientId) return;

            let missingSince = null;
            const checkStale = () => {
                const present = (webstrate.clients || []).includes(clientId)
                    || clientStreamsRef.current.has(clientId)
                    || getClientStream(config.streamKey, clientId)?.active;
                if (present) {
                    missingSince = null;
                    return;
                }
                missingSince ??= Date.now();
                if (Date.now() - missingSince < STALE_SHAPE_TIMEOUT_MS || !isStaleShapeCleaner()) return;

                console.log('MediaStreamComponent: clearing shape of departed client', clientId);
                editor.updateShape({
                    id: shape.id,
                    type: config.shapeType,
                    props: {
                        client: '',
                        username: ''
                    }
                });
            };

            checkStale();
            const intervalId = setInterval(checkStale, STALE_SHAPE_CHECK_INTERVAL_MS);
            return () => clearInterval(intervalId);
        }, [editor, shape.id, shape.props.client]);



        const startSharingButtonCallback = async () => {
            console.log(`MediaStreamComponent: Starting ${config.labels.streamName} sharing...`);
            const stream = await startStreamSharing();
            if (!stream) return;
            editor.updateShape({
                id: shape.id,
                type: config.shapeType,
                props: {
                    client: webstrate.clientId,
                    username: getStundUser().displayName
                }
            });
        };

        const stopSharingButtonCallback = async () => {
            console.log(`MediaStreamComponent: Stopping ${config.labels.streamName} sharing...`);
            stopStreamSharing();
        };

        const restartStreamButtonCallback = async () => {
            console.log(`MediaStreamComponent: Restarting ${config.labels.streamName} for client:`, shape.props.client);
            if (videoRef.current) videoRef.current.srcObject = null;
            updateMediaStream();
        };

        return <HTMLContainer className="media-stream-shape" data-is-editing={isEditing} style={{
            width: shape.props.w + 'px',
            height: shape.props.h + 'px',
            pointerEvents: isEditing ? 'all' : 'none',
            '--media-stream-object-fit': config.style.objectFit || 'contain',
            '--media-stream-transform': config.style.mirror ? 'scaleX(-1)' : 'none'
        }}>
            {isEditing ? <div className="editing-menu"
                onPointerDown={stopEventPropagation}
                onPointerMove={stopEventPropagation}>

                {shape.props.client !== webstrate.clientId && !clientStreams.has(webstrate.clientId) ? <button className="button primary" onClick={startSharingButtonCallback} title={config.labels.shareTitle}>
                    <span className="icon material-icons">{config.icons.share}</span>
                    <span>{config.labels.share}</span>
                </button> : null}

                {shape.props.client === webstrate.clientId ? <button className="button danger" onClick={stopSharingButtonCallback} title={config.labels.stopTitle}>
                    <span className="icon material-icons">{config.icons.stop}</span>
                    <span>{config.labels.stop}</span>
                </button> : null}

                <div className="options">
                    {Array.from(clientStreams.keys()).map((clientId) =>
                        <MediaStreamSelector key={clientId} shape={shape} clientId={clientId} username={`${clientNames.get(clientId)}`} />
                    )}
                </div>
                {shape.props.client ? <>
                    <button className="button" onClick={restartStreamButtonCallback} title={config.labels.restartTitle}>
                        <span className="icon material-icons">{config.icons.restart}</span>
                        <span>{config.labels.restart}</span>
                    </button>
                </> : null}
            </div> : null}

            <div className="placeholder-icon">
                <span className="material-icons">{config.icons.placeholder}</span>
            </div>
            {shape.props.username || shape.props.client ? <div className="user-text">{`${shape.props.username} (${shape.props.client})`}</div> : null}
            <video ref={videoRef} autoPlay playsInline muted />
        </HTMLContainer>;
    }

    class MediaStreamShapeUtil extends BaseBoxShapeUtil {
        static type = config.shapeType;
        static props = {
            w: T.positiveNumber,
            h: T.positiveNumber,
            client: T.string,
            username: T.string
        };

        getDefaultProps() {
            return {
                w: DEFAULT_SIZE,
                h: DEFAULT_SIZE,
                client: '',
                username: ''
            };
        }

        canBind = () => true;
        canEdit = () => true;

        canResize = () => true;
        canCrop = () => false;
        canScroll = () => false;
        hideRotateHandle = () => false;

        getIndicatorPath(shape) {
            const path = new Path2D();
            path.roundRect(0, 0, shape.props.w, shape.props.h, 8);
            return path;
        }

        component(shape) {
            const isEditing = this.editor.getEditingShapeId() === shape.id;
            return <MediaStreamComponent shape={shape} isEditing={isEditing} />;
        }
    }

    return MediaStreamShapeUtil;
}
