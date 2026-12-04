package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/mail"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/go-webauthn/webauthn/protocol"
	webauthn "github.com/go-webauthn/webauthn/webauthn"
	"github.com/golang-jwt/jwt/v5"
	"golang.org/x/crypto/bcrypt"
)

const (
	defaultUsersFile  = "users.json"
	bcryptCost        = 10
	jwtTTL            = 24 * time.Hour
	minPasswordLength = 8
	maxRequestBody    = 1 << 20
)

var (
	jwtSecret   []byte
	usersFile   string
	userStore   *authStore
	corsOrigins []string
)

var errEmailExists = errors.New("email already registered")

type user struct {
	ID           string    `json:"id"`
	Email        string    `json:"email"`
	PasswordHash string    `json:"passwordHash"`
	CreatedAt    time.Time `json:"createdAt"`
	// WebAuthn credentials for biometric/passkey login
	WebauthnID  []byte `json:"webauthnId"`
	Credentials string `json:"credentials"` // JSON-encoded []webauthn.Credential
}

type publicUser struct {
	ID        string    `json:"id"`
	Email     string    `json:"email"`
	CreatedAt time.Time `json:"createdAt"`
}

func (u user) public() publicUser {
	return publicUser{ID: u.ID, Email: u.Email, CreatedAt: u.CreatedAt}
}

type authStore struct {
	mu    sync.RWMutex
	path  string
	users []user
}

func newAuthStore(path string) (*authStore, error) {
	s := &authStore{path: path}
	if err := s.load(); err != nil {
		return nil, err
	}
	return s, nil
}

func (s *authStore) load() error {
	b, err := os.ReadFile(s.path)
	if errors.Is(err, os.ErrNotExist) {
		s.users = nil
		return nil
	}
	if err != nil {
		return err
	}
	if len(bytes.TrimSpace(b)) == 0 {
		s.users = nil
		return nil
	}
	var loaded []user
	if err := json.Unmarshal(b, &loaded); err != nil {
		return err
	}
	s.users = loaded
	return nil
}

func (s *authStore) saveLocked() error {
	dir := filepath.Dir(s.path)
	if dir != "." && dir != "" {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return err
		}
	}
	data, err := json.MarshalIndent(s.users, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	tmp := s.path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, s.path)
}

func (s *authStore) findByEmail(email string) (user, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, u := range s.users {
		if strings.EqualFold(u.Email, email) {
			return u, true
		}
	}
	return user{}, false
}

func (s *authStore) findByID(id string) (user, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, u := range s.users {
		if u.ID == id {
			return u, true
		}
	}
	return user{}, false
}

func (s *authStore) create(email, passwordHash string) (user, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, u := range s.users {
		if strings.EqualFold(u.Email, email) {
			return user{}, errEmailExists
		}
	}
	u := user{
		ID:           newUserID(),
		Email:        email,
		PasswordHash: passwordHash,
		CreatedAt:    time.Now().UTC(),
	}
	s.users = append(s.users, u)
	if err := s.saveLocked(); err != nil {
		s.users = s.users[:len(s.users)-1]
		return user{}, err
	}
	return u, nil
}

func (s *authStore) updateCredentials(userID, credJSON string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, u := range s.users {
		if u.ID == userID {
			s.users[i].Credentials = credJSON
			return s.saveLocked()
		}
	}
	return errors.New("user not found")
}

func (s *authStore) updatePassword(userID, passwordHash string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, u := range s.users {
		if u.ID == userID {
			s.users[i].PasswordHash = passwordHash
			return s.saveLocked()
		}
	}
	return errors.New("user not found")
}

func newUserID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return hex.EncodeToString([]byte(time.Now().UTC().Format(time.RFC3339Nano)))
	}
	return hex.EncodeToString(b[:])
}

type authClaims struct {
	Email string `json:"email"`
	jwt.RegisteredClaims
}

func issueToken(u user) (string, error) {
	now := time.Now()
	claims := authClaims{
		Email: u.Email,
		RegisteredClaims: jwt.RegisteredClaims{
			Subject:   u.ID,
			Issuer:    "voice-pwa",
			IssuedAt:  jwt.NewNumericDate(now),
			ExpiresAt: jwt.NewNumericDate(now.Add(jwtTTL)),
		},
	}
	token := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
	return token.SignedString(jwtSecret)
}

