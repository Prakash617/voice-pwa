"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  get as webauthnGet,
  supported as webauthnSupported,
  type CredentialRequestOptionsJSON,
} from "@github/webauthn-json";
import { Fingerprint, Loader2, Mic } from "lucide-react";
import { useAuth } from "@/components/auth/auth-provider";
import {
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

export default function LoginPage() {
  const router = useRouter();
  const { login, setSession, isAuthenticated, loading } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [biometricLoading, setBiometricLoading] = useState(false);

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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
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

  const handlePasskeyLogin = async () => {
    setError("");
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
            Sign in to Hermes Voice
          </CardTitle>
          <CardDescription className="text-xs text-slate-400">
            Enter your email and password to access your projects
          </CardDescription>
        </CardHeader>

        <CardContent className="pt-4">
          {error && (
            <div
              role="alert"
              className="mb-4 rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-300"
            >
              {error}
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
            </div>

            <Button
              type="submit"
              disabled={submitting || biometricLoading}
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

          <Button
            type="button"
            variant="outline"
            disabled={submitting || biometricLoading}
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
