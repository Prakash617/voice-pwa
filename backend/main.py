import asyncio
import contextlib
import functools
import json
import logging
import math
import os
import re
import struct
import zlib
from pathlib import Path
from typing import AsyncIterator

import httpx
import uvicorn
from fastapi import FastAPI, Response, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

logging.basicConfig(level=os.getenv("LOG_LEVEL", "INFO"))
log = logging.getLogger("voice-pwa")

BASE_DIR = Path(__file__).resolve().parent.parent
PUBLIC_DIR = BASE_DIR / "public"
SRC_DIR = BASE_DIR / "src"

GROQ_API_KEY = os.getenv("GROQ_API_KEY", "")
GROQ_BASE_URL = os.getenv("GROQ_BASE_URL", "https://api.groq.com/openai/v1")
GROQ_STT_MODEL = os.getenv("GROQ_STT_MODEL", "whisper-large-v3-turbo")
STT_LANGUAGE = os.getenv("STT_LANGUAGE", "")

HERMES_API_URL = os.getenv("HERMES_API_URL", "http://127.0.0.1:8642/v1")
HERMES_API_KEY = os.getenv("HERMES_API_KEY", "")
HERMES_MODEL = os.getenv("HERMES_MODEL", "hermes-agent")
HERMES_SYSTEM_PROMPT = os.getenv(
    "HERMES_SYSTEM_PROMPT",
    "You are Hermes, a concise real-time voice assistant. Reply in brief, natural spoken sentences without markdown or lists.",
)

TTS_BASE_URL = os.getenv("TTS_BASE_URL", GROQ_BASE_URL)
TTS_API_KEY = os.getenv("TTS_API_KEY", GROQ_API_KEY)
TTS_MODEL = os.getenv("TTS_MODEL", "canopylabs/orpheus-v1-english")
TTS_VOICE = os.getenv("TTS_VOICE", "troy")
TTS_FORMAT = os.getenv("TTS_FORMAT", "wav").lower()
TTS_MAX_CHARS = int(os.getenv("TTS_MAX_CHARS", "190"))

MAX_HISTORY = int(os.getenv("MAX_HISTORY", "20"))
MAX_AUDIO_SECONDS = int(os.getenv("MAX_AUDIO_SECONDS", "60"))
MIN_AUDIO_SECONDS = 0.25

MIME_MAP = {
    "wav": "audio/wav",
    "mp3": "audio/mpeg",
    "opus": "audio/opus",
    "ogg": "audio/ogg",
    "flac": "audio/flac",
}
TTS_MIME = MIME_MAP.get(TTS_FORMAT, "audio/wav")

_SENTENCE_SPLIT_RE = re.compile(r"(?<=[.!?])\s+|\n+")
_MD_LINK_RE = re.compile(r"\[([^\]]+)\]\([^)]+\)")
_MD_STRIP_RE = re.compile(r"[`*_~#]+")
_HAS_WORD_RE = re.compile(r"\w")


def _endpoint(base: str, suffix: str) -> str:
    base = base.rstrip("/")
    return base if base.endswith(suffix) else f"{base}{suffix}"


def _pcm16_to_wav(pcm: bytes, sample_rate: int = 16000) -> bytes:
    channels, bits = 1, 16
    byte_rate = sample_rate * channels * bits // 8
    block_align = channels * bits // 8
    header = struct.pack(
        "<4sI4s4sIHHIIHH4sI",
        b"RIFF",
        36 + len(pcm),
        b"WAVE",
        b"fmt ",
        16,
        1,
        channels,
        sample_rate,
        byte_rate,
        block_align,
        bits,
        b"data",
        len(pcm),
    )
    return header + pcm


def _clean_for_tts(text: str) -> str:
    text = _MD_LINK_RE.sub(r"\1", text)
    text = _MD_STRIP_RE.sub("", text)
    return " ".join(text.split())


def _split_long(text: str, limit: int) -> list[str]:
    parts: list[str] = []
    cur = text.strip()
    while len(cur) > limit:
        cut = max(cur.rfind(", ", 0, limit), cur.rfind("; ", 0, limit), cur.rfind(" ", 0, limit))
        if cut <= 0:
            cut = limit
        parts.append(cur[:cut].strip())
        cur = cur[cut:].lstrip(" ,;")
    if cur:
        parts.append(cur)
    return parts