func parseToken(raw string) (*authClaims, error) {
	claims := &authClaims{}
	token, err := jwt.ParseWithClaims(raw, claims, func(t *jwt.Token) (any, error) {
		if t.Method.Alg() != jwt.SigningMethodHS256.Alg() {
			return nil, errors.New("unexpected signing method")
		}
		return jwtSecret, nil
	})
	if err != nil {
		return nil, err
	}
	if !token.Valid {
		return nil, errors.New("invalid token")
	}
	return claims, nil
}

func bearerToken(r *http.Request) string {
	if h := r.Header.Get("Authorization"); h != "" {
		parts := strings.SplitN(h, " ", 2)
		if len(parts) == 2 && strings.EqualFold(parts[0], "Bearer") {
			return strings.TrimSpace(parts[1])
		}
	}
	if t := r.URL.Query().Get("token"); t != "" {
		return t
	}
	if t := r.URL.Query().Get("access_token"); t != "" {
		return t
	}
	return ""
}

type claimsContextKey struct{}

func claimsFromContext(r *http.Request) (*authClaims, bool) {
	claims, ok := r.Context().Value(claimsContextKey{}).(*authClaims)
	return claims, ok
}

func requireAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		raw := bearerToken(r)
		if raw == "" {
			unauthorized(w)
			return
		}
		claims, err := parseToken(raw)
		if err != nil {
			unauthorized(w)
			return
		}
		ctx := context.WithValue(r.Context(), claimsContextKey{}, claims)
		next(w, r.WithContext(ctx))
	}
}

func unauthorized(w http.ResponseWriter) {
	w.Header().Set("WWW-Authenticate", `Bearer realm="voice-pwa"`)
	writeError(w, http.StatusUnauthorized, "unauthorized")
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"error": message})
}

type credentials struct {
	Email    string `json:"email"`
	Password string `json:"password"`
}

// ---------------------------------------------------------------------------
// Password reset
// ---------------------------------------------------------------------------

type resetRequest struct {
	Email    string `json:"email"`
	Token    string `json:"token"`
	Password string `json:"password"`
}

type forgotRequest struct {
	Email string `json:"email"`
}

// resetTokenStore holds in-memory password-reset tokens (email -> token).
// In production these would be emailed; here we return the token directly
// so the user can paste it into the reset form.
type resetTokenStore struct {
	mu       sync.RWMutex
	tokens   map[string]resetToken // email -> token
	ttl      time.Duration
}

type resetToken struct {
	token     string
	expires   time.Time
}

var (
	resetStore *resetTokenStore
)

const (
	defaultResetTokenTTL = 15 * time.Minute
	resetSweepEvery      = 1 * time.Minute
)

func newResetTokenStore() *resetTokenStore {
	rs := &resetTokenStore{
		tokens: make(map[string]resetToken),
		ttl:    defaultResetTokenTTL,
	}
	go rs.sweepLoop()
	return rs
}

func (rs *resetTokenStore) sweepLoop() {
	ticker := time.NewTicker(resetSweepEvery)
	defer ticker.Stop()
	for range ticker.C {
		rs.sweepExpired()
	}
}

func (rs *resetTokenStore) sweepExpired() {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	now := time.Now()
	for email, t := range rs.tokens {
		if now.After(t.expires) {
			delete(rs.tokens, email)
		}
	}
}

func (rs *resetTokenStore) issue(email string) string {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	b := make([]byte, 32)
	rand.Read(b)
	token := hex.EncodeToString(b)
	rs.tokens[strings.ToLower(strings.TrimSpace(email))] = resetToken{
		token:  token,
		expires: time.Now().Add(rs.ttl),
	}
	return token
}

func (rs *resetTokenStore) consume(email, token string) bool {
	rs.mu.Lock()
	defer rs.mu.Unlock()
	t, ok := rs.tokens[strings.ToLower(strings.TrimSpace(email))]
	if !ok || time.Now().After(t.expires) || t.token != token {
		delete(rs.tokens, strings.ToLower(strings.TrimSpace(email)))
		return false
	}
	delete(rs.tokens, strings.ToLower(strings.TrimSpace(email)))
	return true
}

func forgotPasswordHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	var req forgotRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	email := strings.ToLower(strings.TrimSpace(req.Email))
	if !validEmail(email) {
		writeError(w, http.StatusBadRequest, "a valid email is required")
		return
	}
	// Only issue if the account exists (avoid user enumeration via timing).
	_, found := userStore.findByEmail(email)
	if !found {
		// Still return success to avoid leaking whether the email exists.
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
		return
	}
	token := resetStore.issue(email)
	// No SMTP configured, so return the token directly for local testing.
	// In production this would be emailed to the user.
	writeJSON(w, http.StatusOK, map[string]string{
		"status": "ok",
		"token":  token,
	})
}

func resetPasswordHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	var req resetRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	email := strings.ToLower(strings.TrimSpace(req.Email))
	if !validEmail(email) {
		writeError(w, http.StatusBadRequest, "a valid email is required")
		return
	}
	if len(req.Password) < minPasswordLength {
		writeError(w, http.StatusBadRequest, "password must be at least 8 characters")
		return
	}
	if !resetStore.consume(email, req.Token) {
		writeError(w, http.StatusBadRequest, "invalid or expired reset token")
		return
	}
	u, found := userStore.findByEmail(email)
	if !found {
		writeError(w, http.StatusNotFound, "user not found")
		return
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(req.Password), bcryptCost)
	if err != nil {
		logger.Error("bcrypt hash failed", "err", err)
		writeError(w, http.StatusInternalServerError, "could not set password")
		return
	}
	u.PasswordHash = string(hash)
	if err := userStore.updatePassword(u.ID, string(hash)); err != nil {
		logger.Error("password update failed", "err", err)
		writeError(w, http.StatusInternalServerError, "could not set password")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "password updated"})
}

func decodeCredentials(w http.ResponseWriter, r *http.Request) (credentials, bool) {
	var c credentials
	body := http.MaxBytesReader(w, r.Body, maxRequestBody)
	dec := json.NewDecoder(body)
	if err := dec.Decode(&c); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return credentials{}, false
	}
	c.Email = strings.ToLower(strings.TrimSpace(c.Email))
	c.Password = strings.TrimSpace(c.Password)
	return c, true
}

func validEmail(email string) bool {
	if email == "" || len(email) > 254 {
		return false
	}
	addr, err := mail.ParseAddress(email)
	if err != nil {
		return false
	}
	return strings.EqualFold(addr.Address, email) && strings.Contains(email, "@")
}

func registerHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	c, ok := decodeCredentials(w, r)
	if !ok {
		return
	}
	if !validEmail(c.Email) {
		writeError(w, http.StatusBadRequest, "a valid email is required")
		return
	}
	if len(c.Password) < minPasswordLength {
		writeError(w, http.StatusBadRequest, "password must be at least 8 characters")
		return
	}

	hash, err := bcrypt.GenerateFromPassword([]byte(c.Password), bcryptCost)
	if err != nil {
		logger.Error("bcrypt hash failed", "err", err)
		writeError(w, http.StatusInternalServerError, "could not create account")
		return
	}

	u, err := userStore.create(c.Email, string(hash))
	if errors.Is(err, errEmailExists) {
		writeError(w, http.StatusConflict, "email already registered")
		return
	}
	if err != nil {
		logger.Error("user store write failed", "err", err)
		writeError(w, http.StatusInternalServerError, "could not create account")
		return
	}

	token, err := issueToken(u)
	if err != nil {
		logger.Error("token signing failed", "err", err)
		writeError(w, http.StatusInternalServerError, "could not create session")
		return
	}

	writeJSON(w, http.StatusCreated, map[string]any{
		"token": token,
		"user":  u.public(),
	})
}

func loginHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	c, ok := decodeCredentials(w, r)
	if !ok {
		return
	}
	if c.Email == "" || c.Password == "" {
		writeError(w, http.StatusBadRequest, "email and password are required")
		return
	}

	u, found := userStore.findByEmail(c.Email)
	if !found {
		writeError(w, http.StatusUnauthorized, "invalid email or password")
		return
	}
	if err := bcrypt.CompareHashAndPassword([]byte(u.PasswordHash), []byte(c.Password)); err != nil {
		writeError(w, http.StatusUnauthorized, "invalid email or password")
		return
	}

	token, err := issueToken(u)
	if err != nil {
		logger.Error("token signing failed", "err", err)
		writeError(w, http.StatusInternalServerError, "could not create session")
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"token": token,
		"user":  u.public(),
	})
}

