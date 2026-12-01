"use client";

import {
  Download,
  LogOut,
  Menu,
  RotateCcw,
  Settings,
  Volume2,
  VolumeX,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { ConnectionState } from "@/lib/types";
import { cn } from "@/lib/utils";
import { useAuth } from "@/components/auth/auth-provider";

interface HeaderBarProps {
  projectName: string;
  connState: ConnectionState;
  connLabel: string;
  showBgIndicator: boolean;
  speakTextReplies: boolean;
  canInstall: boolean;
  onOpenSidebar: () => void;
  onToggleSpeakText: () => void;
  onOpenSettings: () => void;
  onInstall: () => void;
  onReset: () => void;
}

export function HeaderBar({
  projectName,
  connState,
  connLabel,
  showBgIndicator,
  speakTextReplies,
  canInstall,
  onOpenSidebar,
  onToggleSpeakText,
  onOpenSettings,
  onInstall,
  onReset,
}: HeaderBarProps) {
  const { user, logout } = useAuth();

  return (
    <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-[#0b0f17]/95 px-4 py-3 backdrop-blur-sm">
      <div className="flex min-w-0 flex-wrap items-center gap-2.5">
        <Button
          type="button"
          size="icon-sm"
          variant="outline"
          onClick={onOpenSidebar}
          aria-label="Open projects menu"
          className="md:hidden rounded-lg"
        >
          <Menu className="size-4" />
        </Button>

        <div className="flex min-w-0 items-center gap-2">
          <span
            aria-hidden="true"
            className={cn(
              "size-2.5 shrink-0 rounded-full transition-colors",
              connState === "online" &&
                "bg-emerald-500 shadow-[0_0_8px_#22c55e]",
              connState === "connecting" && "bg-amber-500",
              connState === "offline" && "bg-red-500"
            )}
          />
          <h1 className="truncate text-sm font-semibold tracking-tight text-slate-100">
            {projectName}
          </h1>
          <span className="shrink-0 text-xs text-slate-400">{connLabel}</span>
        </div>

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
        {user?.email && (
          <span className="hidden lg:inline-block max-w-[160px] truncate text-xs text-slate-400 mr-1">
            {user.email}
          </span>
        )}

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
                Speak: {speakTextReplies ? "On" : "Off"}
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
              <span className="hidden sm:inline">Clear</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>Clear project messages and reset session</TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={logout}
              className="rounded-full text-xs text-destructive hover:bg-destructive/10"
            >
              <LogOut className="size-3.5" />
              <span className="hidden sm:inline">Logout</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>Sign out</TooltipContent>
        </Tooltip>
      </div>
    </header>
  );
}
