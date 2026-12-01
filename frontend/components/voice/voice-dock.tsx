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
    setText("");
    await onSendText(val);
  };

  const isListening = uiState === "listening";
  const isBusy = uiState === "transcribing" || uiState === "thinking";
  const isSpeaking = uiState === "speaking";

  const scale = 1 + audioLevel * 0.14;
  const glowSpread = 14 + audioLevel * 34;
  const glowAlpha = 0.25 + audioLevel * 0.55;
  const glowColor = isListening
    ? `rgba(34, 197, 94, ${glowAlpha.toFixed(3)})`
    : `rgba(56, 189, 248, ${glowAlpha.toFixed(3)})`;

  return (
    <footer className="flex flex-col items-center gap-3 border-t border-border px-4 py-3.5">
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

      <form
        onSubmit={handleSubmit}
        autoComplete="off"
        className="flex w-full items-center gap-2"
      >
        <Input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Message or /command Hermes…"
          aria-label="Message Hermes"
          className="h-10 flex-1 rounded-full border-border bg-[#121826] px-4 text-sm text-slate-100 placeholder:text-slate-400 focus-visible:border-sky-400 focus-visible:ring-sky-400/25"
        />
        <Button
          type="submit"
          variant="outline"
          className="h-10 rounded-full border-sky-400/70 px-4 font-medium text-sky-400 hover:bg-sky-400/15 hover:text-sky-300"
        >
          <Send className="size-3.5" />
          <span>Send</span>
        </Button>
      </form>

      <div className="min-h-[1.4em] text-center text-xs text-slate-400">
        {stateText}
      </div>

      <div className="flex w-full items-center justify-center gap-5">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="outline"
              aria-pressed={handsFree}
              onClick={() => void onToggleHandsFree()}
              className={cn(
                "rounded-full px-3.5 text-xs",
                handsFree
                  ? "border-emerald-500/70 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20 hover:text-emerald-200"
                  : "bg-[#121826] text-slate-300"
              )}
            >
              {handsFree ? (
                <Mic className="size-3.5" />
              ) : (
                <MicOff className="size-3.5" />
              )}
              <span>{handsFree ? "Hands-Free: On" : "Hands-Free"}</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            Continuous voice activity detection with barge-in
          </TooltipContent>
        </Tooltip>

        <button
          type="button"
          data-state={uiState}
          aria-label="Voice control"
          onPointerDown={onPttPointerDown}
          onPointerUp={onPttPointerUp}
          onPointerCancel={onPttPointerCancel}
          style={{
            transform: `scale(${scale.toFixed(3)})`,
            boxShadow: `0 0 ${glowSpread.toFixed(1)}px ${glowColor}`,
          }}
          className={cn(
            "grid size-20 touch-none select-none place-items-center rounded-full border-2 bg-[radial-gradient(circle_at_35%_30%,#1e3a5f,#0f172a)] text-slate-100 transition-[border-color,box-shadow,transform] duration-75 outline-none focus-visible:ring-3 focus-visible:ring-sky-400/50",
            !isListening && !isBusy && !isSpeaking && "border-sky-400",
            isListening && "border-emerald-500 text-emerald-300",
            isBusy && "border-amber-500 text-amber-300",
            isSpeaking && "border-sky-400 text-sky-300"
          )}
        >
          <Mic className="pointer-events-none size-7" />
        </button>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="outline"
              disabled={!canStop}
              onClick={onStop}
              className="rounded-full bg-[#121826] px-4 text-xs text-slate-200 hover:border-red-400 hover:text-red-300"
            >
              <Square className="size-3 fill-current" />
              <span>Stop</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>Interrupt playback or active run (Esc)</TooltipContent>
        </Tooltip>
      </div>
    </footer>
  );
}