func meHandler(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	claims, ok := claimsFromContext(r)
	if !ok || claims.Subject == "" {
		unauthorized(w)
		return
	}
	u, found := userStore.findByID(claims.Subject)
	if !found {
		unauthorized(w)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"user": u.public()})
}

func corsMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if origin != "" && isAllowedOrigin(origin, r.Host) {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Add("Vary", "Origin")
			w.Header().Set("Access-Control-Allow-Credentials", "true")
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type")
			w.Header().Set("Access-Control-Max-Age", "86400")
		}
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func isAllowedOrigin(origin, host string) bool {
	u, err := url.Parse(origin)
	if err != nil || u.Host == "" {
		return false
	}
	if strings.EqualFold(u.Host, host) {
		return true
	}
	for _, allowed := range corsOrigins {
		if strings.EqualFold(strings.TrimRight(allowed, "/"), strings.TrimRight(origin, "/")) {
			return true
		}
	}
	return false
}

func parseOriginList(raw string) []string {
	var origins []string
	for _, part := range strings.Split(raw, ",") {
		part = strings.TrimRight(strings.TrimSpace(part), "/")
		if part != "" {
			origins = append(origins, part)
		}
	}
	return origins
}

// ---------------------------------------------------------------------------
// WebAuthn (biometric / passkey login)
// ---------------------------------------------------------------------------

type webAuthnPending struct {
	data    []byte // serialized webauthn.SessionData
	expires time.Time
	userID  string
	email   string
}

const (
	defaultWebAuthnSessionTTL = 5 * time.Minute
	webAuthnSessionSweepEvery = 30 * time.Second
)

type webAuthnSessionStore struct {
	mu       sync.RWMutex
	sessions map[string]*webAuthnPending
	ttl      time.Duration
}

func webAuthnSessionTTLFromEnv() time.Duration {
	if raw := os.Getenv("WEBAUTHN_SESSION_TTL"); raw != "" {
		if d, err := time.ParseDuration(raw); err == nil && d > 0 {
			return d
		}
	}
	return defaultWebAuthnSessionTTL
}

func newWebAuthnSessionStore() *webAuthnSessionStore {
	ss := &webAuthnSessionStore{
		sessions: make(map[string]*webAuthnPending),
		ttl:      webAuthnSessionTTLFromEnv(),
	}
	go ss.sweepLoop()
	return ss
}

func (ss *webAuthnSessionStore) sweepLoop() {
	ticker := time.NewTicker(webAuthnSessionSweepEvery)
	defer ticker.Stop()
	for range ticker.C {
		ss.sweepExpired()
	}
}

func (ss *webAuthnSessionStore) sweepExpired() {
	ss.mu.Lock()
	defer ss.mu.Unlock()
	now := time.Now()
	for key, s := range ss.sessions {
		if now.After(s.expires) {
			delete(ss.sessions, key)
		}
	}
}

func (ss *webAuthnSessionStore) store(key string, data []byte, userID, email string) {
	ttl := ss.ttl
	if ttl <= 0 {
		ttl = defaultWebAuthnSessionTTL
	}
	ss.mu.Lock()
	ss.sessions[key] = &webAuthnPending{data: data, expires: time.Now().Add(ttl), userID: userID, email: email}
	ss.mu.Unlock()
}

func (ss *webAuthnSessionStore) consume(key string) (*webAuthnPending, bool) {
	ss.mu.Lock()
	defer ss.mu.Unlock()
	s, ok := ss.sessions[key]
	if !ok || time.Now().After(s.expires) {
		delete(ss.sessions, key)
		return nil, false
	}
	delete(ss.sessions, key)
	return s, true
}

var (
	wauthn         *webauthn.WebAuthn
	wauthnSessions = newWebAuthnSessionStore()
)

func configureWebAuthn(rpID, rpOrigins, rpDisplayName string) error {
	if rpID == "" || rpOrigins == "" {
		return nil // WebAuthn not configured
	}
	w, err := webauthn.New(&webauthn.Config{
		RPID:          rpID,
		RPOrigins:     parseOriginList(rpOrigins),
		RPDisplayName: rpDisplayName,
		AuthenticatorSelection: protocol.AuthenticatorSelection{
			RequireResidentKey: ptr(false),
			UserVerification:   protocol.VerificationPreferred,
		},
	})
	if err != nil {
		return err
	}
	wauthn = w
	return nil
}

