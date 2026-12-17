import React from 'react';
const { useCallback, useEffect, useRef, useState } = React;

import { useGlobalEvents } from '#CoreHelpers .global-events';
import { getClientStream } from '#StreamManager .default';
import {
    useAudioClientStreams,
    STREAM_KEY as AUDIO_STREAM_KEY,
    MUTE_ALL_OTHERS_CHANGED_EVENT,
    MUTE_ALL_OTHERS_REQUEST_EVENT
} from '#AudioStreamManager .default';
import { useScreenClientStreams, STREAM_KEY as SCREEN_STREAM_KEY } from '#ScreenStreamManager .default';



// Plays the audio of other clients' streams: microphones, and the tab audio
// of screen shares. Screen shapes keep their video muted, so each stream is
// heard exactly once however many shapes show it.
function AudioStreamComponent({ streamKey, clientId, muteAllOtherClients }) {
    const audioRef = useRef();
    const playOnClickRef = useRef(null);
    const { subscribeEvent } = useGlobalEvents();

    const removePlayOnClick = useCallback(() => {
        if (!playOnClickRef.current) return;
        document.querySelector('#app-root')?.removeEventListener('click', playOnClickRef.current);
        playOnClickRef.current = null;
    }, []);

    const updateMediaStream = useCallback(async () => {
        const audioElement = audioRef.current;
        if (!audioElement) return;
        // Own audio is never played back.
        if (!clientId || clientId === webstrate.clientId) {
            audioElement.srcObject = null;
            return;
        }

        console.log('AudioStreamComponent: updating audio stream for client:', clientId);
        // Bind the stream even if it is not active yet: remote tracks can
        // arrive a moment later, and nothing would retry the binding.
        const mediaStream = getClientStream(streamKey, clientId);
        if (audioElement.srcObject !== mediaStream) {
            audioElement.srcObject = mediaStream;
        }

        if (!audioElement.srcObject) return;

        audioElement.muted = muteAllOtherClients;
        if (!audioElement.paused) return;

        console.log('AudioStreamComponent: playing audio stream');
        try {
            await audioElement.play();
            console.log('AudioStreamComponent: audio playback started successfully');
        } catch (error) {
            // One pending click handler per element, however often this runs.
            if (playOnClickRef.current) return;
            console.warn('AudioStreamComponent: autoplay failed, will play on user interaction:', error);
            const playOnClick = async () => {
                console.log('AudioStreamComponent: user interaction detected, attempting to play audio...');
                try {
                    await audioElement.play();
                    removePlayOnClick();
                } catch (e) {
                    console.error('AudioStreamComponent: play on click failed:', e);
                }
            };
            playOnClickRef.current = playOnClick;
            document.querySelector('#app-root')?.addEventListener('click', playOnClick);
        }
    }, [streamKey, clientId, muteAllOtherClients, removePlayOnClick]);

    useEffect(() => removePlayOnClick, [removePlayOnClick]);

    useEffect(() => {
        const unsubscribe = subscribeEvent('stream-added-' + streamKey, (event) => {
            console.log('AudioStreamComponent: stream-added event received in AudioStreamComponent:', event);
            updateMediaStream();
        });
        return () => unsubscribe();
    }, [subscribeEvent, streamKey, updateMediaStream]);

    useEffect(() => {
        updateMediaStream();
    }, [updateMediaStream]);

    useEffect(() => {
        if (!audioRef.current || !audioRef.current.srcObject) return;
        audioRef.current.muted = muteAllOtherClients;
    }, [muteAllOtherClients]);

    return <audio client-id={clientId} stream-key={streamKey} ref={audioRef} />;
}

const clientIdsOf = (clientStreams) => (clientStreams instanceof Map ? Array.from(clientStreams.keys()) : []);

export function Main() {
    const audioClientStreams = useAudioClientStreams();
    const screenClientStreams = useScreenClientStreams();
    const { triggerEvent, subscribeEvent } = useGlobalEvents();
    const [muteAllOtherClients, setMuteAllOtherClients] = useState(false);

    useEffect(() => {
        const unsubscribe = subscribeEvent(MUTE_ALL_OTHERS_CHANGED_EVENT, (event) => {
            setMuteAllOtherClients(Boolean(event?.muted));
        });
        return () => unsubscribe();
    }, [subscribeEvent]);

    useEffect(() => {
        triggerEvent(MUTE_ALL_OTHERS_REQUEST_EVENT);
    }, [triggerEvent]);

    return <div className="audio-stream-components" style={{ display: 'none' }}>
        {clientIdsOf(audioClientStreams).map((clientId) =>
            <AudioStreamComponent key={AUDIO_STREAM_KEY + clientId} streamKey={AUDIO_STREAM_KEY} clientId={clientId} muteAllOtherClients={muteAllOtherClients} />
        )}
        {clientIdsOf(screenClientStreams).map((clientId) =>
            <AudioStreamComponent key={SCREEN_STREAM_KEY + clientId} streamKey={SCREEN_STREAM_KEY} clientId={clientId} muteAllOtherClients={muteAllOtherClients} />
        )}
    </div>;
}
