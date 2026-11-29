# Voice PWA — Open Source

Small, fast, framework-free voice communication Progressive Web App with a
Go backend. Vanilla JS frontend, Web Audio API mic recording,
WebSocket real-time voice, PWA installable (manifest + service worker).

## Stack

| Layer | Tech |
|-------|------|
| Frontend | Vanilla JS, HTML5, CSS3 |
| Voice | Web Audio API + WebSocket |
| PWA | `manifest.json` + Service Worker |
| Backend | Go 1.24 + `gorilla/websocket` |
| STT | Groq Whisper (`whisper-large-v3-turbo`) |
| LLM | Groq (`llama-3.1-8b-instant`) |
| TTS | Groq TTS (`canopylabs/orpheus-v1-english`) |

## Quick start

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

Or run directly:
```bash
cd backend
GROQ_API_KEY=*** go run main.go
```

## How it works

1. Press **Record** — Web Audio API captures mic PCM at 16 kHz
2. Audio streams over WebSocket to the Go backend
3. On **Stop**, PCM → WAV → Groq Whisper STT (`whisper-large-v3-turbo`)
4. Transcript → Groq LLM → TTS audio streams back
5. TTS plays automatically in the browser

## Config (env vars)

| Var | Default | Description |
|-----|---------|-------------|
| `GROQ_API_KEY` | *(required)* | Your Groq API key |
| `GROQ_BASE_URL` | `https://api.groq.com/openai/v1` | Groq API base URL |
| `GROQ_STT_MODEL` | `whisper-large-v3-turbo` | STT model |
| `GROQ_LLM_MODEL` | `llama-3.1-8b-instant` | LLM model |
| `GROQ_TTS_MODEL` | `canopylabs/orpheus-v1-english` | TTS model |
| `GROQ_TTS_VOICE` | `troy` | TTS voice |
| `PORT` | `8000` | Backend port |

## License

MIT
