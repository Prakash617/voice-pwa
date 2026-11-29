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
	groqAPIKey   string
	hermesAPIURL string
	hermesAPIKey string
	hermesModel  string
	httpClient   *http.Client
	hermesClient *http.Client
	upgrader     = websocket.Upgrader{
		CheckOrigin: func(r *http.Request) bool { return true },
	}
)

type historyItem struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

type voiceSession struct {
	ws         *websocket.Conn
	sessionID  string
	state      string
	capturing  bool
	sampleRate int
	audioBuf   []byte
	history    []historyItem
	turnChan   chan struct{}
}

func newSessionID() string {
	return fmt.Sprintf("voice-pwa-%d", time.Now().UnixNano())
}

func newVoiceSession(ws *websocket.Conn) *voiceSession {
	return &voiceSession{
		ws:         ws,
		sessionID:  newSessionID(),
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

func hermesResponse(userText string, sessionID string) (string, error) {
	payload, _ := json.Marshal(map[string]any{
		"model": hermesModel,
		"messages": []map[string]string{
			{
				"role":    "system",
				"content": "You are responding over a live voice call. Keep replies concise, natural, and spoken-friendly without markdown formatting, code blocks, or bullet lists unless asked.",
			},
			{
				"role":    "user",
				"content": userText,
			},
		},
	})

	req, err := http.NewRequestWithContext(context.Background(), "POST", hermesAPIURL+"/chat/completions", bytes.NewReader(payload))
	if err != nil {
		return "", err
	}
	if hermesAPIKey != "" {
		req.Header.Set("Authorization", "Bearer "+hermesAPIKey)
	}
	if sessionID != "" {
		req.Header.Set("X-Hermes-Session-Id", sessionID)
	}
	req.Header.Set("Content-Type", "application/json")

	resp, err := hermesClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		b, _ := io.ReadAll(resp.Body)
		return "", fmt.Errorf("hermes: %s: %s", resp.Status, strings.TrimSpace(string(b)))
	}

	var result struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return "", err
	}
	if len(result.Choices) > 0 && strings.TrimSpace(result.Choices[0].Message.Content) != "" {
		return strings.TrimSpace(result.Choices[0].Message.Content), nil
	}
	return "", fmt.Errorf("hermes returned empty response")
}

func sanitizeForTTS(text string) string {
	r := strings.NewReplacer("**", "", "__", "", "`", "", "#", "")
	cleaned := strings.TrimSpace(r.Replace(text))
	const maxRunes = 900
	runes := []rune(cleaned)
	if len(runes) > maxRunes {
		cleaned = string(runes[:maxRunes])
	}
	return cleaned
}

func (s *voiceSession) synthesizeTTS(text string) ([]byte, error) {
	if groqAPIKey == "" {
		return nil, fmt.Errorf("GROQ_API_KEY not set")
	}
	spoken := sanitizeForTTS(text)
	if spoken == "" {
		return nil, fmt.Errorf("empty tts text")
	}
	payload, _ := json.Marshal(map[string]any{
		"model":           ttsModel,
		"voice":           ttsVoice,
		"input":           spoken,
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

func (s *voiceSession) processTextTurn(transcript string, speak bool) {
	transcript = strings.TrimSpace(transcript)
	if transcript == "" {
		s.setState("idle")
		return
	}

	s.sendJSON(map[string]any{"type": "transcript", "role": "user", "text": transcript})

	s.setState("thinking")
	var reply string
	var err error
	if hermesAPIURL != "" {
		reply, err = hermesResponse(transcript, s.sessionID)
		if err != nil {
			log.Printf("Hermes error: %v", err)
			s.sendJSON(map[string]any{"type": "error", "message": "Hermes error: " + err.Error()})
			s.setState("idle")
			return
		}
	} else {
		reply, _ = llmResponse(transcript, s.history)
	}
	s.history = append(s.history, historyItem{Role: "user", Content: transcript}, historyItem{Role: "assistant", Content: reply})
	if len(s.history) > 20 {
		s.history = s.history[len(s.history)-20:]
	}

	s.sendJSON(map[string]any{"type": "transcript", "role": "assistant", "text": reply})

	if !speak {
		s.setState("idle")
		return
	}

	ttsAudio, err := s.synthesizeTTS(reply)
	if err != nil || len(ttsAudio) == 0 {
		if err != nil && groqAPIKey != "" {
			log.Printf("TTS error (falling back to browser speech): %v", err)
		}
		s.sendJSON(map[string]any{"type": "tts_fallback", "text": sanitizeForTTS(reply)})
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

	s.processTextTurn(transcript, true)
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
		case "text":
			text, _ := data["text"].(string)
			text = strings.TrimSpace(text)
			if text == "" {
				continue
			}
			speak := true
			if v, ok := data["speak"].(bool); ok {
				speak = v
			}
			session.capturing = false
			session.audioBuf = nil
			session.signalTurn()
			session.processTextTurn(text, speak)
			<-session.turnChan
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
			session.sessionID = newSessionID()
			session.sendJSON(map[string]any{"type": "state", "state": "idle"})
		}
	}
}

func healthHandler(w http.ResponseWriter, r *http.Request) {
	backend := "groq"
	if hermesAPIURL != "" {
		backend = "hermes"
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]any{
		"status":            "ok",
		"backend":           backend,
		"hermes_configured": hermesAPIURL != "",
		"groq_configured":   groqAPIKey != "",
		"stt_model":         sttModel,
	})
}

func main() {
	groqAPIKey = os.Getenv("GROQ_API_KEY")
	hermesAPIURL = strings.TrimRight(os.Getenv("HERMES_API_URL"), "/")
	hermesAPIKey = os.Getenv("HERMES_API_KEY")
	hermesModel = os.Getenv("HERMES_MODEL")
	if hermesModel == "" {
		hermesModel = "hermes-agent"
	}
	httpClient = &http.Client{Timeout: 60 * time.Second}
	hermesClient = &http.Client{Timeout: 180 * time.Second}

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
