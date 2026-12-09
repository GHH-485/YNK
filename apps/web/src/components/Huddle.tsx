import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Loader2, Mic, MicOff, Monitor, PhoneOff, Radio, Square, Video, VideoOff, X,
} from 'lucide-react';
import { api, fileAvailability } from '../lib/api';
import { getSocket } from '../lib/realtime';
import { HuddleSession, type HuddleState } from '../lib/huddle';
import { Avatar, Badge, Button, IconButton } from './ui';
import { cn } from '../lib/utils';
import type { Channel } from '../lib/types';

/**
 * SyncUp call: real multi-peer WebRTC. Signalling runs over the authenticated
 * Socket.io connection; audio/video go peer-to-peer (TURN fallback).
 */
export function Huddle({ channel, onClose }: { channel: Channel; onClose: () => void }) {
  const [state, setState] = useState<HuddleState | null>(null);
  const [seconds, setSeconds] = useState(0);
  const [recording, setRecording] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sessionRef = useRef<HuddleSession | null>(null);
  const localRef = useRef<HTMLVideoElement>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const storage = useQuery({ queryKey: ['file-availability'], queryFn: fileAvailability, retry: false });

  useEffect(() => {
    const interval = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    let disposed = false;
    let unsubscribe: (() => void) | undefined;

    (async () => {
      if (!getSocket()) {
        setError('Realtime signalling is offline. Connect the API to start a multi-peer call.');
        return;
      }
      try {
        const { call, iceServers } = await api.calls.start(channel.id);
        if (disposed) return;
        const session = new HuddleSession(call.id, iceServers);
        sessionRef.current = session;
        unsubscribe = session.subscribe((next) => { if (!disposed) setState(next); });
        const stream = await session.start();
        if (localRef.current && stream) localRef.current.srcObject = stream;
        if (session.state.status === 'error') setError(session.state.error ?? 'Call failed');
      } catch (err) {
        if (!disposed) setError((err as Error).message);
      }
    })();

    return () => {
      disposed = true;
      unsubscribe?.();
      const recorder = recorderRef.current;
      if (recorder?.state === 'recording') { recorder.onstop = null; recorder.stop(); }
      void sessionRef.current?.leave();
      sessionRef.current = null;
    };
  }, [channel.id]);

  useEffect(() => {
    if (localRef.current && sessionRef.current?.localStream) {
      localRef.current.srcObject = sessionRef.current.localStream;
    }
  }, [state?.status]);

  const leave = async (end = false) => {
    await sessionRef.current?.leave({ end });
    onClose();
  };

  const toggleRecord = () => {
    const stream = sessionRef.current?.localStream;
    if (!stream) return;
    if (recording) {
      recorderRef.current?.stop();
      setRecording(false);
      return;
    }
    const chunks: Blob[] = [];
    let recorder: MediaRecorder;
    try { recorder = new MediaRecorder(stream); }
    catch { setError('Recording is unavailable in this browser.'); return; }
    recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
    recorder.onstop = async () => {
      const callId = sessionRef.current?.callId;
      if (!callId) return;
      setUploading(true);
      try {
        const extension = recorder.mimeType.includes('mp4') ? 'mp4' : recorder.mimeType.includes('ogg') ? 'ogg' : 'webm';
        const blob = new Blob(chunks, { type: recorder.mimeType });
        if (!blob.size) throw new Error('No media was recorded.');
        const attachment = await api.files.upload(blob, `syncup-${channel.name}-${Date.now()}.${extension}`, { type: 'call', id: callId });
        if (attachment?.id) await api.calls.recording(callId, attachment.id);
      } catch (err) {
        setError(`Recording upload failed: ${(err as Error).message}`);
      } finally {
        setUploading(false);
      }
    };
    recorder.start(1000);
    recorderRef.current = recorder;
    setRecording(true);
  };

  const participants = state?.participants ?? [];
  const status = state?.status ?? (error ? 'error' : 'connecting');
  const tracks = sessionRef.current?.localStream;

  return (
    <div className="absolute inset-x-3 bottom-3 z-30 overflow-hidden rounded-2xl border border-line bg-bg/95 shadow-pop backdrop-blur-md">
      <div className="flex items-center gap-2 border-b border-line px-3 py-1.5">
        <span className={cn('h-1.5 w-1.5 rounded-full', status === 'live' ? 'animate-pulse bg-danger' : status === 'error' ? 'bg-danger' : 'bg-warning')} />
        <span className="text-xs font-semibold">SyncUp · {channel.kind === 'channel' ? `#${channel.name}` : channel.name}</span>
        <span className="text-2xs tabular-nums text-muted">
          {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
        </span>
        {state?.selfId && <Badge color="#22c55e">{participants.length} in call</Badge>}
        {recording && <Badge color="#ef4444">recording</Badge>}
        {uploading && <span className="flex items-center gap-1 text-2xs text-muted"><Loader2 size={10} className="animate-spin" /> uploading</span>}
        <div className="flex-1" />
        <span className="hidden text-2xs text-faint sm:inline">P2P WebRTC · TURN fallback</span>
        <IconButton icon={X} label="Close huddle" onClick={() => void leave()} />
      </div>

      {status === 'connecting' && (
        <div className="flex h-40 items-center justify-center gap-2 text-xs text-muted">
          <Loader2 size={14} className="animate-spin" /> Joining the call and negotiating peers…
        </div>
      )}

      {status === 'error' && (
        <div className="space-y-2 p-4">
          <p className="text-xs text-danger">{error}</p>
          <p className="text-2xs text-faint">
            Calls need the Fastify API (Socket.io signalling) and camera permission over HTTPS or localhost.
          </p>
          <Button size="sm" variant="outline" onClick={() => void leave(true)}>Close</Button>
        </div>
      )}

      {status === 'ended' && (
        <div className="flex items-center justify-between gap-2 p-3">
          <p className="text-xs text-muted">Call ended.</p>
          <Button size="sm" variant="outline" onClick={onClose}>Close</Button>
        </div>
      )}

      {status === 'live' && (
        <>
          {(error || state?.error) && <p role="status" className="px-3 py-2 text-xs text-muted">{error ?? state?.error}</p>}
          <div className={cn('grid gap-2 p-2', participants.length > 1 ? 'sm:grid-cols-2 lg:grid-cols-3' : 'sm:grid-cols-[1fr_200px]')}>
            {participants.map((participant) => {
              const isSelf = participant.socketId === state?.selfId;
              return (
                <div key={participant.socketId} className="relative min-h-[132px] overflow-hidden rounded-xl bg-black">
                  {isSelf ? (
                    <video ref={localRef} autoPlay muted playsInline className={cn('h-full w-full object-cover', !state?.camera && 'opacity-0')} />
                  ) : participant.stream ? (
                    <video
                      autoPlay
                      playsInline
                      className="h-full w-full object-cover"
                      ref={(element) => { if (element && element.srcObject !== participant.stream) element.srcObject = participant.stream ?? null; }}
                    />
                  ) : null}
                  {((isSelf && !state?.camera) || (!isSelf && !participant.camera)) && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-[#0d1117]">
                      <Avatar name={isSelf ? 'You' : participant.name} size={38} />
                      <span className="text-2xs text-muted">camera off</span>
                    </div>
                  )}
                  <div className="absolute inset-x-2 bottom-1.5 flex items-center gap-1 rounded bg-black/45 px-1.5 py-0.5 text-2xs text-white backdrop-blur">
                    <span className="truncate">{isSelf ? 'You' : participant.name || 'Guest'}</span>
                    {participant.screen && <Monitor size={10} className="text-brand" />}
                    {participant.mic ? <Mic size={10} /> : <MicOff size={10} className="text-danger" />}
                    {participant.connection && participant.connection !== 'connected' && (
                      <span className="ml-auto text-[9px] text-warning">{participant.connection}</span>
                    )}
                  </div>
                </div>
              );
            })}
            {participants.length === 1 && (
              <div className="rounded-xl border border-line bg-surface p-2">
                <p className="text-2xs font-medium">Waiting for others</p>
                <p className="mt-0.5 text-2xs text-faint">
                  Anyone in this channel can join. Media connects directly between browsers using the ICE servers returned by the API.
                </p>
                <div className="mt-2 flex items-center gap-1 text-2xs text-faint">
                  <Radio size={10} /> offer / answer / ICE relayed over Socket.io
                </div>
              </div>
            )}
          </div>

          <div className="flex items-center justify-center gap-1 border-t border-line py-1.5">
            <IconButton
              icon={state?.mic ? Mic : MicOff}
              label="Toggle mic"
              aria-pressed={state?.mic}
              disabled={!tracks?.getAudioTracks().length}
              onClick={() => sessionRef.current?.toggleMic()}
              className={!state?.mic ? 'text-danger' : ''}
            />
            <IconButton
              icon={state?.camera ? Video : VideoOff}
              label="Toggle camera"
              aria-pressed={state?.camera}
              disabled={!tracks?.getVideoTracks().length}
              onClick={() => sessionRef.current?.toggleCamera()}
              className={!state?.camera ? 'text-danger' : ''}
            />
            <IconButton
              icon={Monitor}
              label="Share screen"
              aria-pressed={state?.screen}
              disabled={!tracks?.getVideoTracks().length || !navigator.mediaDevices?.getDisplayMedia}
              onClick={() => void sessionRef.current?.shareScreen()}
              className={state?.screen ? 'text-brand' : ''}
            />
            <IconButton
              icon={recording ? Square : Radio}
              label="Record locally"
              aria-pressed={recording}
              disabled={uploading || !tracks || typeof MediaRecorder === 'undefined' || storage.data?.writable !== true}
              onClick={toggleRecord}
              className={recording ? 'text-danger' : ''}
            />
            <Button size="sm" variant="danger" onClick={() => void leave()}>
              <PhoneOff size={11} /> Leave
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
