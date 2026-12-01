"use client";

import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Loader2,
  Mic,
  ShieldAlert,
  Wrench,
  XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ChatMessage } from "@/lib/types";
import { cn } from "@/lib/utils";

interface MessageListProps {
  messages: ChatMessage[];
  onApprove: (
    msgId: string,
    runId: string,
    requestId: string,
    choice: string
  ) => void;
}

function formatTime(iso: string): string {
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 900);
    } catch {
      // Clipboard unavailable
    }
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      title="Copy message"
      aria-label="Copy message"
      className="inline-flex items-center justify-center rounded p-1 text-slate-400 opacity-70 transition hover:bg-white/10 hover:text-slate-100 hover:opacity-100"
    >
      {copied ? (
        <Check className="size-3 text-emerald-400" />
      ) : (
        <Copy className="size-3" />
      )}
    </button>
  );
}

export function MessageList({ messages, onApprove }: MessageListProps) {
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages]);

  return (
    <main aria-live="polite" className="flex-1 overflow-y-auto px-4 py-6">
      <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col gap-3">
        {messages.length === 0 ? (
          <div className="m-auto flex max-w-sm flex-col items-center gap-3 text-center text-slate-400">
            <div className="flex size-12 items-center justify-center rounded-full border border-slate-800 bg-[#121826]">
              <Mic className="size-5 text-sky-400" />
            </div>
            <p className="text-base font-medium text-slate-200">
              How can I help with this project?
            </p>
            <p className="text-xs leading-relaxed text-slate-400">
              Type a message below, hold the mic button or Spacebar to attach
              voice, or toggle Hands-Free mode.
            </p>
          </div>
        ) : (
          messages.map((msg) => {
            if (msg.role === "user" || msg.role === "assistant") {
              const isUser = msg.role === "user";
              return (
                <div
                  key={msg.id}
                  className={cn(
                    "group relative max-w-[85%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed whitespace-pre-wrap break-words",
                    isUser
                      ? "self-end rounded-br-sm bg-[#172554] text-slate-100"
                      : "self-start rounded-bl-sm border border-border bg-[#121826] text-slate-200"
                  )}
                >
                  <div>
                    {msg.text}
                    {msg.streaming && (
                      <span className="ml-1 inline-block h-3.5 w-1.5 animate-pulse bg-sky-400 align-middle" />
                    )}
                  </div>
                  <div className="mt-1.5 flex items-center justify-end gap-1.5 text-[10px] text-slate-400">
                    <span>{formatTime(msg.ts)}</span>
                    {msg.text && <CopyButton text={msg.text} />}
                  </div>
                </div>
              );
            }

            if (msg.role === "system") {
              return (
                <div
                  key={msg.id}
                  className="flex items-center gap-2 self-center rounded-full border border-sky-400/30 bg-sky-400/10 px-3 py-1 text-xs text-slate-300"
                >
                  <span>{msg.text}</span>
                  <span className="text-[10px] text-slate-400">
                    {formatTime(msg.ts)}
                  </span>
                  <CopyButton text={msg.text} />
                </div>
              );
            }

            if (msg.role === "error") {
              return (
                <div
                  key={msg.id}
                  className="flex max-w-[90%] items-center gap-2 self-center rounded-xl border border-red-500/40 bg-red-500/15 px-3 py-2 text-xs text-red-200"
                >
                  <AlertTriangle className="size-3.5 shrink-0 text-red-400" />
                  <span className="break-words">{msg.text}</span>
                  <CopyButton text={msg.text} />
                </div>
              );
            }

            if (msg.role === "tool") {
              const done = msg.toolStatus === "completed";
              const failed = done && msg.toolError;
              return (
                <div
                  key={msg.id}
                  className={cn(
                    "flex max-w-[88%] items-center gap-2 self-start rounded-lg border px-2.5 py-1.5 font-mono text-xs",
                    !done &&
                      "border-dashed border-slate-700 bg-[#121826]/85 text-slate-400",
                    done &&
                      !failed &&
                      "border-emerald-500/35 bg-[#121826]/90 text-emerald-300",
                    failed &&
                      "border-red-500/40 bg-[#121826]/90 text-red-300"
                  )}
                >
                  {!done ? (
                    <Loader2 className="size-3.5 shrink-0 animate-spin text-sky-400" />
                  ) : failed ? (
                    <XCircle className="size-3.5 shrink-0 text-red-400" />
                  ) : (
                    <CheckCircle2 className="size-3.5 shrink-0 text-emerald-400" />
                  )}
                  <Wrench className="size-3 shrink-0 opacity-60" />
                  <span className="truncate">{msg.text}</span>
                </div>
              );
            }

            if (msg.role === "approval") {
              const choices = msg.choices ?? ["once", "session", "deny"];
              const resolved = Boolean(msg.decision);
              return (
                <Card
                  key={msg.id}
                  className="gap-2.5 self-stretch border-amber-500/45 bg-amber-500/10 p-3 text-xs text-slate-200"
                >
                  <div className="flex items-start gap-2">
                    <ShieldAlert className="mt-0.5 size-4 shrink-0 text-amber-400" />
                    <span className="font-medium">
                      {msg.description ||
                        msg.text ||
                        "Hermes requests approval to run a command:"}
                    </span>
                  </div>
                  {msg.command && (
                    <pre className="overflow-x-auto rounded-lg border border-border bg-[#0b0f17] px-2.5 py-2 font-mono text-xs text-slate-200">
                      {msg.command}
                    </pre>
                  )}
                  <div className="flex flex-wrap gap-1.5">
                    {choices.map((ch) => {
                      const isDeny = ch.toLowerCase() === "deny";
                      return (
                        <Button
                          key={ch}
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={resolved}
                          onClick={() =>
                            onApprove(
                              msg.id,
                              msg.runId || "",
                              msg.requestId || "",
                              ch
                            )
                          }
                          className={cn(
                            "rounded-full capitalize",
                            isDeny
                              ? "border-red-500/60 text-red-300 hover:bg-red-500/15 hover:text-red-200"
                              : "border-emerald-500/60 text-emerald-300 hover:bg-emerald-500/15 hover:text-emerald-200"
                          )}
                        >
                          {ch}
                        </Button>
                      );
                    })}
                  </div>
                  {msg.decision && (
                    <div className="text-[11px] text-slate-400">
                      Decision:{" "}
                      <span className="font-medium text-slate-200">
                        {msg.decision}
                      </span>
                    </div>
                  )}
                </Card>
              );
            }

            return null;
          })
        )}
        <div ref={bottomRef} />
      </div>
    </main>
  );
}
