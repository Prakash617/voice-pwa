"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { VoiceApp } from "@/components/voice/voice-app";
import { useAuth } from "@/components/auth/auth-provider";

export default function Home() {
  const router = useRouter();
  const { isAuthenticated, loading } = useAuth();

  useEffect(() => {
    if (!loading && !isAuthenticated) {
      router.replace("/login");
    }
  }, [loading, isAuthenticated, router]);

  if (loading || !isAuthenticated) {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-[#0b0f17] text-slate-400">
        <Loader2 className="size-6 animate-spin text-sky-400" />
      </div>
    );
  }

  return <VoiceApp />;
}