def _pop_tts_chunks(buf: str, limit: int, flush: bool = False) -> tuple[list[str], str]:
    ready: list[str] = []
    pieces = _SENTENCE_SPLIT_RE.split(buf)
    tail = "" if flush else pieces.pop()

    for piece in pieces:
        cleaned = _clean_for_tts(piece)
        if _HAS_WORD_RE.search(cleaned):
            ready.extend(_split_long(cleaned, limit))

    if not flush and len(tail) >= limit:
        cleaned = _clean_for_tts(tail)
        while len(cleaned) >= limit:
            cut = max(cleaned.rfind(", ", 0, limit), cleaned.rfind("; ", 0, limit), cleaned.rfind(" ", 0, limit))
            if cut <= 0:
                break
            head = cleaned[:cut].strip()
            if _HAS_WORD_RE.search(head):
                ready.append(head)
            cleaned = cleaned[cut:].lstrip(" ,;")
        tail = cleaned

    return ready, tail


def _png_chunk(tag: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)


@functools.lru_cache(maxsize=4)
def _make_icon_png(size: int) -> bytes:
    bg = bytes((11, 15, 23))
    ring = bytes((56, 189, 248))
    core = bytes((224, 242, 254))
    cx = size // 2
    r_out2 = int((size * 0.36) ** 2)
    r_in2 = int((size * 0.27) ** 2)
    r_core2 = int((size * 0.14) ** 2)

    rows = bytearray()
    for y in range(size):
        row = bytearray(bg * size)
        dy2 = (y - cx) ** 2
        if dy2 < r_out2:
            dx = math.isqrt(r_out2 - dy2)
            x0, x1 = max(0, cx - dx), min(size, cx + dx + 1)
            row[x0 * 3 : x1 * 3] = ring * (x1 - x0)
        if dy2 < r_in2:
            dx = math.isqrt(r_in2 - dy2)
            x0, x1 = max(0, cx - dx), min(size, cx + dx + 1)
            row[x0 * 3 : x1 * 3] = bg * (x1 - x0)
        if dy2 < r_core2:
            dx = math.isqrt(r_core2 - dy2)
            x0, x1 = max(0, cx - dx), min(size, cx + dx + 1)
            row[x0 * 3 : x1 * 3] = core * (x1 - x0)
        rows.append(0)
        rows.extend(row)

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + _png_chunk(b"IHDR", ihdr) + _png_chunk(b"IDAT", zlib.compress(bytes(rows), 6)) + _png_chunk(b"IEND", b"")


async def transcribe_groq(client: httpx.AsyncClient, wav_bytes: bytes) -> str:
    if not GROQ_API_KEY:
        raise RuntimeError("GROQ_API_KEY is not configured")
    data = {"model": GROQ_STT_MODEL, "response_format": "json"}
    if STT_LANGUAGE:
        data["language"] = STT_LANGUAGE
    resp = await client.post(
        _endpoint(GROQ_BASE_URL, "/audio/transcriptions"),
        headers={"Authorization": f"Bearer {GROQ_API_KEY}"},
        data=data,
        files={"file": ("audio.wav", wav_bytes, "audio/wav")},
        timeout=httpx.Timeout(30.0, connect=10.0),
    )
    if resp.status_code >= 400:
        raise RuntimeError(f"Groq STT failed ({resp.status_code})")
    return resp.json().get("text", "").strip()


async def stream_hermes(client: httpx.AsyncClient, messages: list[dict[str, str]]) -> AsyncIterator[str]:
    headers = {"Content-Type": "application/json"}
    if HERMES_API_KEY:
        headers["Authorization"] = f"Bearer {HERMES_API_KEY}"
    payload = {"model": HERMES_MODEL, "messages": messages, "stream": True}

    async with client.stream(
        "POST",
        _endpoint(HERMES_API_URL, "/chat/completions"),
        headers=headers,
        json=payload,
        timeout=httpx.Timeout(60.0, connect=10.0),
    ) as resp:
        if resp.status_code >= 400:
            await resp.aread()
            raise RuntimeError(f"Hermes request failed ({resp.status_code})")

        ctype = resp.headers.get("content-type", "")
        if "application/json" in ctype:
            body = json.loads(await resp.aread())
            content = body.get("choices", [{}])[0].get("message", {}).get("content", "")
            if content:
                yield content
            return

        async for line in resp.aiter_lines():
            if not line.startswith("data:"):
                continue
            raw = line[5:].strip()
            if not raw or raw == "[DONE]":
                if raw == "[DONE]":
                    break
                continue
            try:
                chunk = json.loads(raw)
            except json.JSONDecodeError:
                continue
            choice = (chunk.get("choices") or [{}])[0]
            delta = (choice.get("delta") or {}).get("content") or choice.get("text")
            if delta:
                yield delta


