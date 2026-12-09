import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, channelFiles, fileAvailability } from '../lib/api';
import { Button } from './ui';

export function ChannelFiles({ channelId }: { channelId: string }) {
  const available = useQuery({ queryKey: ['file-availability'], queryFn: fileAvailability, retry: false });
  const files = useQuery({ queryKey: ['channel-files', channelId], queryFn: () => channelFiles(channelId), enabled: available.data?.available === true, retry: false });
  const [busy, setBusy] = useState(false);
  const [recording, setRecording] = useState(false);
  const [error, setError] = useState('');
  const [recorded, setRecorded] = useState<{ blob: Blob; extension: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const media = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimeout(timer.current);
      if (media.current?.state === 'recording') media.current.stop();
      stream.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);
  const upload = async (value: Blob, name: string) => {
    setBusy(true); setError('');
    try {
      await api.files.upload(value, name, { type: 'channel', id: channelId });
      setRecorded(null);
      await files.refetch();
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Upload failed.');
      await available.refetch();
    }
    finally { setBusy(false); }
  };
  const start = async () => {
    setError(''); setBusy(true);
    try {
      const tracks = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mounted.current) { tracks.getTracks().forEach((t) => t.stop()); return; }
      stream.current = tracks;
      const rec = new MediaRecorder(tracks);
      media.current = rec;
      const chunks: Blob[] = [];
      rec.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
      rec.onstop = () => {
        clearTimeout(timer.current);
        tracks.getTracks().forEach((track) => track.stop());
        if (!mounted.current) return;
        const type = rec.mimeType.split(';')[0];
        const extension = type.includes('ogg') ? 'ogg' : type.includes('mp4') ? 'mp4' : 'webm';
        const blob = new Blob(chunks, { type });
        setRecording(false);
        if (blob.size) setRecorded({ blob, extension });
        else setError('No audio was recorded. Try again.');
      };
      rec.start();
      setRecording(true);
      timer.current = setTimeout(() => { if (rec.state === 'recording') rec.stop(); }, 60_000);
    } catch {
      stream.current?.getTracks().forEach((track) => track.stop());
      if (mounted.current) setError('Microphone access is unavailable. Check your browser permissions.');
    } finally { if (mounted.current) setBusy(false); }
  };
  if (available.isPending) return <p className="text-xs text-muted">Checking file storage…</p>;
  if (!available.data?.available) return <p className="text-xs text-muted">File storage is unavailable. <button className="text-brand" onClick={() => void available.refetch()}>Retry</button></p>;
  const canRecord = typeof MediaRecorder !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia);
  return <section className="space-y-2" aria-label="Channel files">
    {!available.data.writable && <p className="text-xs text-muted">Uploads are paused because file storage is full. <button className="text-brand" onClick={() => void available.refetch()}>Check again</button></p>}
    {available.data.writable && <div className="flex flex-wrap gap-2">
      <input ref={input} type="file" hidden onChange={(event) => {
        const file = event.target.files?.[0]; event.target.value = '';
        if (file) void upload(file, file.name);
      }} />
      <Button size="sm" disabled={busy || recording} onClick={() => input.current?.click()}>Attach file</Button>
      {canRecord && !recorded && <Button size="sm" disabled={busy} onClick={() => recording ? media.current?.stop() : void start()}>{recording ? 'Stop recording' : 'Record voice note'}</Button>}
      {recorded && <>
        <Button size="sm" disabled={busy} onClick={() => upload(recorded.blob, 'voice-note-' + Date.now() + '.' + recorded.extension)}>Send voice note</Button>
        <Button size="sm" disabled={busy} onClick={() => setRecorded(null)}>Discard recording</Button>
      </>}
    </div>}
    {recording && <p role="status" className="text-xs text-muted">Recording. Stops automatically after one minute.</p>}
    {error && <p role="alert" className="text-xs text-danger">{error}</p>}
    {files.isError && <p role="alert" className="text-xs text-danger">Could not load channel files.</p>}
    <ul className="max-h-32 space-y-2 overflow-auto">
      {files.data?.map((file) => <li key={file.id} className="space-y-1 text-xs">
        <a href={file.url} target="_blank" rel="noopener noreferrer" className="block break-all text-brand">{file.filename}</a>
        {file.filename.startsWith('voice-note-') && <audio controls preload="none" aria-label={file.filename} src={file.url} className="max-w-full" />}
      </li>)}
    </ul>
  </section>;
}
