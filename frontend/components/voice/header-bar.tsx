"use client";

import { Download, RotateCcw, Settings, Volume2, VolumeX } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { ConnectionState } from "@/lib/types";
import { cn } from "@/lib/utils";

interface HeaderBarProps {
  connState: ConnectionState;
  connLabel: string;
  showBgIndicator: boolean;
  speakTextReplies: boolean;
  canInstall: boolean;
  onToggleSpeakText: () => void;
  onOpenSettings: () => void;
  onInstall: () => void;
  onReset: () => void;
}

export function HeaderBar({
  connState,
  connLabel,
  showBgIndicator,
  speakTextReplies,
  canInstall,
  onToggleSpeakText,
  onOpenSettings,
  onInstall,
  onReset,
}: HeaderBarProps) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
      <div className="flex flex-wrap items-center gap-2.5">
        <span
          aria-hidden="true"
          className={cn(
            "size-2.5 rounded-full transition-colors",
            connState === "online" && "bg-emerald-500 shadow-[0_0_8px_#22c55e]",
            connState === "connecting" && "bg-amber-500",
            connState === "offline" && "bg-red-500"
          )}
        />
        <span className="text-sm font-semibold tracking-tight text-slate-100">
          Hermes Voice
        </span>
        <span className="text-xs text-slate-400">{connLabel}</span>
        {showBgIndicator && (
          <Badge
            variant="outline"
            className="animate-pulse border-sky-400/60 bg-sky-400/10 text-sky-300"
          >
            <span className="size-1.5 rounded-full bg-sky-400" />
            Hermes working in background
          </Badge>
        )}
      </div>

      <div className="flex items-center gap-1.5">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              size="sm"
              variant="outline"
              aria-pressed={speakTextReplies}
              onClick={onToggleSpeakText}
              className={cn(
                "rounded-full text-xs",
                speakTextReplies
                  ? "border-emerald-500/70 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20 hover:text-emerald-200"
                  : "text-slate-300"
              )}
            >
              {speakTextReplies ? (
                <Volume2 className="size-3.5" />
              ) : (
                <VolumeX className="size-3.5" />
              )}
              <span className="hidden sm:inline">
                Speak Text: {speakTextReplies ? "On" : "Off"}
              </span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>Speak replies to typed messages</TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              size="icon-sm"
              variant="outline"
              onClick={onOpenSettings}
              aria-label="Settings"
              className="rounded-full"
            >
              <Settings className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Settings</TooltipContent>
        </Tooltip>

        {canInstall && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={onInstall}
            className="rounded-full border-sky-400/50 text-sky-300 hover:bg-sky-400/10 text-xs"
          >
            <Download className="size-3.5" />
            Install
          </Button>
        )}

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={onReset}
              className="rounded-full text-xs"
            >
              <RotateCcw className="size-3.5" />
              <span className="hidden sm:inline">Reset</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>Clear log and reset Hermes session</TooltipContent>
        </Tooltip>
      </div>
    </header>
  );
}