async def synthesize_tts(client: httpx.AsyncClient, text: str) -> bytes | None:
    if not TTS_API_KEY or not text.strip():
        return None
    try:
        resp = await client.post(
            _endpoint(TTS_BASE_URL, "/audio/speech"),
            headers={"Authorization": f"Bearer {TTS_API_KEY}", "Content-Type": "application/json"},
            json={
                "model": TTS_MODEL,
                "voice": TTS_VOICE,
                "input": text,
                "response_format": TTS_FORMAT,
            },
            timeout=httpx.Timeout(30.0, connect=10.0),
        )
        if resp.status_code >= 400:
            log.warning("TTS failed (%s): %s", resp.status_code, resp.text[:160])
            return None
        return resp.content
    except Exception as exc:
        log.warning("TTS error: %s", exc)
        return None


@contextlib.asynccontextmanager
async def lifespan(app: FastAPI):
    limits = httpx.Limits(max_connections=40, max_keepalive_connections=20)
    app.state.http = httpx.AsyncClient(limits=limits)
    try:
        yield
    finally:
        await app.state.http.aclose()


app = FastAPI(title="Hermes Voice PWA", lifespan=lifespan)

origins = [o.strip() for o in os.getenv("ALLOWED_ORIGINS", "").split(",") if o.strip()]
if origins:
    app.add_middleware(CORSMiddleware, allow_origins=origins, allow_methods=["*"], allow_headers=["*"])

app.mount("/src", StaticFiles(directory=SRC_DIR), name="src")


@app.get("/health")
async def health():
    return {"status": "ok"}


@app.get("/")
async def index():
    return FileResponse(PUBLIC_DIR / "index.html", headers={"Cache-Control": "no-cache"})


@app.get("/manifest.json")
async def manifest():
    return FileResponse(PUBLIC_DIR / "manifest.json", media_type="application/manifest+json")


@app.get("/sw.js")
async def service_worker():
    return FileResponse(
        PUBLIC_DIR / "sw.js",
        media_type="application/javascript",
        headers={"Service-Worker-Allowed": "/", "Cache-Control": "no-cache"},
    )


@app.get("/icon-{size}.png")
async def pwa_icon(size: int):
    if size not in (192, 512):
        return Response(status_code=404)
    return Response(
        content=_make_icon_png(size),
        media_type="image/png",
        headers={"Cache-Control": "public, max-age=86400"},
    )


