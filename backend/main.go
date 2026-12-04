package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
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
	groqAPIKey       string
	hermesAPIURL     string
	hermesAPIKey     string
	hermesModel      string
	hermesSessionKey string
	httpClient       *http.Client
	hermesStreamHTTP *http.Client
	upgrader         = websocket.Upgrader{
		CheckOrigin: func(r *http.Request) bool { return true },
	}

	logger         = slog.New(slog.NewTextHandler(os.Stderr, nil))
	activeConns    int64
	maxConns       = 200
	connRateLimit  = make(chan struct{}, 50)

	// logHub broadcasts live terminal/tool/sub-agent log lines to all
	// connected clients (voice WebSocket + SSE /logs/stream).
	logHub      *logHubType
)

const (
	maxLogEntries = 2000
)

// logEntry is a single structured log line.
type logEntry struct {
	Ts     string `json:"ts"`
	Level  string `json:"level"` // info, warn, error, debug
	Source string `json:"source"` // e.g. hermes, antigravity, opencode, terminal, system
	Msg    string `json:"msg"`
}

// logHubType fans out log entries to subscriber channels and keeps a ring buffer.
type logHubType struct {
	mu        sync.RWMutex
	subs      map[chan logEntry]struct{}
	buffer    []logEntry
	bufHead   int
	bufCount  int
}

// Log writes a structured entry to the hub and fans it out to all subscribers.
func (h *logHubType) Log(level, source, msg string) {
	entry := logEntry{
		Ts:     time.Now().UTC().Format(time.RFC3339Nano),
		Level:  level,
		Source: source,
		Msg:    msg,
	}
	h.mu.Lock()
	if h.buffer == nil {
		h.buffer = make([]logEntry, maxLogEntries)
	}
	h.buffer[h.bufHead] = entry
	h.bufHead = (h.bufHead + 1) % maxLogEntries
	if h.bufCount < maxLogEntries {
		h.bufCount++
	}
	subs := make([]chan logEntry, 0, len(h.subs))
	for ch := range h.subs {
		subs = append(subs, ch)
	}
	h.mu.Unlock()

	for _, ch := range subs {
		select {
		case ch <- entry:
		default: // don't block on a slow subscriber
		}
	}
}

// subscribe returns a channel that receives new log entries.
func (h *logHubType) subscribe() chan logEntry {
	ch := make(chan logEntry, 64)
	h.mu.Lock()
	h.subs[ch] = struct{}{}
	h.mu.Unlock()
	return ch
}

// unsubscribe removes a subscriber channel.
func (h *logHubType) unsubscribe(ch chan logEntry) {
	h.mu.Lock()
	delete(h.subs, ch)
	close(ch)
	h.mu.Unlock()
}

// recent returns the last n buffered entries in chronological order.
func (h *logHubType) recent(n int) []logEntry {
	h.mu.RLock()
	defer h.mu.RUnlock()
	if h.bufCount == 0 {
		return []logEntry{}
	}
	n = min(n, h.bufCount)
	out := make([]logEntry, 0, n)
	// buffer is circular: oldest is at bufHead (mod) when full, else at 0.
	start := 0
	if h.bufCount == maxLogEntries {
		start = h.bufHead
	}
	for i := 0; i < n; i++ {
		idx := (start + i) % maxLogEntries
		out = append(out, h.buffer[idx])
	}
	return out
}

type historyItem struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

type voiceSession struct {
	ws         *websocket.Conn
	wsMu       sync.Mutex
	mu         sync.Mutex
	sessionKey string
	state      string
	capturing  bool
	sampleRate int
	audioBuf   []byte
	history    []historyItem

	activeRunID string
	runCancel   context.CancelFunc
}

func newVoiceSession(ws *websocket.Conn) *voiceSession {
	return &voiceSession{
		ws:         ws,
		sessionKey: hermesSessionKey,
		state:      "idle",
		sampleRate: defaultSampleRate,
	}
}

func (s *voiceSession) sendJSON(payload any) error {
	buf, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	s.wsMu.Lock()
	defer s.wsMu.Unlock()
	return s.ws.WriteMessage(websocket.TextMessage, buf)
}

func (s *voiceSession) sendBinary(data []byte) error {
	s.wsMu.Lock()
	defer s.wsMu.Unlock()
	return s.ws.WriteMessage(websocket.BinaryMessage, data)
}

