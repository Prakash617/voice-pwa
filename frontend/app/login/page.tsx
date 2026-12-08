"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  get as webauthnGet,
  supported as webauthnSupported,
  type CredentialRequestOptionsJSON,
} from "@github/webauthn-json";
import { ArrowLeft, Fingerprint, KeyRound, Loader2, Mic } from "lucide-react";
import { useAuth } from "@/components/auth/auth-provider";
import {
  forgotPassword,
  resetPassword,
  setStoredUser,
  setToken,
  webauthnLoginFinish,
  webauthnLoginStart,
} from "@/lib/auth";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";

const DEMO_EMAIL = "demo@voice-pwa.com";
const DEMO_PASSWORD = "DemoMaster123!";

export default function LoginPage() {
  const router = useRouter();
  const { login, setSession, isAuthenticated, loading } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [successMessage, setSuccessMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [demoLoading, setDemoLoading] = useState(false);
  const [biometricLoading, setBiometricLoading] = useState(false);

  const [resetMode, setResetMode] = useState(false);
  const [resetStep, setResetStep] = useState<"request" | "confirm">("request");
  const [resetEmail, setResetEmail] = useState("");
  const [resetToken, setResetToken] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [resetLoading, setResetLoading] = useState(false);
  const [resetError, setResetError] = useState("");
  const [resetInfo, setResetInfo] = useState("");

  useEffect(() => {
    if (!loading && isAuthenticated) {
      router.replace("/");
    }
  }, [isAuthenticated, loading, router]);

  if (loading || isAuthenticated) {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-[#0b0f17] text-slate-400">
        <Loader2 className="size-6 animate-spin text-sky-400" />
      </div>
    );
  }

  const anyLoginBusy = submitting || demoLoading || biometricLoading;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setSuccessMessage("");
    setSubmitting(true);
    try {
      await login(email, password);
      router.replace("/");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Login failed");
    } finally {
      setSubmitting(false);
    }
  };

  const handleDemoLogin = async () => {
    setError("");
    setSuccessMessage("");
    setEmail(DEMO_EMAIL);
    setPassword(DEMO_PASSWORD);
    setDemoLoading(true);
    try {
      await login(DEMO_EMAIL, DEMO_PASSWORD);
      router.replace("/");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Demo login failed");
    } finally {
      setDemoLoading(false);
    }
  };

  const openResetMode = () => {
    setError("");
    setSuccessMessage("");
    setResetError("");
    setResetInfo("");
    setResetEmail(email.trim());
    setResetToken("");
    setNewPassword("");
    setResetStep("request");
    setResetMode(true);
  };

  const closeResetMode = () => {
    setResetMode(false);
    setResetStep("request");
    setResetError("");
    setResetInfo("");
    setResetToken("");
    setNewPassword("");
  };

  const handleRequestResetCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setResetError("");
    setResetInfo("");
    const trimmedEmail = resetEmail.trim();
    if (!trimmedEmail) {
      setResetError("Please enter your email address");
      return;
    }
    setResetLoading(true);
    try {
      const res = await forgotPassword(trimmedEmail);
      setResetStep("confirm");
      setResetInfo(
        res.token
          ? `Reset code issued. Use code: ${res.token}`
          : "If an account exists for that email, a reset code has been sent."
      );
    } catch (err) {
      setResetError(
        err instanceof Error ? err.message : "Failed to send reset code"
      );
    } finally {
      setResetLoading(false);
    }
  };

  const handleConfirmReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setResetError("");
    setResetLoading(true);
    try {
      await resetPassword({
        email: resetEmail.trim(),
        token: resetToken.trim(),
        password: newPassword,
      });
      setEmail(resetEmail.trim());
      setPassword("");
      setResetMode(false);
      setResetStep("request");
      setResetToken("");
      setNewPassword("");
      setResetInfo("");
      setSuccessMessage("Password reset successfully. Sign in with your new password.");
    } catch (err) {
      setResetError(
        err instanceof Error ? err.message : "Password reset failed"
      );
    } finally {
      setResetLoading(false);
    }
  };

  const handlePasskeyLogin = async () => {
    setError("");
    setSuccessMessage("");
    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setError("Please enter your email address to sign in with a passkey");
      return;
    }
    if (!webauthnSupported()) {
      setError("Biometrics / passkeys are not supported in this browser");
      return;
    }
    setBiometricLoading(true);
    try {
      const { challengeKey, options } = await webauthnLoginStart(trimmedEmail);
      const requestOptions: CredentialRequestOptionsJSON =
        "publicKey" in options
          ? options
          : {
              publicKey: options as unknown as NonNullable<
                CredentialRequestOptionsJSON["publicKey"]
              >,
            };
      const credential = await webauthnGet(requestOptions);
      const res = await webauthnLoginFinish(
        trimmedEmail,
        challengeKey,
        credential
      );
      setToken(res.token);
      setStoredUser(res.user);
      setSession(res.token, res.user);
      router.replace("/");
    } catch (err) {
      if (err instanceof DOMException && err.name === "NotAllowedError") {
        setError("Passkey verification was cancelled or timed out");
      } else {
        setError(err instanceof Error ? err.message : "Biometric login failed");
      }
    } finally {
      setBiometricLoading(false);
    }
  };

  return (
    <div className="min-h-dvh flex items-center justify-center bg-[#0b0f17] px-4 py-8">
      <Card className="w-full max-w-md border-border bg-[#121826] text-slate-200 shadow-2xl">
        <CardHeader className="text-center pb-2">
          <div className="mx-auto mb-3 flex size-12 items-center justify-center rounded-full border border-sky-400/30 bg-sky-400/10 text-sky-400">
            <Mic className="size-5" />
          </div>
          <CardTitle className="text-xl font-semibold text-slate-100">
            {resetMode ? "Reset your password" : "Sign in to Hermes Voice"}
          </CardTitle>
          <CardDescription className="text-xs text-slate-400">
            {resetMode
              ? resetStep === "request"
                ? "Enter your email address to receive a password reset code"
                : "Enter your reset code and choose a new password"
              : "Enter your email and password to access your projects"}
          </CardDescription>
        </CardHeader>

        <CardContent className="pt-4">
          {resetMode ? (
            <>
              {resetError && (
                <div
                  role="alert"
                  className="mb-4 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-300"
                >
                  {resetError}
                </div>
              )}

              {resetInfo && (
                <div
                  role="status"
                  className="mb-4 rounded-lg border border-sky-500/30 bg-sky-500/10 p-3 text-xs text-sky-200 break-all"
                >
                  {resetInfo}
                </div>
              )}

              {resetStep === "request" ? (
                <form onSubmit={handleRequestResetCode} className="space-y-4">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="reset-email"
                      className="block text-xs font-medium text-slate-300"
                    >
                      Email
                    </label>
                    <Input
                      id="reset-email"
                      type="email"
                      placeholder="you@example.com"
                      value={resetEmail}
                      onChange={(e) => setResetEmail(e.target.value)}
                      required
                      autoComplete="email"
                      className="h-10 bg-[#0b0f17] text-slate-100"
                    />
                  </div>

                  <Button
                    type="submit"
                    disabled={resetLoading}
                    className="h-10 w-full font-medium"
                  >
                    {resetLoading ? (
                      <>
                        <Loader2 className="size-4 animate-spin" />
                        Sending reset code…
                      </>
                    ) : (
                      "Send reset code"
                    )}
                  </Button>
                </form>
              ) : (
                <form onSubmit={handleConfirmReset} className="space-y-4">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="reset-token"
                      className="block text-xs font-medium text-slate-300"
                    >
                      Reset code
                    </label>
                    <Input
                      id="reset-token"
                      type="text"
                      placeholder="Enter reset code"
                      value={resetToken}
                      onChange={(e) => setResetToken(e.target.value)}
                      required
                      autoComplete="one-time-code"
                      className="h-10 bg-[#0b0f17] text-slate-100"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="reset-new-password"
                      className="block text-xs font-medium text-slate-300"
                    >
                      New password
                    </label>
                    <Input
                      id="reset-new-password"
                      type="password"
                      placeholder="At least 8 characters"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      required
                      minLength={8}
                      autoComplete="new-password"
                      className="h-10 bg-[#0b0f17] text-slate-100"
                    />
                  </div>

                  <Button
                    type="submit"
                    disabled={resetLoading}
                    className="h-10 w-full font-medium"
                  >
                    {resetLoading ? (
                      <>
                        <Loader2 className="size-4 animate-spin" />
                        Resetting password…
                      </>
                    ) : (
                      "Reset password"
                    )}
                  </Button>
                </form>
              )}

              <Button
                type="button"
                variant="ghost"
                disabled={resetLoading}
                onClick={closeResetMode}
                className="mt-3 h-9 w-full text-xs text-slate-400 hover:text-slate-200"
              >
                <ArrowLeft className="size-3.5" />
                Back to sign in
              </Button>
            </>
          ) : (
            <>
              {error && (
                <div
                  role="alert"
                  className="mb-4 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-300"
                >
                  {error}
                </div>
              )}

              {successMessage && (
                <div
                  role="status"
                  className="mb-4 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-300"
                >
                  {successMessage}
                </div>
              )}

              <form onSubmit={handleSubmit} className="space-y-4">
                <div className="space-y-1.5">
                  <label
                    htmlFor="login-email"
                    className="block text-xs font-medium text-slate-300"
                  >
                    Email
                  </label>
                  <Input
                    id="login-email"
                    type="email"
                    placeholder="you@example.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    required
                    autoComplete="email"
                    className="h-10 bg-[#0b0f17] text-slate-100"
                  />
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="login-password"
                    className="block text-xs font-medium text-slate-300"
                  >
                    Password
                  </label>
                  <Input
                    id="login-password"
                    type="password"
                    placeholder="••••••••"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    autoComplete="current-password"
                    className="h-10 bg-[#0b0f17] text-slate-100"
                  />
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={openResetMode}
                      className="text-xs font-medium text-sky-400 hover:underline"
                    >
                      Forgot password?
                    </button>
                  </div>
                </div>

                <Button
                  type="submit"
                  disabled={anyLoginBusy}
                  className="h-10 w-full font-medium"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="size-4 animate-spin" />
                      Signing in…
                    </>
                  ) : (
                    "Sign in"
                  )}
                </Button>
              </form>

              <div className="relative my-4">
                <div className="absolute inset-0 flex items-center">
                  <span className="w-full border-t border-border" />
                </div>
                <div className="relative flex justify-center text-[11px] uppercase">
                  <span className="bg-[#121826] px-2 text-slate-400">or</span>
                </div>
              </div>

              <div className="space-y-2.5">
                <Button
                  type="button"
                  variant="outline"
                  disabled={anyLoginBusy}
                  onClick={handlePasskeyLogin}
                  className="h-10 w-full font-medium"
                >
                  {biometricLoading ? (
                    <>
                      <Loader2 className="size-4 animate-spin" />
                      Verifying passkey…
                    </>
                  ) : (
                    <>
                      <Fingerprint className="size-4" />
                      Login with biometrics / passkey
                    </>
                  )}
                </Button>

                <Button
                  type="button"
                  variant="outline"
                  disabled={anyLoginBusy}
                  onClick={handleDemoLogin}
                  className="h-10 w-full font-medium"
                >
                  {demoLoading ? (
                    <>
                      <Loader2 className="size-4 animate-spin" />
                      Signing in as demo…
                    </>
                  ) : (
                    <>
                      <KeyRound className="size-4" />
                      Demo master login
                    </>
                  )}
                </Button>
              </div>
            </>
          )}
        </CardContent>

        <CardFooter className="justify-center border-border bg-[#0f1522] py-3.5 text-xs text-slate-400">
          Don&apos;t have an account?{" "}
          <Link
            href="/register"
            className="ml-1 font-medium text-sky-400 hover:underline"
          >
            Create one
          </Link>
        </CardFooter>
      </Card>
    </div>
  );
}
