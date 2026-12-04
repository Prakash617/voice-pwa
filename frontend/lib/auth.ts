import type {
  CredentialCreationOptionsJSON,
  CredentialRequestOptionsJSON,
  PublicKeyCredentialWithAssertionJSON,
  PublicKeyCredentialWithAttestationJSON,
} from "@github/webauthn-json";

export const API_BASE =
  typeof process !== "undefined" && process.env.NEXT_PUBLIC_API_BASE
    ? process.env.NEXT_PUBLIC_API_BASE.replace(/\/+$/, "")
    : "";

const TOKEN_KEY = "voice-pwa-token";
const USER_KEY = "voice-pwa-user";

export interface AuthUser {
  id: string;
  email: string;
  createdAt?: string;
}

export interface AuthResponse {
  token: string;
  user: AuthUser;
}

export class AuthError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "AuthError";
    this.status = status;
  }
}

export function getToken(): string | null {
  if (typeof window === "undefined") return null;
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string): void {
  if (typeof window === "undefined") return;
  localStorage.setItem(TOKEN_KEY, token);
}

export function removeToken(): void {
  if (typeof window === "undefined") return;
  localStorage.removeItem(TOKEN_KEY);
}

export function getStoredUser(): AuthUser | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(USER_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as AuthUser;
  } catch {
    return null;
  }
}

export function setStoredUser(user: AuthUser): void {
  if (typeof window === "undefined") return;
  localStorage.setItem(USER_KEY, JSON.stringify(user));
}

export function removeStoredUser(): void {
  if (typeof window === "undefined") return;
  localStorage.removeItem(USER_KEY);
}

export async function login(
  email: string,
  password: string
): Promise<AuthResponse> {
  const res = await fetch(`${API_BASE}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: "Login failed" }));
    throw new AuthError(err.error || "Login failed", res.status);
  }
  return res.json();
}

export async function register(
  email: string,
  password: string
): Promise<AuthResponse> {
  const res = await fetch(`${API_BASE}/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) {
    const err = await res
      .json()
      .catch(() => ({ error: "Registration failed" }));
    throw new AuthError(err.error || "Registration failed", res.status);
  }
  return res.json();
}

export async function fetchMe(token: string): Promise<{ user: AuthUser }> {
  const res = await fetch(`${API_BASE}/auth/me`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    throw new AuthError("Session invalid", res.status);
  }
  return res.json();
}

export interface WebAuthnRegisterStartResponse {
  challengeKey: string;
  options: CredentialCreationOptionsJSON;
}

export interface WebAuthnRegisterFinishResponse {
  status: string;
}

export interface WebAuthnLoginStartResponse {
  challengeKey: string;
  options: CredentialRequestOptionsJSON;
}

export async function webauthnRegisterStart(
  email: string
): Promise<WebAuthnRegisterStartResponse> {
  const res = await fetch(`${API_BASE}/auth/webauthn/register/start`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email }),
  });
  if (!res.ok) {
    const err = await res
      .json()
      .catch(() => ({ error: "Failed to start passkey registration" }));
    throw new AuthError(
      err.error || "Failed to start passkey registration",
      res.status
    );
  }
  return res.json();
}

export async function webauthnRegisterFinish(
  email: string,
  challengeKey: string,
  credential: PublicKeyCredentialWithAttestationJSON
): Promise<WebAuthnRegisterFinishResponse> {
  const res = await fetch(`${API_BASE}/auth/webauthn/register/finish`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, challengeKey, credential }),
  });
  if (!res.ok) {
    const err = await res
      .json()
      .catch(() => ({ error: "Passkey registration failed" }));
    throw new AuthError(err.error || "Passkey registration failed", res.status);
  }
  return res.json();
}

export async function webauthnLoginStart(
  email: string
): Promise<WebAuthnLoginStartResponse> {
  const res = await fetch(`${API_BASE}/auth/webauthn/login/start`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email }),
  });
  if (!res.ok) {
    const err = await res
      .json()
      .catch(() => ({ error: "Failed to start biometric login" }));
    throw new AuthError(
      err.error || "Failed to start biometric login",
      res.status
    );
  }
  return res.json();
}

export async function webauthnLoginFinish(
  email: string,
  challengeKey: string,
  credential: PublicKeyCredentialWithAssertionJSON
): Promise<AuthResponse> {
  const res = await fetch(`${API_BASE}/auth/webauthn/login/finish`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, challengeKey, credential }),
  });
  if (!res.ok) {
    const err = await res
      .json()
      .catch(() => ({ error: "Biometric login failed" }));
    throw new AuthError(err.error || "Biometric login failed", res.status);
  }
  return res.json();
}

export interface ForgotPasswordResponse {
  status: string;
  token?: string;
}

export interface ResetPasswordResponse {
  status: string;
}

export async function forgotPassword(
  email: string
): Promise<ForgotPasswordResponse> {
  const res = await fetch(`${API_BASE}/auth/forgot-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email }),
  });
  if (!res.ok) {
    const err = await res
      .json()
      .catch(() => ({ error: "Reset request failed" }));
    throw new AuthError(err.error || "Reset request failed", res.status);
  }
  return res.json();
}

export async function resetPassword({
  email,
  token,
  password,
}: {
  email: string;
  token: string;
  password: string;
}): Promise<ResetPasswordResponse> {
  const res = await fetch(`${API_BASE}/auth/reset-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, token, password }),
  });
  if (!res.ok) {
    const err = await res
      .json()
      .catch(() => ({ error: "Password reset failed" }));
    throw new AuthError(err.error || "Password reset failed", res.status);
  }
  return res.json();
}