func configureWebAuthnFromEnv() error {
	return configureWebAuthn(
		os.Getenv("WEBAUTHN_RP_ID"),
		os.Getenv("WEBAUTHN_RP_ORIGINS"),
		os.Getenv("WEBAUTHN_RP_NAME"),
	)
}

func ptr(b bool) *bool { return &b }

func userToWebauthn(u user) webAuthnUser {
	return webAuthnUser{id: []byte(u.ID), name: u.Email, displayName: u.Email, credentials: []webauthn.Credential{}}
}

type webAuthnUser struct {
	id          []byte
	name        string
	displayName string
	credentials []webauthn.Credential
}

func (u webAuthnUser) WebAuthnID() []byte          { return u.id }
func (u webAuthnUser) WebAuthnName() string        { return u.name }
func (u webAuthnUser) WebAuthnDisplayName() string { return u.displayName }
func (u webAuthnUser) WebAuthnCredentials() []webauthn.Credential {
	if u.credentials == nil {
		return []webauthn.Credential{}
	}
	return u.credentials
}

func (u *webAuthnUser) setCredentials(rawJSON string) {
	if rawJSON == "" {
		u.credentials = []webauthn.Credential{}
		return
	}
	if err := json.Unmarshal([]byte(rawJSON), &u.credentials); err != nil {
		u.credentials = []webauthn.Credential{}
	}
}

func credentialsJSON(creds []webauthn.Credential) (string, error) {
	b, err := json.Marshal(creds)
	if err != nil {
		return "", err
	}
	return string(b), nil
}

type webauthnRegisterStartRequest struct {
	Email string `json:"email"`
}

type webauthnRegisterStartResponse struct {
	ChallengeKey string                      `json:"challengeKey"`
	Options      protocol.CredentialCreation `json:"options"`
}

type webauthnRegisterFinishRequest struct {
	Email        string `json:"email"`
	ChallengeKey string `json:"challengeKey"`
	Credential   string `json:"credential"`
}

type webauthnLoginStartRequest struct {
	Email string `json:"email"`
}

type webauthnLoginStartResponse struct {
	ChallengeKey string                       `json:"challengeKey"`
	Options      protocol.CredentialAssertion `json:"options"`
}

type webauthnLoginFinishRequest struct {
	Email        string `json:"email"`
	ChallengeKey string `json:"challengeKey"`
	Credential   string `json:"credential"`
}

func webauthnRegisterStartHandler(w http.ResponseWriter, r *http.Request) {
	if wauthn == nil {
		writeError(w, http.StatusNotImplemented, "WebAuthn not configured")
		return
	}
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	var req webauthnRegisterStartRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	u, found := userStore.findByEmail(req.Email)
	if !found {
		writeError(w, http.StatusNotFound, "user not found")
		return
	}

	wu := userToWebauthn(u)
	wu.setCredentials(u.Credentials)

	creation, session, err := wauthn.BeginRegistration(wu,
		webauthn.WithAuthenticatorSelection(protocol.AuthenticatorSelection{
			RequireResidentKey: ptr(false),
			UserVerification:   protocol.VerificationPreferred,
		}),
	)
	if err != nil {
		logger.Error("webauthn begin registration failed", "err", err)
		writeError(w, http.StatusInternalServerError, "could not begin registration")
		return
	}

	sessionData, err := json.Marshal(session)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not serialize session")
		return
	}

	key := session.Challenge
	wauthnSessions.store(key, sessionData, u.ID, u.Email)

	writeJSON(w, http.StatusOK, webauthnRegisterStartResponse{
		ChallengeKey: key,
		Options:      *creation,
	})
}

