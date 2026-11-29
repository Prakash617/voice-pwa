package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"mime/multipart"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/gorilla/websocket"
)

const (
	defaultSampleRate = 16000
	maxAudioSeconds   = 60
	minAudioSeconds   = 0.2

	sttModel = "whisper-large-v3-turbo"
	llmModel = "llama-3.1-8b-instant"
	ttsModel = "canopylabs/orpheus-v1-english"
	ttsVoice = "troy"
	baseURL  = "https://api.groq.com/openai/v1"
)

var (
	groqAPIKey string
	httpClient *http.Client
	upgrader   = websocket.Upgrader{
		CheckOrigin: func(r *http.Request) bool { return true },
	}
)

type historyItem struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

type voiceSession struct {
	ws         *websocket.Conn
	state      string
	capturing  bool
	sampleRate int
	audioBuf   []byte
	history    []historyItem
	turnChan   chan struct{}
}

func newVoiceSession(ws *websocket.Conn) *voiceSession {
	return &voiceSession{
		ws:         ws,
		state:      "idle",
		sampleRate: defaultSampleRate,
		turnChan:   make(chan struct{}, 1),
	}
}

func (s *voiceSession) sendJSON(payload any) error {
	buf, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	return s.ws.WriteMessage(websocket.TextMessage, buf)
}

func (s *voiceSession) setState(state string) error {
	if s.state == state {
		return nil
	}
	s.state = state
	return s.sendJSON(map[string]any{"type": "state", "state": state})
}

func (s *voiceSession) cancelTurn() {
	select {
	case <-s.turnChan:
	default:
	}
}

func (s *voiceSession) signalTurn() {
	select {
	case s.turnChan <- struct{}{}:
	default:
	}
}

func (s *voiceSession) handleStart(msg map[string]any) error {
	s.cancelTurn()
	s.audioBuf = nil
	s.capturing = true
	if v, ok := msg["sampleRate"]; ok {
		if f, ok := v.(float64); ok && int(f) >= 8000 && int(f) <= 48000 {
			s.sampleRate = int(f)
		}
	}
	return s.setState("listening")
}

func (s *voiceSession) appendPCM(chunk []byte) {
	if !s.capturing || len(chunk) == 0 {
		return
	}
	maxBytes := s.sampleRate * 2 * maxAudioSeconds
	if len(s.audioBuf)+len(chunk) > maxBytes {
		chunk = chunk[:maxBytes-len(s.audioBuf)]
	}
	s.audioBuf = append(s.audioBuf, chunk...)
}

func pcm16ToWAV(pcm []byte, sampleRate int) []byte {
	dataSize := len(pcm)
	header := make([]byte, 44)
	copy(header[0:4], []byte("RIFF"))
	binary.LittleEndian.PutUint32(header[4:8], uint32(36+dataSize))
	copy(header[8:12], []byte("WAVE"))
	copy(header[12:16], []byte("fmt "))
	binary.LittleEndian.PutUint32(header[16:20], 16)
	binary.LittleEndian.PutUint16(header[20:22], 1)
	binary.LittleEndian.PutUint16(header[22:24], 1)
	binary.LittleEndian.PutUint32(header[24:28], uint32(sampleRate))
	binary.LittleEndian.PutUint32(header[28:32], uint32(sampleRate*2))
	binary.LittleEndian.PutUint16(header[32:34], 2)
	binary.LittleEndian.PutUint16(header[34:36], 16)
	copy(header[36:40], []byte("data"))
	binary.LittleEndian.PutUint32(header[40:44], uint32(dataSize))
	return append(header, pcm...)
}

func silenceWAV(durationSec float64, sampleRate int) []byte {
	numSamples := int(float64(sampleRate) * durationSec)
	pcm := make([]byte, numSamples*2)
	return pcm16ToWAV(pcm, sampleRate)
}