@app.websocket("/ws/voice")
async def voice_ws(ws: WebSocket):
    await ws.accept()
    client: httpx.AsyncClient = ws.app.state.http
    send_lock = asyncio.Lock()
    history: list[dict[str, str]] = []
    audio_buf = bytearray()
    recording = False
    sample_rate = 16000
    turn_task: asyncio.Task | None = None

    async def send_json(payload: dict):
        async with send_lock:
            await ws.send_json(payload)

    async def send_bytes(data: bytes):
        async with send_lock:
            await ws.send_bytes(data)

    async def cancel_turn():
        nonlocal turn_task
        if turn_task and not turn_task.done():
            turn_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await turn_task
        turn_task = None

    async def run_turn(pcm: bytes, sr: int):
        tts_tasks: set[asyncio.Task] = set()
        tts_queue: asyncio.Queue[tuple[str, asyncio.Task] | None] = asyncio.Queue(maxsize=4)
        audio_started = False

        async def tts_sender():
            nonlocal audio_started
            while True:
                item = await tts_queue.get()
                if item is None:
                    break
                sentence, task = item
                audio = await task
                if audio:
                    if not audio_started:
                        audio_started = True
                        await send_json({"type": "state", "state": "speaking"})
                        await send_json({"type": "audio_start", "mime": TTS_MIME})
                    await send_bytes(audio)
                else:
                    await send_json({"type": "tts_fallback", "text": sentence})
            if audio_started:
                await send_json({"type": "audio_end"})

        sender_task = asyncio.create_task(tts_sender())
        tts_tasks.add(sender_task)
        try:
            await send_json({"type": "state", "state": "transcribing"})
            user_text = await transcribe_groq(client, _pcm16_to_wav(pcm, sr))
            if not _HAS_WORD_RE.search(user_text):
                await tts_queue.put(None)
                await sender_task
                await send_json({"type": "state", "state": "idle"})
                return

            history.append({"role": "user", "content": user_text})
            del history[:-MAX_HISTORY]
            await send_json({"type": "transcript", "role": "user", "text": user_text})
            await send_json({"type": "state", "state": "thinking"})

            messages = [{"role": "system", "content": HERMES_SYSTEM_PROMPT}, *history]
            reply_parts: list[str] = []
            sentence_buf = ""

            async for delta in stream_hermes(client, messages):
                reply_parts.append(delta)
                sentence_buf += delta
                await send_json({"type": "assistant_delta", "text": delta})

                chunks, sentence_buf = _pop_tts_chunks(sentence_buf, TTS_MAX_CHARS)
                for chunk in chunks:
                    if sender_task.done():
                        break
                    t = asyncio.create_task(synthesize_tts(client, chunk))
                    tts_tasks.add(t)
                    t.add_done_callback(tts_tasks.discard)
                    await tts_queue.put((chunk, t))

            tail_chunks, _ = _pop_tts_chunks(sentence_buf, TTS_MAX_CHARS, flush=True)
            for chunk in tail_chunks:
                t = asyncio.create_task(synthesize_tts(client, chunk))
                tts_tasks.add(t)
                t.add_done_callback(tts_tasks.discard)
                await tts_queue.put((chunk, t))

            await tts_queue.put(None)
            await sender_task

            full_reply = "".join(reply_parts).strip()
            if full_reply:
                history.append({"role": "assistant", "content": full_reply})
                del history[:-MAX_HISTORY]
                await send_json({"type": "transcript", "role": "assistant", "text": full_reply})

            await send_json({"type": "state", "state": "idle"})
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            log.exception("Voice turn error")
            with contextlib.suppress(Exception):
                await send_json({"type": "error", "message": str(exc)})
                await send_json({"type": "state", "state": "idle"})
        finally:
            for t in list(tts_tasks):
                if not t.done():
                    t.cancel()
            if tts_tasks:
                await asyncio.gather(*tts_tasks, return_exceptions=True)

    try:
        while True:
            packet = await ws.receive()
            if packet["type"] == "websocket.disconnect":
                break

            if packet.get("bytes") is not None:
                if recording:
                    max_bytes = sample_rate * 2 * MAX_AUDIO_SECONDS
                    if len(audio_buf) < max_bytes:
                        audio_buf.extend(packet["bytes"][: max_bytes - len(audio_buf)])
                continue

            raw_text = packet.get("text")
            if not raw_text:
                continue
            try:
                msg = json.loads(raw_text)
            except json.JSONDecodeError:
                continue

            mtype = msg.get("type")
            if mtype == "ping":
                await send_json({"type": "pong"})
            elif mtype == "start":
                await cancel_turn()
                sample_rate = max(8000, min(48000, int(msg.get("sampleRate", 16000))))
                audio_buf.clear()
                recording = True
                await send_json({"type": "state", "state": "listening"})
            elif mtype == "commit":
                recording = False
                pcm = bytes(audio_buf)
                audio_buf.clear()
                if len(pcm) < int(sample_rate * 2 * MIN_AUDIO_SECONDS):
                    await send_json({"type": "state", "state": "idle"})
                    continue
                await cancel_turn()
                turn_task = asyncio.create_task(run_turn(pcm, sample_rate))
            elif mtype == "interrupt":
                recording = False
                audio_buf.clear()
                await cancel_turn()
                await send_json({"type": "state", "state": "idle"})
            elif mtype == "reset":
                recording = False
                audio_buf.clear()
                history.clear()
                await cancel_turn()
                await send_json({"type": "state", "state": "idle"})
    except WebSocketDisconnect:
        pass
    finally:
        await cancel_turn()


if __name__ == "__main__":
    uvicorn.run(
        app,
        host=os.getenv("HOST", "0.0.0.0"),
        port=int(os.getenv("PORT", "8000")),
        ws_ping_interval=30,
        ws_ping_timeout=30,
    )
