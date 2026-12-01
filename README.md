# Voice PWA — Open Source

Small, fast, framework-free voice communication Progressive Web App with a Go backend. Vanilla JS frontend, Web Audio API mic recording, WebSocket real-time voice, PWA installable (manifest + service worker).

## Stack

| Layer | Tech |
|-------|------|
| Frontend | Vanilla JS, HTML5, CSS3 |
| Voice | Web Audio API + WebSocket |
| PWA | `manifest.json` + Service Worker |
| Backend | Go 1.23 + `gorilla/websocket` |
| STT | Groq Whisper (`whisper-large-v3-turbo`) |
| LLM | Groq (`llama-3.1-8b-instant`) |
| TTS | Groq TTS (`canopylabs/orpheus-v1-english`) |

## Features

- Real-time voice chat via WebSocket (Web Audio API mic → Go backend)
- VAD with adjustable sensitivity & silence threshold (persisted settings)
- IndexedDB chat history — survives page refresh
- Message timestamps + copy-to-clipboard
- PWA installable (manifest + service worker + background sync ready)
- Groq Whisper STT, Llama LLM, Orpheus TTS
- Hermes integration (runs/steer/approve)
- Docker + docker-compose deployment
- Graceful shutdown, connection rate limiting, `/health` & `/ready` endpoints

## Quick start

### Option A: Docker (recommended)

```bash
# 1. Clone
git clone https://github.com/Prakash617/voice-pwa.git
cd voice-pwa

# 2. Configure
cp .env.example .env
# edit .env with your GROQ_API_KEY and optional HERMES_* values

# 3. Run
docker compose up --build

# 4. Open http://localhost:8000
```

### Option B: Local Go

```bash
# 1. Clone
git clone https://github.com/Prakash617/voice-pwa.git
cd voice-pwa/backend

# 2. Build
go build -o voice-pwa-backend .

# 3. Set your Groq API key
export GROQ_API_KEY=your_groq_key_here

# 4. Run
./voice-pwa-backend

# 5. Open http://localhost:8000
```

## Config (env vars)

| Var | Default | Description |
|-----|---------|-------------|
| `GROQ_API_KEY` | *(required)* | Your Groq API key |
| `GROQ_BASE_URL` | `https://api.groq.com/openai/v1` | Groq API base URL |
| `STT_MODEL` | `whisper-large-v3-turbo` | STT model |
| `LLM_MODEL` | `llama-3.1-8b-instant` | LLM model |
| `TTS_MODEL` | `canopylabs/orpheus-v1-english` | TTS model |
| `TTS_VOICE` | `troy` | TTS voice |
| `PORT` | `8000` | Backend port |
| `HERMES_API_URL` | — | Hermes agent base URL |
| `HERMES_API_KEY` | — | Hermes API key |
| `HERMES_MODEL` | `hermes-agent` | Hermes model name |
| `HERMES_SESSION_KEY` | `voice-pwa-main` | Hermes session key |

## Endpoints

| Path | Method | Description |
|------|--------|-------------|
| `/` | GET | Frontend + static assets |
| `/ws` | GET | Voice WebSocket |
| `/ws/voice` | GET | Voice WebSocket (alias) |
| `/health` | GET | Health check JSON |
| `/ready` | GET | Readiness check JSON |

## License

MIT
