"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  create as webauthnCreate,
  supported as webauthnSupported,
  type CredentialCreationOptionsJSON,
} from "@github/webauthn-json";
import { CheckCircle2, Fingerprint, Loader2, Mic } from "lucide-react";
import { useAuth } from "@/components/auth/auth-provider";
import { webauthnRegisterFinish, webauthnRegisterStart } from "@/lib/auth";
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

export default function RegisterPage() {
  const router = useRouter();
  const { register, isAuthenticated, loading } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [passkeyStep, setPasskeyStep] = useState(false);
  const [passkeyLoading, setPasskeyLoading] = useState(false);

  useEffect(() => {
    if (!loading && isAuthenticated && !passkeyStep) {
      router.replace("/");
    }
  }, [isAuthenticated, loading, passkeyStep, router]);

  if (loading || (isAuthenticated && !passkeyStep)) {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-[#0b0f17] text-slate-400">
        <Loader2 className="size-6 animate-spin text-sky-400" />
      </div>
    );
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (password.trim().length < 8) {
      setError("Password must be at least 8 characters");
      return;
    }
    setSubmitting(true);
    setPasskeyStep(true);
    try {
      await register(email.trim(), password);
    } catch (err) {
      setPasskeyStep(false);
      setError(err instanceof Error ? err.message : "Registration failed");
    } finally {
      setSubmitting(false);
    }
  };

  const handlePasskeySetup = async () => {
    setError("");
    if (!webauthnSupported()) {
      setError("Biometrics / passkeys are not supported in this browser");
      return;
    }
    setPasskeyLoading(true);
    try {
      const trimmedEmail = email.trim();
      const { challengeKey, options } =
        await webauthnRegisterStart(trimmedEmail);
      const creationOptions: CredentialCreationOptionsJSON =
        "publicKey" in options
          ? options
          : {
              publicKey:
                options as unknown as CredentialCreationOptionsJSON["publicKey"],
            };
      const credential = await webauthnCreate(creationOptions);
      await webauthnRegisterFinish(trimmedEmail, challengeKey, credential);
      router.replace("/");
    } catch (err) {
      if (err instanceof DOMException && err.name === "NotAllowedError") {
        setError("Passkey setup was cancelled or timed out");
      } else {
        setError(
          err instanceof Error ? err.message : "Failed to set up passkey"
        );
      }
    } finally {
      setPasskeyLoading(false);
    }
  };

  if (passkeyStep && isAuthenticated) {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-[#0b0f17] px-4 py-8">
        <Card className="w-full max-w-md border-border bg-[#121826] text-slate-200 shadow-2xl">
          <CardHeader className="text-center pb-2">
            <div className="mx-auto mb-3 flex size-12 items-center justify-center rounded-full border border-emerald-400/30 bg-emerald-400/10 text-emerald-400">
              <CheckCircle2 className="size-5" />
            </div>
            <CardTitle className="text-xl font-semibold text-slate-100">
              Set up biometrics / passkey
            </CardTitle>
            <CardDescription className="text-xs text-slate-400">
              Account created for {email.trim()}. Add a passkey for faster
              biometric sign-in on this device.
            </CardDescription>
          </CardHeader>

          <CardContent className="pt-4 space-y-3">
            {error && (
              <div
                role="alert"
                className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-300"
              >
                {error}
              </div>
            )}

            <Button
              type="button"
              disabled={passkeyLoading}
              onClick={handlePasskeySetup}
              className="h-10 w-full font-medium"
            >
              {passkeyLoading ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  Setting up passkey…
                </>
              ) : (
                <>
                  <Fingerprint className="size-4" />
                  Set up biometrics / passkey
                </>
              )}
            </Button>

            <Button
              type="button"
              variant="ghost"
              disabled={passkeyLoading}
              onClick={() => router.replace("/")}
              className="h-10 w-full text-slate-400 hover:text-slate-200"
            >
              Skip for now
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="min-h-dvh flex items-center justify-center bg-[#0b0f17] px-4 py-8">
      <Card className="w-full max-w-md border-border bg-[#121826] text-slate-200 shadow-2xl">
        <CardHeader className="text-center pb-2">
          <div className="mx-auto mb-3 flex size-12 items-center justify-center rounded-full border border-sky-400/30 bg-sky-400/10 text-sky-400">
            <Mic className="size-5" />
          </div>
          <CardTitle className="text-xl font-semibold text-slate-100">
            Create an account
          </CardTitle>
          <CardDescription className="text-xs text-slate-400">
            Sign up for Hermes Voice to manage your voice &amp; chat projects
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
                htmlFor="register-email"
                className="block text-xs font-medium text-slate-300"
              >
                Email
              </label>
              <Input
                id="register-email"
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
                htmlFor="register-password"
                className="block text-xs font-medium text-slate-300"
              >
                Password
              </label>
              <Input
                id="register-password"
                type="password"
                placeholder="Minimum 8 characters"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={8}
                autoComplete="new-password"
                className="h-10 bg-[#0b0f17] text-slate-100"
              />
            </div>

            <Button
              type="submit"
              disabled={submitting}
              className="h-10 w-full font-medium"
            >
              {submitting ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  Creating account…
                </>
              ) : (
                "Create account"
              )}
            </Button>
          </form>
        </CardContent>

        <CardFooter className="justify-center border-border bg-[#0f1522] py-3.5 text-xs text-slate-400">
          Already have an account?{" "}
          <Link
            href="/login"
            className="ml-1 font-medium text-sky-400 hover:underline"
          >
            Sign in
          </Link>
        </CardFooter>
      </Card>
    </div>
  );
}