func webauthnRegisterFinishHandler(w http.ResponseWriter, r *http.Request) {
	if wauthn == nil {
		writeError(w, http.StatusNotImplemented, "WebAuthn not configured")
		return
	}
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	var req webauthnRegisterFinishRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}

	u, found := userStore.findByEmail(req.Email)
	if !found {
		writeError(w, http.StatusNotFound, "user not found")
		return
	}

	pending, ok := wauthnSessions.consume(req.ChallengeKey)
	if !ok {
		writeError(w, http.StatusBadRequest, "challenge expired or invalid")
		return
	}
	if pending.userID != u.ID {
		writeError(w, http.StatusBadRequest, "challenge does not match user")
		return
	}

	var session webauthn.SessionData
	if err := json.Unmarshal(pending.data, &session); err != nil {
		writeError(w, http.StatusBadRequest, "invalid session data")
		return
	}

	credentialJSON := req.Credential
	r.Body = io.NopCloser(bytes.NewBufferString(credentialJSON))
	r.ContentLength = int64(len(credentialJSON))

	credential, err := wauthn.FinishRegistration(userToWebauthn(u), session, r)
	if err != nil {
		logger.Error("webauthn finish registration failed", "err", err)
		writeError(w, http.StatusBadRequest, "registration failed")
		return
	}

	creds := []webauthn.Credential{*credential}
	if u.Credentials != "" {
		var existing []webauthn.Credential
		if err := json.Unmarshal([]byte(u.Credentials), &existing); err == nil {
			creds = append(existing, creds...)
		}
	}
	credJSON, err := credentialsJSON(creds)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not store credentials")
		return
	}

	if err := userStore.updateCredentials(u.ID, credJSON); err != nil {
		logger.Error("webauthn store credentials failed", "err", err)
		writeError(w, http.StatusInternalServerError, "could not store credentials")
		return
	}

	writeJSON(w, http.StatusOK, map[string]string{"status": "registered"})
}

func webauthnLoginStartHandler(w http.ResponseWriter, r *http.Request) {
	if wauthn == nil {
		writeError(w, http.StatusNotImplemented, "WebAuthn not configured")
		return
	}
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	var req webauthnLoginStartRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	u, found := userStore.findByEmail(req.Email)
	if !found {
		writeError(w, http.StatusNotFound, "user not found")
		return
	}
	if u.Credentials == "" {
		writeError(w, http.StatusBadRequest, "no biometric credentials registered")
		return
	}

	wu := userToWebauthn(u)
	wu.setCredentials(u.Credentials)

	login, session, err := wauthn.BeginLogin(wu,
		webauthn.WithAllowedCredentials(webauthn.Credentials(wu.WebAuthnCredentials()).CredentialDescriptors()),
		webauthn.WithUserVerification(protocol.VerificationPreferred),
	)
	if err != nil {
		logger.Error("webauthn begin login failed", "err", err)
		writeError(w, http.StatusInternalServerError, "could not begin login")
		return
	}

	sessionData, err := json.Marshal(session)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not serialize session")
		return
	}

	key := session.Challenge
	wauthnSessions.store(key, sessionData, u.ID, u.Email)

	writeJSON(w, http.StatusOK, webauthnLoginStartResponse{
		ChallengeKey: key,
		Options:      *login,
	})
}

func webauthnLoginFinishHandler(w http.ResponseWriter, r *http.Request) {
	if wauthn == nil {
		writeError(w, http.StatusNotImplemented, "WebAuthn not configured")
		return
	}
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	var req webauthnLoginFinishRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}

	u, found := userStore.findByEmail(req.Email)
	if !found {
		writeError(w, http.StatusNotFound, "user not found")
		return
	}

	pending, ok := wauthnSessions.consume(req.ChallengeKey)
	if !ok {
		writeError(w, http.StatusBadRequest, "challenge expired or invalid")
		return
	}
	if pending.userID != u.ID {
		writeError(w, http.StatusBadRequest, "challenge does not match user")
		return
	}

	credentialJSON := req.Credential
	r.Body = io.NopCloser(bytes.NewBufferString(credentialJSON))
	r.ContentLength = int64(len(credentialJSON))

	var session webauthn.SessionData
	if err := json.Unmarshal(pending.data, &session); err != nil {
		writeError(w, http.StatusBadRequest, "invalid session data")
		return
	}

	_, err := wauthn.FinishLogin(userToWebauthn(u), session, r)
	if err != nil {
		logger.Error("webauthn finish login failed", "err", err)
		writeError(w, http.StatusBadRequest, "login failed")
		return
	}

	token, err := issueToken(u)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not create session")
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"token": token,
		"user":  u.public(),
	})
}
