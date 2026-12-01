# Voice PWA — Open Source

Real-time voice & chat Progressive Web App with a Go backend and Next.js + shadcn/ui frontend. Features JWT authentication, ChatGPT-style multi-project conversations, Web Audio API mic recording, WebSocket real-time voice, and full PWA support (manifest + service worker).

## Stack

| Layer | Tech |
|-------|------|
| Frontend | Next.js (App Router), React, TypeScript, Tailwind CSS, shadcn/ui |
| Voice | Web Audio API + WebSocket |
| Storage | IndexedDB (per-project chat stores + settings) |
| PWA | `manifest.json` + Service Worker |
| Backend | Go 1.24 + `gorilla/websocket` + `golang-jwt/jwt/v5` + `bcrypt` |
| STT | Groq Whisper (`whisper-large-v3-turbo`) |
| LLM | Groq (`llama-3.1-8b-instant`) |
| TTS | Groq TTS (`canopylabs/orpheus-v1-english`) |

## Features

- JWT HS256 authentication (`/auth/register`, `/auth/login`, `/auth/me`) with bcrypt password hashing
- Protected app shell and authenticated WebSocket connections (`/ws`, `/ws/voice`)
- ChatGPT-style project sidebar (create, switch, rename, delete projects) with responsive mobile drawer
- Per-project IndexedDB chat history (isolated object store per project ID)
- Real-time voice chat via WebSocket (Web Audio API mic → Go backend)
- VAD with adjustable sensitivity & silence threshold (persisted settings)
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
# edit .env with your JWT_SECRET (required), GROQ_API_KEY, and optional HERMES_* values

# 3. Run
docker compose up -d --build

# 4. Open http://localhost:8000
```

### Option B: Local Go + Next.js

```bash
# 1. Build frontend static export
cd voice-pwa/frontend
npm ci
npm run build

# 2. Build backend
cd ../backend
go build -o voice-pwa-backend .

# 3. Set required env vars
export JWT_SECRET=your_random_secret_here
export GROQ_API_KEY=your_groq_key_here

# 4. Run
./voice-pwa-backend

# 5. Open http://localhost:8000
```

## Config (env vars)

| Var | Default | Description |
|-----|---------|-------------|
| `JWT_SECRET` | *(required)* | Secret key used to sign and verify HS256 JWT tokens |
| `USERS_FILE` | `users.json` | Path to the JSON user store file |
| `CORS_ORIGIN` | `http://localhost:3000,http://127.0.0.1:3000` | Comma-separated allowed CORS origins |
| `FRONTEND_ORIGIN` | `http://localhost:8000` | Additional allowed frontend origin for CORS |
| `GROQ_API_KEY` | — | Your Groq API key |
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

| Path | Method | Auth | Description |
|------|--------|------|-------------|
| `/` | GET | Public | Frontend + static assets |
| `/auth/register` | POST | Public | Register user (`{"email","password"}`), returns `{token, user}` |
| `/auth/login` | POST | Public | Authenticate user (`{"email","password"}`), returns `{token, user}` |
| `/auth/me` | GET | Bearer JWT | Return current authenticated `{user}` |
| `/ws` | GET (WS) | JWT (`Authorization: Bearer` or `?token=` / `?access_token=`) | Voice WebSocket |
| `/ws/voice` | GET (WS) | JWT (`Authorization: Bearer` or `?token=` / `?access_token=`) | Voice WebSocket (alias) |
| `/health` | GET | Public | Health check JSON |
| `/ready` | GET | Public | Readiness check JSON |

## License

MIT