func transcribeGroq(wavBytes []byte) (string, error) {
	if groqAPIKey == "" {
		return "", nil
	}
	body := &bytes.Buffer{}
	writer := multipart.NewWriter(body)
	part, err := writer.CreateFormFile("file", "audio.wav")
	if err != nil {
		return "", err
	}
	if _, err := part.Write(wavBytes); err != nil {
		return "", err
	}
	writer.WriteField("model", sttModel)
	writer.WriteField("response_format", "json")
	writer.Close()

	req, _ := http.NewRequestWithContext(context.Background(), "POST", baseURL+"/audio/transcriptions", body)
	req.Header.Set("Authorization", "Bearer "+groqAPIKey)
	req.Header.Set("Content-Type", writer.FormDataContentType())

	resp, err := httpClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		b, _ := io.ReadAll(resp.Body)
		return "", fmt.Errorf("stt: %s: %s", resp.Status, string(b))
	}
	var result struct {
		Text string `json:"text"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return "", err
	}
	return strings.TrimSpace(result.Text), nil
}

func llmResponse(userText string, history []historyItem) (string, error) {
	if groqAPIKey == "" {
		return "Echo: " + userText, nil
	}
	messages := []map[string]string{
		{"role": "system", "content": "You are a concise voice assistant. Briefly acknowledge and echo back the user's message in a single natural spoken sentence without markdown."},
	}
	start := len(history) - 10
	if start < 0 {
		start = 0
	}
	for i := start; i < len(history); i++ {
		messages = append(messages, map[string]string{"role": history[i].Role, "content": history[i].Content})
	}
	messages = append(messages, map[string]string{"role": "user", "content": userText})

	payload, _ := json.Marshal(map[string]any{
		"model":       llmModel,
		"messages":    messages,
		"temperature": 0.3,
		"max_tokens":  120,
	})

	req, _ := http.NewRequestWithContext(context.Background(), "POST", baseURL+"/chat/completions", bytes.NewReader(payload))
	req.Header.Set("Authorization", "Bearer "+groqAPIKey)
	req.Header.Set("Content-Type", "application/json")

	resp, err := httpClient.Do(req)
	if err != nil {
		return "Echo: " + userText, nil
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "Echo: " + userText, nil
	}
	var result struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return "Echo: " + userText, nil
	}
	if len(result.Choices) > 0 && result.Choices[0].Message.Content != "" {
		return result.Choices[0].Message.Content, nil
	}
	return "Echo: " + userText, nil
}

func (s *voiceSession) synthesizeTTS(text string) ([]byte, error) {
	if groqAPIKey == "" {
		return nil, fmt.Errorf("GROQ_API_KEY not set")
	}
	payload, _ := json.Marshal(map[string]any{
		"model":           ttsModel,
		"voice":           ttsVoice,
		"input":           text,
		"response_format": "wav",
	})
	req, _ := http.NewRequestWithContext(context.Background(), "POST", baseURL+"/audio/speech", bytes.NewReader(payload))
	req.Header.Set("Authorization", "Bearer "+groqAPIKey)
	req.Header.Set("Content-Type", "application/json")
	resp, err := httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		b, _ := io.ReadAll(resp.Body)
		return nil, fmt.Errorf("tts: %s: %s", resp.Status, string(b))
	}
	return io.ReadAll(resp.Body)
}

func (s *voiceSession) processTurn(pcm []byte, sampleRate int) {
	s.signalTurn()
	defer func() { <-s.turnChan }()

	s.setState("transcribing")
	wav := pcm16ToWAV(pcm, sampleRate)
	transcript, err := transcribeGroq(wav)
	if err != nil {
		log.Printf("STT error: %v", err)
		s.sendJSON(map[string]any{"type": "error", "message": "Transcription failed: " + err.Error()})
		s.setState("idle")
		return
	}
	if transcript == "" {
		if groqAPIKey == "" {
			transcript = "[mock transcript: GROQ_API_KEY not set]"
		} else {
			s.setState("idle")
			return
		}
	}

	s.sendJSON(map[string]any{"type": "transcript", "role": "user", "text": transcript})

	s.setState("thinking")
	reply, _ := llmResponse(transcript, s.history)
	s.history = append(s.history, historyItem{Role: "user", Content: transcript}, historyItem{Role: "assistant", Content: reply})
	if len(s.history) > 20 {
		s.history = s.history[len(s.history)-20:]
	}

	s.sendJSON(map[string]any{"type": "transcript", "role": "assistant", "text": reply})

	ttsAudio, err := s.synthesizeTTS(reply)
	if err != nil || len(ttsAudio) == 0 {
		if err != nil && groqAPIKey != "" {
			log.Printf("TTS error (falling back to browser speech): %v", err)
		}
		s.sendJSON(map[string]any{"type": "tts_fallback", "text": reply})
		s.setState("idle")
		return
	}

	s.setState("speaking")
	s.sendJSON(map[string]any{"type": "audio_start", "format": "wav"})
	if err := s.ws.WriteMessage(websocket.BinaryMessage, ttsAudio); err != nil {
		log.Printf("WS audio write error: %v", err)
	}
	s.sendJSON(map[string]any{"type": "audio_end"})
	s.setState("idle")
}

func wsHandler(w http.ResponseWriter, r *http.Request) {
	ws, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		log.Printf("websocket upgrade: %v", err)
		return
	}
	defer ws.Close()

	session := newVoiceSession(ws)
	session.sendJSON(map[string]any{"type": "state", "state": "idle"})

	for {
		msgType, msg, err := ws.ReadMessage()
		if err != nil {
			break
		}

		if msgType == websocket.BinaryMessage {
			session.appendPCM(msg)
			continue
		}

		if msgType != websocket.TextMessage {
			continue
		}

		var data map[string]any
		if err := json.Unmarshal(msg, &data); err != nil {
			session.sendJSON(map[string]any{"type": "error", "message": "Invalid JSON"})
			continue
		}

		kind, _ := data["type"].(string)
		switch kind {
		case "ping":
			session.sendJSON(map[string]any{"type": "pong"})
		case "start":
			session.handleStart(data)
		case "audio":
			if b64, ok := data["data"].(string); ok && b64 != "" {
				if raw, err := base64.StdEncoding.DecodeString(b64); err == nil {
					session.appendPCM(raw)
				}
			}
		case "commit":
			pcm := session.audioBuf
			session.audioBuf = nil
			session.capturing = false
			minBytes := int(float64(session.sampleRate) * 2 * minAudioSeconds)
			if len(pcm) < minBytes {
				session.setState("idle")
				continue
			}
			session.processTurn(pcm, session.sampleRate)
		case "interrupt":
			session.capturing = false
			session.audioBuf = nil
			session.cancelTurn()
			if session.state == "speaking" {
				session.sendJSON(map[string]any{"type": "audio_end"})
			}
			session.setState("idle")
		case "reset":
			session.capturing = false
			session.audioBuf = nil
			session.cancelTurn()
			session.history = nil
			session.sendJSON(map[string]any{"type": "state", "state": "idle"})
		}
	}
}

func healthHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]any{
		"status":          "ok",
		"groq_configured": groqAPIKey != "",
		"stt_model":       sttModel,
	})
}

func main() {
	groqAPIKey = os.Getenv("GROQ_API_KEY")
	httpClient = &http.Client{Timeout: 60 * time.Second}

	port := os.Getenv("PORT")
	if port == "" {
		port = "8000"
	}

	publicDir := filepath.Join("..", "public")
	srcDir := filepath.Join("..", "src")

	mux := http.NewServeMux()

	mux.HandleFunc("/health", healthHandler)
	mux.HandleFunc("/ws", wsHandler)
	mux.HandleFunc("/ws/voice", wsHandler)

	mux.Handle("/src/", http.StripPrefix("/src", http.FileServer(http.Dir(srcDir))))
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/" {
			http.ServeFile(w, r, filepath.Join(publicDir, r.URL.Path[1:]))
			return
		}
		http.ServeFile(w, r, filepath.Join(publicDir, "index.html"))
	})

	log.Printf("Voice PWA backend listening on :%s", port)
	log.Fatal(http.ListenAndServe(":"+port, mux))
}
