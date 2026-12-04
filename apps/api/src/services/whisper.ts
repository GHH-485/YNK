import { env } from '../env';

export interface WhisperSegment {
  start: number;
  end: number;
  text: string;
  speaker?: string;
}

export interface WhisperResult {
  text: string;
  language?: string;
  duration?: number;
  segments: WhisperSegment[];
  model?: string;
}

export async function transcribe(
  buffer: Buffer,
  filename: string,
  options: { language?: string; diarize?: boolean } = {},
): Promise<WhisperResult> {
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(buffer)]), filename);
  if (options.language) form.append('language', options.language);
  form.append('diarize', options.diarize === false ? 'false' : 'true');

  const res = await fetch(`${env.WHISPER_URL}/transcribe`, { method: 'POST', body: form });
  if (!res.ok) {
    throw new Error(`Whisper transcription failed (${res.status}): ${await res.text()}`);
  }
  return (await res.json()) as WhisperResult;
}

export async function whisperHealth(): Promise<{ ok: boolean; model?: string; device?: string }> {
  try {
    const res = await fetch(`${env.WHISPER_URL}/health`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return { ok: false };
    const data = (await res.json()) as Record<string, unknown>;
    return { ok: true, ...data } as any;
  } catch {
    return { ok: false };
  }
}
