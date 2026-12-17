import React from 'react';
const { useEffect, useRef } = React;

import { useCookieState } from '#CoreHelpers .cookie-store';
import { useGlobalEvents } from '#CoreHelpers .global-events';
import { STREAM_KEY as AUDIO_STREAM_KEY } from '#AudioStreamManager .default';
import { STREAM_KEY as VIDEO_STREAM_KEY } from '#VideoStreamManager .default';
import { STREAM_KEY as SCREEN_STREAM_KEY } from '#ScreenStreamManager .default';
import { useSessionIngest } from '#SessionHistory .default';

function useMediaRecorder({ active, ingest, streamKey, ingestType, subscribeEvent }) {
    const streamRef = useRef(null);
    const startedRef = useRef(false);

    useEffect(() => {
        if (!ingest || !active) return;

        const stop = () => {
            if (startedRef.current) {
                ingest?.stopMediaStream(streamRef.current);
            }
            startedRef.current = false;
            streamRef.current = null;
        };

        const start = (stream) => {
            if (!stream?.active || streamRef.current) return;
            streamRef.current = stream;
            ingest.startMediaStream(ingestType, stream).then(() => {
                if (streamRef.current === stream) {
                    startedRef.current = true;
                } else {
                    // Stopped while the ingest was starting.
                    ingest?.stopMediaStream(stream);
                }
            }).catch((error) => {
                if (streamRef.current === stream) streamRef.current = null;
                console.warn('Stream Recorder: could not start recording:', error?.message ?? error);
            });
        };

        const unsubscribeAdded = subscribeEvent('local-stream-added-' + streamKey, (event) => {
            if (streamRef.current && streamRef.current !== event.stream) stop();
            start(event.stream);
        });
        const unsubscribeRemoved = subscribeEvent('local-stream-removed-' + streamKey, stop);

        // A share that started before this mounted already fired its event.
        start(window.clientStreams?.get(streamKey + webstrate.clientId));

        return () => {
            unsubscribeAdded();
            unsubscribeRemoved();
            stop();
        };
    }, [active, ingest, ingestType, streamKey, subscribeEvent]);
}

export function Main() {
    const ingest = useSessionIngest();
    const { subscribeEvent } = useGlobalEvents();
    const [active] = useCookieState('streamRecorderActive', true);

    useMediaRecorder({ active, ingest, streamKey: AUDIO_STREAM_KEY, ingestType: 'user.voice', subscribeEvent });
    useMediaRecorder({ active, ingest, streamKey: VIDEO_STREAM_KEY, ingestType: 'user.camera', subscribeEvent });
    useMediaRecorder({ active, ingest, streamKey: SCREEN_STREAM_KEY, ingestType: 'user.screen', subscribeEvent });

    return <div className="stream-recorder" style={{ display: 'none' }}></div>;
}
