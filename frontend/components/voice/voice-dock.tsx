"use client";

import { FormEvent, useState } from "react";
import { Mic, MicOff, Send, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { VoiceState } from "@/lib/types";
import { cn } from "@/lib/utils";

const QUICK_COMMANDS = ["/status", "/new", "/stop", "/help", "/reset"];

interface VoiceDockProps {
  uiState: VoiceState;
  stateText: string;
  handsFree: boolean;
  canStop: boolean;
  audioLevel: number;
  pttDraft: string;
  setPttDraft: (text: string) => void;
  sendPttDraft: () => Promise<void>;
  onSendText: (text: string) => Promise<void>;
  onToggleHandsFree: () => Promise<void>;
  onStop: () => void;
  onPttPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => void;
  onPttPointerUp: (e: React.PointerEvent<HTMLButtonElement>) => void;
  onPttPointerCancel: () => void;
}

export function VoiceDock({
  uiState,
  stateText,
  handsFree,
  canStop,
  audioLevel,
  pttDraft,
  setPttDraft,
  sendPttDraft,
  onSendText,
  onToggleHandsFree,
  onStop,
  onPttPointerDown,
  onPttPointerUp,
  onPttPointerCancel,
}: VoiceDockProps) {
  const [text, setText] = useState("");

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const val = text;
    if (!val.trim()) return;
    setText("");
    await onSendText(val);
  };

  const isListening = uiState === "listening";
  const isBusy = uiState === "transcribing" || uiState === "thinking";
  const isSpeaking = uiState === "speaking";

  const scale = 1 + audioLevel * 0.1;
  const glowSpread = 8 + audioLevel * 22;
  const glowAlpha = 0.2 + audioLevel * 0.55;
  const glowColor = isListening
    ? `rgba(34, 197, 94, ${glowAlpha.toFixed(3)})`
    : `rgba(56, 189, 248, ${glowAlpha.toFixed(3)})`;

  return (
    <footer className="border-t border-border bg-[#0b0f17] px-4 py-3">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-2">
        <div
          aria-label="Hermes commands"
          className="flex w-full items-center gap-1.5 overflow-x-auto pb-0.5"
        >
          {QUICK_COMMANDS.map((cmd) => (
            <Button
              key={cmd}
              type="button"
              size="xs"
              variant="outline"
              onClick={() => void onSendText(cmd)}
              className="shrink-0 rounded-full border-border bg-[#121826] font-mono text-xs text-slate-400 hover:border-sky-400 hover:text-slate-200"
            >
              {cmd}
            </Button>
          ))}
        </div>

        {pttDraft && (
          <div className="flex w-full items-center gap-2 rounded-2xl border border-amber-500/40 bg-amber-500/10 p-2 shadow-lg focus-within:border-amber-400/70">
            <Input
              value={pttDraft}
              onChange={(e) => setPttDraft(e.target.value)}
              placeholder="Voice draft — review then send…"
              aria-label="Voice draft"
              className="h-9 flex-1 border-0 bg-transparent px-2 text-sm text-slate-100 shadow-none placeholder:text-amber-200 focus-visible:ring-0"
            />
            <Button
              type="button"
              size="icon"
              variant="outline"
              onClick={() => void sendPttDraft()}
              disabled={!pttDraft.trim()}
              aria-label="Send voice draft"
              className="size-9 shrink-0 rounded-xl border-amber-400 bg-amber-500/20 text-amber-300 hover:bg-amber-500/30 disabled:opacity-40"
            >
              <Send className="size-4" />
            </Button>
          </div>
        )}

        <form
          onSubmit={handleSubmit}
          autoComplete="off"
          className="flex w-full items-center gap-2 rounded-2xl border border-border bg-[#121826] p-1.5 shadow-lg focus-within:border-sky-400/70"
        >
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-pressed={handsFree}
                onClick={() => void onToggleHandsFree()}
                aria-label={
                  handsFree ? "Disable hands-free VAD" : "Enable hands-free VAD"
                }
                className={cn(
                  "size-9 shrink-0 rounded-xl",
                  handsFree
                    ? "bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25"
                    : "text-slate-400 hover:text-slate-200"
                )}
              >
                {handsFree ? (
                  <Mic className="size-4" />
                ) : (
                  <MicOff className="size-4" />
                )}
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {handsFree
                ? "Hands-free VAD active (click to turn off)"
                : "Enable hands-free continuous voice"}
            </TooltipContent>
          </Tooltip>

          <Input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Message Hermes or hold mic to attach voice…"
            aria-label="Message Hermes"
            className="h-9 flex-1 border-0 bg-transparent px-2 text-sm text-slate-100 shadow-none placeholder:text-slate-400 focus-visible:ring-0"
          />

          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                data-state={uiState}
                aria-label="Attach voice (hold or tap to talk)"
                onPointerDown={onPttPointerDown}
                onPointerUp={onPttPointerUp}
                onPointerCancel={onPttPointerCancel}
                style={{
                  transform:
                    isListening || isSpeaking
                      ? `scale(${scale.toFixed(3)})`
                      : undefined,
                  boxShadow:
                    isListening || isSpeaking
                      ? `0 0 ${glowSpread.toFixed(1)}px ${glowColor}`
                      : undefined,
                }}
                className={cn(
                  "grid size-9 shrink-0 touch-none select-none place-items-center rounded-xl border transition-[border-color,box-shadow,transform] duration-75 outline-none focus-visible:ring-2 focus-visible:ring-sky-400/50",
                  !isListening &&
                    !isBusy &&
                    !isSpeaking &&
                    "border-border bg-[#0b0f17] text-sky-400 hover:border-sky-400",
                  isListening &&
                    "border-emerald-500 bg-emerald-500/15 text-emerald-300",
                  isBusy && "border-amber-500 bg-amber-500/15 text-amber-300",
                  isSpeaking && "border-sky-400 bg-sky-400/15 text-sky-300"
                )}
              >
                <Mic className="pointer-events-none size-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent>Hold or tap to attach voice</TooltipContent>
          </Tooltip>

          {canStop && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  size="icon"
                  variant="outline"
                  onClick={onStop}
                  aria-label="Stop active run or playback"
                  className="size-9 shrink-0 rounded-xl border-red-500/50 bg-red-500/10 text-red-300 hover:bg-red-500/20"
                >
                  <Square className="size-3.5 fill-current" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Stop (Esc)</TooltipContent>
            </Tooltip>
          )}

          <Button
            type="submit"
            size="icon"
            disabled={!text.trim()}
            aria-label="Send message"
            className="size-9 shrink-0 rounded-xl bg-sky-400 text-[#07131f] hover:bg-sky-300 disabled:opacity-40"
          >
            <Send className="size-4" />
          </Button>
        </form>

        <div className="flex items-center justify-between px-1 text-[11px] text-slate-400">
          <span>{stateText}</span>
          <span className="hidden sm:inline text-slate-500">
            {handsFree ? "Hands-Free VAD On" : "Spacebar: hold to speak"}
          </span>
        </div>
      </div>
    </footer>
  );
}
