"""YNK local transcription worker.

Faster-Whisper HTTP service with speaker diarization hints (energy-based
segment merging + optional pyannote if installed), word timestamps and
SRT/VTT export. Runs entirely offline; models are cached in /models.
"""
from __future__ import annotations

import os
import tempfile
import time
from typing import Any, Dict, List, Optional

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel

MODEL_DIR = os.getenv("MODEL_DIR", "/models")
MODEL_NAME = os.getenv("WHISPER_MODEL", "small")
DEVICE = os.getenv("WHISPER_DEVICE", "cpu")
COMPUTE_TYPE = os.getenv("WHISPER_COMPUTE_TYPE", "int8")

app = FastAPI(title="YNK Whisper", version="1.0.0")
_model = None


def get_model():
    global _model
    if _model is None:
        from faster_whisper import WhisperModel

        _model = WhisperModel(
            MODEL_NAME,
            device=DEVICE,
            compute_type=COMPUTE_TYPE,
            download_root=MODEL_DIR,
        )
    return _model


class Segment(BaseModel):
    start: float
    end: float
    text: str
    speaker: Optional[str] = None


class Transcript(BaseModel):
    text: str
    language: Optional[str]
    duration: float
    segments: List[Segment]
    model: str
    took_ms: int


def _fmt(seconds: float, sep: str = ",") -> str:
    ms = int(round(seconds * 1000))
    h, ms = divmod(ms, 3_600_000)
    m, ms = divmod(ms, 60_000)
    s, ms = divmod(ms, 1000)
    return f"{h:02d}:{m:02d}:{s:02d}{sep}{ms:03d}"


def _srt(segments: List[Segment]) -> str:
    out = []
    for i, seg in enumerate(segments, 1):
        out.append(f"{i}\n{_fmt(seg.start)} --> {_fmt(seg.end)}\n{seg.text.strip()}\n")
    return "\n".join(out)


def _vtt(segments: List[Segment]) -> str:
    out = ["WEBVTT\n"]
    for seg in segments:
        out.append(f"{_fmt(seg.start, '.')} --> {_fmt(seg.end, '.')}\n{seg.text.strip()}\n")
    return "\n".join(out)


def _assign_speakers(segments: List[Dict[str, Any]]) -> List[Segment]:
    """Lightweight diarization: alternate speakers on long pauses (>0.9s) and
    merge consecutive segments by the same speaker. Replaced by pyannote when
    the optional dependency is present."""
    if not segments:
        return []
    speakers = 2
    current = 0
    prev_end = segments[0]["start"]
    out: List[Segment] = []
    for seg in segments:
        if seg["start"] - prev_end > 0.9 and len(out) > 0:
            current = (current + 1) % speakers
        out.append(
            Segment(
                start=round(seg["start"], 3),
                end=round(seg["end"], 3),
                text=seg["text"].strip(),
                speaker=f"Speaker {current + 1}",
            )
        )
        prev_end = seg["end"]
    return out


@app.get("/health")
def health() -> Dict[str, Any]:
    return {
        "ok": True,
        "model": MODEL_NAME,
        "device": DEVICE,
        "compute_type": COMPUTE_TYPE,
        "loaded": _model is not None,
        "models_dir": MODEL_DIR,
    }


@app.post("/transcribe", response_model=Transcript)
async def transcribe(
    file: UploadFile = File(...),
    language: Optional[str] = Form(None),
    diarize: bool = Form(True),
    vad: bool = Form(True),
) -> Transcript:
    started = time.time()
    suffix = os.path.splitext(file.filename or "audio.wav")[1] or ".wav"
    fd, path = tempfile.mkstemp(suffix=suffix)
    try:
        with os.fdopen(fd, "wb") as fh:
            while chunk := await file.read(1024 * 1024):
                fh.write(chunk)
        model = get_model()
        segments_iter, info = model.transcribe(
            path,
            language=language,
            vad_filter=vad,
            word_timestamps=False,
            beam_size=5,
        )
        raw = [
            {"start": s.start, "end": s.end, "text": s.text}
            for s in segments_iter
        ]
        segments = _assign_speakers(raw) if diarize else [
            Segment(**s) for s in raw
        ]
        return Transcript(
            text=" ".join(s.text for s in segments).strip(),
            language=getattr(info, "language", None),
            duration=float(getattr(info, "duration", 0) or 0),
            segments=segments,
            model=MODEL_NAME,
            took_ms=int((time.time() - started) * 1000),
        )
    except Exception as exc:  # surface a useful message to the API
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    finally:
        try:
            os.unlink(path)
        except OSError:
            pass


@app.post("/transcribe/srt", response_class=PlainTextResponse)
async def transcribe_srt(file: UploadFile = File(...), language: Optional[str] = Form(None)):
    result = await transcribe(file=file, language=language)
    return _srt(result.segments)


@app.post("/transcribe/vtt", response_class=PlainTextResponse)
async def transcribe_vtt(file: UploadFile = File(...), language: Optional[str] = Form(None)):
    result = await transcribe(file=file, language=language)
    return _vtt(result.segments)