func (s *voiceSession) setState(state string) error {
	s.mu.Lock()
	if s.state == state {
		s.mu.Unlock()
		return nil
	}
	s.state = state
	s.mu.Unlock()
	return s.sendJSON(map[string]any{"type": "state", "state": state})
}

func (s *voiceSession) getActiveRun() (string, context.CancelFunc) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.activeRunID, s.runCancel
}

func (s *voiceSession) setActiveRun(runID string, cancel context.CancelFunc) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.activeRunID = runID
	s.runCancel = cancel
}

func (s *voiceSession) clearActiveRun(runID string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.activeRunID == runID {
		s.activeRunID = ""
		s.runCancel = nil
	}
}

func (s *voiceSession) handleStart(msg map[string]any) error {
	s.stopActiveRun()
	s.mu.Lock()
	s.audioBuf = nil
	s.capturing = true
	if v, ok := msg["sampleRate"]; ok {
		if f, ok := v.(float64); ok && int(f) >= 8000 && int(f) <= 48000 {
			s.sampleRate = int(f)
		}
	}
	s.mu.Unlock()
	return s.setState("listening")
}

func (s *voiceSession) appendPCM(chunk []byte) {
	s.mu.Lock()
	defer s.mu.Unlock()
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
		{"role": "system", "content": "You are a concise voice assistant. Reply naturally without markdown."},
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
		"max_tokens":  180,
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

// ---------- Hermes Gateway /v1/runs Control API ----------

func hermesRequest(ctx context.Context, method, path string, body any, sessionKey string) (*http.Request, error) {
	var reader io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		reader = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, hermesAPIURL+path, reader)
	if err != nil {
		return nil, err
	}
	if hermesAPIKey != "" {
		req.Header.Set("Authorization", "Bearer "+hermesAPIKey)
	}
	if sessionKey != "" {
		req.Header.Set("X-Hermes-Session-Key", sessionKey)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	return req, nil
}

func hermesCreateRun(ctx context.Context, inputText, sessionKey string) (string, error) {
	body := map[string]any{
		"input": inputText,
	}
	if hermesModel != "" {
		body["model"] = hermesModel
	}
	req, err := hermesRequest(ctx, "POST", "/runs", body, sessionKey)
	if err != nil {
		return "", err
	}
	resp, err := httpClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		b, _ := io.ReadAll(resp.Body)
		return "", fmt.Errorf("hermes run create: %s: %s", resp.Status, strings.TrimSpace(string(b)))
	}
	var out struct {
		RunID string `json:"run_id"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return "", err
	}
	if out.RunID == "" {
		return "", fmt.Errorf("hermes returned empty run_id")
	}
	return out.RunID, nil
}

func hermesStopRun(runID string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	req, err := hermesRequest(ctx, "POST", "/runs/"+runID+"/stop", map[string]any{}, "")
	if err != nil {
		return err
	}
	resp, err := httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	return nil
}

func hermesSteerRun(runID, text string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	req, err := hermesRequest(ctx, "POST", "/runs/"+runID+"/steer", map[string]any{"input": text}, "")
	if err != nil {
		return err
	}
	resp, err := httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		b, _ := io.ReadAll(resp.Body)
		return fmt.Errorf("steer failed (%s): %s", resp.Status, strings.TrimSpace(string(b)))
	}
	return nil
}

func hermesApproveRun(runID, choice, requestID string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	payload := map[string]any{"choice": choice}
	if requestID != "" {
		payload["request_id"] = requestID
	}
	req, err := hermesRequest(ctx, "POST", "/runs/"+runID+"/approval", payload, "")
	if err != nil {
		return err
	}
	resp, err := httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		b, _ := io.ReadAll(resp.Body)
		return fmt.Errorf("approval failed (%s): %s", resp.Status, strings.TrimSpace(string(b)))
	}
	return nil
}

func (s *voiceSession) stopActiveRun() {
	runID, cancel := s.getActiveRun()
	if runID != "" {
		go func(id string) {
			if err := hermesStopRun(id); err != nil {
				logger.Error("Hermes stop run %s error: %v", id, err)
			}
		}(runID)
	}
	if cancel != nil {
		cancel()
	}
}

func (s *voiceSession) streamHermesRun(ctx context.Context, runID string, speak bool) {
	defer s.clearActiveRun(runID)

	req, err := hermesRequest(ctx, "GET", "/runs/"+runID+"/events", nil, "")
	if err != nil {
		s.sendJSON(map[string]any{"type": "error", "message": "Hermes stream error: " + err.Error()})
		s.setState("idle")
		return
	}
	req.Header.Set("Accept", "text/event-stream")

	resp, err := hermesStreamHTTP.Do(req)
	if err != nil {
		if ctx.Err() == nil {
			s.sendJSON(map[string]any{"type": "error", "message": "Hermes stream error: " + err.Error()})
		}
		s.setState("idle")
		return
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		b, _ := io.ReadAll(resp.Body)
		s.sendJSON(map[string]any{"type": "error", "message": fmt.Sprintf("Hermes events %s: %s", resp.Status, strings.TrimSpace(string(b)))})
		s.setState("idle")
		return
	}

	scanner := bufio.NewScanner(resp.Body)
	scanner.Buffer(make([]byte, 64*1024), 4*1024*1024)

	var replyBuilder strings.Builder
	var finalOutput string
	var terminalStatus string

	for scanner.Scan() {
		line := scanner.Text()
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		raw := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if raw == "" {
			continue
		}
		var ev map[string]any
		if err := json.Unmarshal([]byte(raw), &ev); err != nil {
			continue
		}
		eventName, _ := ev["event"].(string)
		switch eventName {
		case "message.delta":
			if delta, ok := ev["delta"].(string); ok && delta != "" {
				replyBuilder.WriteString(delta)
				s.sendJSON(map[string]any{"type": "assistant_delta", "text": delta})
			}
		case "tool.started":
			toolName, _ := ev["tool"].(string)
			preview, _ := ev["preview"].(string)
			callID, _ := ev["tool_call_id"].(string)
			s.sendJSON(map[string]any{
				"type":         "tool",
				"status":       "started",
				"tool":         toolName,
				"preview":      preview,
				"tool_call_id": callID,
			})
			logHub.Log("info", "hermes", fmt.Sprintf("tool.started %s: %s (call=%s)", toolName, preview, callID))
		case "tool.completed":
			toolName, _ := ev["tool"].(string)
			callID, _ := ev["tool_call_id"].(string)
			isErr, _ := ev["error"].(bool)
			s.sendJSON(map[string]any{
				"type":         "tool",
				"status":       "completed",
				"tool":         toolName,
				"error":        isErr,
				"tool_call_id": callID,
			})
			if isErr {
				logHub.Log("error", "hermes", fmt.Sprintf("tool.completed %s (call=%s) errored", toolName, callID))
			} else {
				logHub.Log("info", "hermes", fmt.Sprintf("tool.completed %s (call=%s)", toolName, callID))
			}
		case "approval.request":
			s.sendJSON(map[string]any{
				"type":        "approval_request",
				"run_id":      runID,
				"request_id":  ev["request_id"],
				"command":     ev["command"],
				"description": ev["description"],
				"choices":     ev["choices"],
			})
		case "approval.responded":
			s.sendJSON(map[string]any{
				"type":       "approval_resolved",
				"run_id":     runID,
				"request_id": ev["request_id"],
				"choice":     ev["choice"],
			})
		case "run.completed":
			terminalStatus = "completed"
			if out, ok := ev["output"].(string); ok && out != "" {
				finalOutput = out
			}
			logHub.Log("info", "hermes", "run.completed")
		case "run.failed":
			terminalStatus = "failed"
			errMsg, _ := ev["error"].(string)
			if errMsg == "" {
				errMsg = "Hermes run failed"
			}
			logHub.Log("error", "hermes", fmt.Sprintf("run.failed: %s", errMsg))
			s.sendJSON(map[string]any{"type": "error", "message": errMsg})
		case "run.cancelled", "run.interrupted":
			terminalStatus = "cancelled"
			logHub.Log("warn", "hermes", "run.cancelled")
			s.sendJSON(map[string]any{"type": "system", "text": "Stopped."})
		}
		if terminalStatus != "" {
			break
		}
	}

	reply := strings.TrimSpace(replyBuilder.String())
	if reply == "" {
		reply = strings.TrimSpace(finalOutput)
	}

	if terminalStatus == "failed" || terminalStatus == "cancelled" {
		s.setState("idle")
		return
	}

	if reply != "" {
		s.sendJSON(map[string]any{"type": "transcript", "role": "assistant", "text": reply})
		if speak {
			s.speakReply(reply)
			return
		}
	}
	s.setState("idle")
}

// ---------- TTS ----------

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

func (s *voiceSession) speakReply(reply string) {
	ttsAudio, err := s.synthesizeTTS(reply)
	if err != nil || len(ttsAudio) == 0 {
		if err != nil && groqAPIKey != "" {
			logger.Error("TTS error (falling back to browser speech): %v", err)
		}
		s.sendJSON(map[string]any{"type": "tts_fallback", "text": sanitizeForTTS(reply)})
		s.setState("idle")
		return
	}

	s.setState("speaking")
	s.sendJSON(map[string]any{"type": "audio_start", "format": "wav"})
	if err := s.sendBinary(ttsAudio); err != nil {
		logger.Error("WS audio write error: %v", err)
	}
	s.sendJSON(map[string]any{"type": "audio_end"})
	s.setState("idle")
}

// ---------- Turn orchestration ----------

func (s *voiceSession) submitUserText(text string, speak bool) {
	text = strings.TrimSpace(text)
	if text == "" {
		s.setState("idle")
		return
	}

	// Local control shortcuts matching Telegram
	lower := strings.ToLower(text)
	if lower == "/stop" {
		s.stopActiveRun()
		s.sendJSON(map[string]any{"type": "system", "text": "Stop requested."})
		s.setState("idle")
		return
	}

	// If a Hermes run is already active, steer it live just like Telegram!
	if activeID, _ := s.getActiveRun(); activeID != "" && hermesAPIURL != "" {
		s.sendJSON(map[string]any{"type": "transcript", "role": "user", "text": text})
		if err := hermesSteerRun(activeID, text); err != nil {
			s.sendJSON(map[string]any{"type": "error", "message": err.Error()})
		} else {
			s.sendJSON(map[string]any{"type": "system", "text": "Steered active Hermes run."})
		}
		return
	}

	if lower == "/new" || lower == "/reset" {
		s.mu.Lock()
		s.sessionKey = fmt.Sprintf("voice-pwa-%d", time.Now().UnixNano())
		s.history = nil
		s.mu.Unlock()
		s.sendJSON(map[string]any{"type": "system", "text": "Started a new Hermes session."})
		s.setState("idle")
		return
	}

	s.sendJSON(map[string]any{"type": "transcript", "role": "user", "text": text})
	s.setState("thinking")

	if hermesAPIURL != "" {
		s.mu.Lock()
		sKey := s.sessionKey
		s.mu.Unlock()

		ctx, cancel := context.WithCancel(context.Background())
		runID, err := hermesCreateRun(ctx, text, sKey)
		if err != nil {
			cancel()
			logger.Error("Hermes create run error: %v", err)
			s.sendJSON(map[string]any{"type": "error", "message": "Hermes error: " + err.Error()})
			s.setState("idle")
			return
		}
		s.setActiveRun(runID, cancel)
		go s.streamHermesRun(ctx, runID, speak)
		return
	}

	// Standalone fallback when HERMES_API_URL is unset
	go func() {
		s.mu.Lock()
		histCopy := append([]historyItem(nil), s.history...)
		s.mu.Unlock()

		reply, _ := llmResponse(text, histCopy)
		s.mu.Lock()
		s.history = append(s.history, historyItem{Role: "user", Content: text}, historyItem{Role: "assistant", Content: reply})
		if len(s.history) > 20 {
			s.history = s.history[len(s.history)-20:]
		}
		s.mu.Unlock()

		s.sendJSON(map[string]any{"type": "transcript", "role": "assistant", "text": reply})
		if speak {
			s.speakReply(reply)
		} else {
			s.setState("idle")
		}
	}()
}

func (s *voiceSession) processVoiceTurn(pcm []byte, sampleRate int) {
	s.setState("transcribing")
	logHub.Log("info", "voice", "voice turn started")
	wav := pcm16ToWAV(pcm, sampleRate)
	transcript, err := transcribeGroq(wav)
	if err != nil {
		logger.Error("STT error: %v", err)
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
	s.submitUserText(transcript, true)
}

func wsHandler(w http.ResponseWriter, r *http.Request) {
	ws, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		logger.Error("websocket upgrade: %v", err)
		return
	}
	defer ws.Close()

	session := newVoiceSession(ws)
	defer session.stopActiveRun()
	session.sendJSON(map[string]any{"type": "state", "state": "idle"})
	logHub.Log("info", "voice", "websocket connected")
	defer logHub.Log("info", "voice", "websocket disconnected")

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
			session.mu.Lock()
			pcm := session.audioBuf
			sr := session.sampleRate
			session.audioBuf = nil
			session.capturing = false
			session.mu.Unlock()
			minBytes := int(float64(sr) * 2 * minAudioSeconds)
			if len(pcm) < minBytes {
				session.setState("idle")
				continue
			}
			go session.processVoiceTurn(pcm, sr)
		case "text":
			text, _ := data["text"].(string)
			speak := false
			if v, ok := data["speak"].(bool); ok {
				speak = v
			}
			session.mu.Lock()
			session.capturing = false
			session.audioBuf = nil
			session.mu.Unlock()
			session.submitUserText(text, speak)
		case "approval":
			runID, _ := data["run_id"].(string)
			choice, _ := data["choice"].(string)
			reqID, _ := data["request_id"].(string)
			if runID == "" {
				runID, _ = session.getActiveRun()
			}
			if runID != "" && choice != "" {
				go func(id, ch, rid string) {
					if err := hermesApproveRun(id, ch, rid); err != nil {
						session.sendJSON(map[string]any{"type": "error", "message": err.Error()})
					}
				}(runID, choice, reqID)
			}
		case "interrupt":
			session.mu.Lock()
			session.capturing = false
			session.audioBuf = nil
			wasSpeaking := session.state == "speaking"
			session.mu.Unlock()
			session.stopActiveRun()
			if wasSpeaking {
				session.sendJSON(map[string]any{"type": "audio_end"})
			}
			session.setState("idle")
		case "reset":
			session.stopActiveRun()
			session.mu.Lock()
			session.capturing = false
			session.audioBuf = nil
			session.history = nil
			session.sessionKey = fmt.Sprintf("voice-pwa-%d", time.Now().UnixNano())
			session.state = "idle"
			session.mu.Unlock()
			session.sendJSON(map[string]any{"type": "state", "state": "idle"})
		case "project":
			if pid, ok := data["project_id"].(string); ok && pid != "" {
				session.stopActiveRun()
				session.mu.Lock()
				session.capturing = false
				session.audioBuf = nil
				session.history = nil
				session.sessionKey = "voice-pwa-" + pid
				session.state = "idle"
				session.mu.Unlock()
				session.sendJSON(map[string]any{"type": "state", "state": "idle"})
			}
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

func readyHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]any{"status": "ready"})
}

// logStreamHandler SSE-streams live log entries to the frontend.
func logStreamHandler(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")

	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}

	// Send recent backlog first.
	recent := logHub.recent(200)
	for _, e := range recent {
		b, _ := json.Marshal(e)
		fmt.Fprintf(w, "data: %s\n\n", b)
	}
	flusher.Flush()

	ch := logHub.subscribe()
	defer logHub.unsubscribe(ch)

	ctx := r.Context()
	for {
		select {
		case <-ctx.Done():
			return
		case entry, ok := <-ch:
			if !ok {
				return
			}
			b, _ := json.Marshal(entry)
			fmt.Fprintf(w, "data: %s\n\n", b)
			flusher.Flush()
		}
	}
}

// logRecentHandler returns the last N buffered log entries as JSON.
func logRecentHandler(w http.ResponseWriter, r *http.Request) {
	n := 200
	if v := r.URL.Query().Get("limit"); v != "" {
		if parsed, err := strconv.Atoi(v); err == nil && parsed > 0 {
			n = parsed
		}
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(logHub.recent(n))
}

func main() {
	groqAPIKey = os.Getenv("GROQ_API_KEY")
	hermesAPIURL = strings.TrimRight(os.Getenv("HERMES_API_URL"), "/")
	hermesAPIKey = os.Getenv("HERMES_API_KEY")
	hermesModel = os.Getenv("HERMES_MODEL")
	if hermesModel == "" {
		hermesModel = "hermes-agent"
	}
	hermesSessionKey = os.Getenv("HERMES_SESSION_KEY")
	if hermesSessionKey == "" {
		hermesSessionKey = "voice-pwa-main"
	}
	httpClient = &http.Client{Timeout: 60 * time.Second}
	hermesStreamHTTP = &http.Client{Timeout: 0} // SSE streams can run as long as the agent works

	jwtSecret = []byte(os.Getenv("JWT_SECRET"))
	if len(jwtSecret) == 0 {
		logger.Error("JWT_SECRET is required")
		os.Exit(1)
	}

	usersFile = os.Getenv("USERS_FILE")
	if usersFile == "" {
		usersFile = defaultUsersFile
	}
	store, err := newAuthStore(usersFile)
	if err != nil {
		logger.Error("failed to load users file", "path", usersFile, "err", err)
		os.Exit(1)
	}
	userStore = store
	resetStore = newResetTokenStore()

	_ = configureWebAuthnFromEnv()

	logHub = &logHubType{
		subs: make(map[chan logEntry]struct{}),
	}
	logger.Info("log hub initialized")

	corsOrigins = parseOriginList(os.Getenv("CORS_ORIGIN") + "," + os.Getenv("FRONTEND_ORIGIN"))
	if len(corsOrigins) == 0 {
		corsOrigins = []string{"http://localhost:3000", "http://127.0.0.1:3000"}
	}

	port := os.Getenv("PORT")
	if port == "" {
		port = "8000"
	}

	publicDir := filepath.Join("..", "public")
	srcDir := filepath.Join("..", "src")

	mux := http.NewServeMux()

	mux.HandleFunc("/health", healthHandler)
	mux.HandleFunc("/ready", readyHandler)
	mux.HandleFunc("/auth/register", registerHandler)
	mux.HandleFunc("/auth/login", loginHandler)
	mux.HandleFunc("/auth/me", requireAuth(meHandler))
	mux.HandleFunc("/auth/forgot-password", forgotPasswordHandler)
	mux.HandleFunc("/auth/reset-password", resetPasswordHandler)
	mux.HandleFunc("/auth/webauthn/register/start", webauthnRegisterStartHandler)
	mux.HandleFunc("/auth/webauthn/register/finish", webauthnRegisterFinishHandler)
	mux.HandleFunc("/auth/webauthn/login/start", webauthnLoginStartHandler)
	mux.HandleFunc("/auth/webauthn/login/finish", webauthnLoginFinishHandler)
	mux.HandleFunc("/ws", requireAuth(wsHandler))
	mux.HandleFunc("/ws/voice", requireAuth(wsHandler))

	mux.HandleFunc("/logs/stream", logStreamHandler)
	mux.HandleFunc("/logs/recent", logRecentHandler)

	mux.Handle("/src/", http.StripPrefix("/src", http.FileServer(http.Dir(srcDir))))
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		cleanPath := filepath.Clean("/" + r.URL.Path)
		if cleanPath == "/" {
			http.ServeFile(w, r, filepath.Join(publicDir, "index.html"))
			return
		}
		rel := strings.TrimPrefix(cleanPath, "/")
		target := filepath.Join(publicDir, rel)
		if info, err := os.Stat(target); err == nil && !info.IsDir() {
			http.ServeFile(w, r, target)
			return
		}
		htmlTarget := target + ".html"
		if info, err := os.Stat(htmlTarget); err == nil && !info.IsDir() {
			http.ServeFile(w, r, htmlTarget)
			return
		}
		indexTarget := filepath.Join(target, "index.html")
		if info, err := os.Stat(indexTarget); err == nil && !info.IsDir() {
			http.ServeFile(w, r, indexTarget)
			return
		}
		if filepath.Ext(rel) != "" {
			http.NotFound(w, r)
			return
		}
		http.ServeFile(w, r, filepath.Join(publicDir, "index.html"))
	})

	// Wrap with connection counting + rate limiting middleware.
	wrapped := func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if atomic.LoadInt64(&activeConns) >= int64(maxConns) {
				http.Error(w, "server busy", http.StatusServiceUnavailable)
				return
			}
			connRateLimit <- struct{}{}
			defer func() { <-connRateLimit }()
			atomic.AddInt64(&activeConns, 1)
			defer atomic.AddInt64(&activeConns, -1)
			next.ServeHTTP(w, r)
		})
	}

	server := &http.Server{
		Addr:    ":" + port,
		Handler: corsMiddleware(wrapped(mux)),
	}

	go func() {
		sig := make(chan os.Signal, 1)
		signal.Notify(sig, syscall.SIGINT, syscall.SIGTERM)
		<-sig
		logger.Info("shutting down server")
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := server.Shutdown(ctx); err != nil {
			logger.Error("server shutdown error", "err", err)
		}
	}()

	logger.Info("Voice PWA backend listening", "port", port, "hermes", hermesAPIURL != "")
	if err := server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		logger.Error("server error", "err", err)
		os.Exit(1)
	}
}
