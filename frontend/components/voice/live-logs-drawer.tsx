"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Logs, Terminal, X, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Badge } from "@/components/ui/badge";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Separator } from "@/components/ui/separator";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { LogEntry } from "@/lib/types";
import { connectLogs, disconnectLogs, fetchRecentLogs, onLog } from "@/lib/log-client";
import { cn } from "@/lib/utils";

const LEVEL_COLORS: Record<string, string> = {
  info: "text-slate-300",
  warn: "text-amber-400",
  error: "text-red-400",
  debug: "text-slate-500",
  system: "text-sky-400",
};

const SOURCE_LABELS: Record<string, string> = {
  hermes: "Hermes",
  voice: "Voice",
  antigravity: "Antigravity",
  opencode: "OpenCode",
  terminal: "Terminal",
  system: "System",
};

export function LiveLogsDrawer() {
  const [open, setOpen] = useState(false);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [levelFilter, setLevelFilter] = useState("all");
  const [sourceFilter, setSourceFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [autoScroll, setAutoScroll] = useState(true);
  const scrollRef = useRef<HTMLDivElement>(null);
  const esRef = useRef<ReturnType<typeof onLog> | null>(null);

  useEffect(() => {
    (async () => {
      const recent = await fetchRecentLogs(200);
      setLogs(Array.isArray(recent) ? recent : []);
    })();
    connectLogs();
    esRef.current = onLog((entry) => {
      setLogs((prev) => {
        const next = [...prev, entry];
        if (next.length > 500) next.shift();
        return next;
      });
    });
    return () => {
      disconnectLogs();
      esRef.current?.();
    };
  }, []);

  const filtered = logs.filter((e) => {
    if (levelFilter !== "all" && e.level !== levelFilter) return false;
    if (sourceFilter !== "all" && e.source !== sourceFilter) return false;
    if (search && !e.msg.toLowerCase().includes(search.toLowerCase()))
      return false;
    return true;
  });

  const toggleOpen = useCallback(() => setOpen((o) => !o), []);

  return (
    <div className="relative">
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            size="icon"
            variant="outline"
            onClick={toggleOpen}
            aria-label="Toggle live logs panel"
            className={cn(
              "rounded-full border-border text-slate-400 hover:border-sky-400 hover:text-slate-200",
              open && "border-sky-400 text-sky-300"
            )}
          >
            <Logs className="size-4" />
          </Button>
        </TooltipTrigger>
        <TooltipContent>Live Terminal & Tool Logs</TooltipContent>
      </Tooltip>

      {/* Slide-out panel (right side) */}
      <div
        className={cn(
          "fixed top-0 right-0 h-full w-[420px] max-w-[90vw] z-50 flex flex-col border-l border-l-border bg-[#0b0f17] shadow-2xl",
          open ? "translate-x-0" : "translate-x-full transition-transform duration-300"
        )}
      >
        <div className="flex items-center justify-between px-3 py-2 border-b border-border bg-[#0b0f17]/80 backdrop-blur">
          <Card className="flex flex-row items-center gap-2 rounded-lg border border-transparent bg-transparent p-0">
            <CardHeader className="px-0 py-0">
              <CardTitle className="text-sm font-semibold text-slate-100">
                Live Terminal & Tool Logs
              </CardTitle>
            </CardHeader>
          </Card>
          <div className="flex items-center gap-1">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setAutoScroll(!autoScroll)}
              className="text-xs p-1.5"
            >
              <Terminal className="size-3.5" />
              {autoScroll ? "↓" : "↑"}
            </Button>
            <Button
              size="icon"
              variant="ghost"
              onClick={() => setOpen(false)}
              aria-label="Close logs panel"
              className="text-xs p-1.5"
            >
              <X className="size-3.5" />
            </Button>
          </div>
        </div>

        {/* Toolbar */}
        <div className="flex flex-wrap items-center gap-1 px-3 py-1.5 border-b border-border bg-[#0b0f17]/50">
          <div className="flex items-center gap-1">
            <span className="text-[10px] text-slate-500">Level</span>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setLevelFilter("all")}
              className={cn(
                "text-[10px] px-2",
                levelFilter === "all" && "bg-sky-400/10 text-sky-300 border-sky-400/30"
              )}
            >
              All
            </Button>
            {["info", "warn", "error", "debug", "system"].map((lv) => (
              <Button
                key={lv}
                size="sm"
                variant="outline"
                onClick={() => setLevelFilter(lv)}
                className={cn(
                  "text-[10px] px-2",
                  levelFilter === lv && "bg-sky-400/10 text-sky-300 border-sky-400/30"
                )}
              >
                {lv}
              </Button>
            ))}
          </div>

          <div className="flex items-center gap-1">
            <span className="text-[10px] text-slate-500">Source</span>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setSourceFilter("all")}
              className={cn(
                "text-[10px] px-2",
                sourceFilter === "all" && "bg-sky-400/10 text-sky-300 border-sky-400/30"
              )}
            >
              All
            </Button>
            {["hermes", "voice", "antigravity", "opencode", "terminal", "system"].map(
              (src) => (
                <Button
                  key={src}
                  size="sm"
                  variant="outline"
                  onClick={() => setSourceFilter(src)}
                  className={cn(
                    "text-[10px] px-2",
                    sourceFilter === src && "bg-sky-400/10 text-sky-300 border-sky-400/30"
                  )}
                >
                  {SOURCE_LABELS[src] || src}
                </Button>
              )
            )}
          </div>

          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter logs…"
            className="w-36 text-xs border-0 bg-transparent px-1 placeholder:text-slate-500 focus-visible:ring-0"
          />

          <Button
            size="sm"
            variant="ghost"
            onClick={() => setLogs([])}
            className="text-xs text-slate-500 hover:text-red-400"
          >
            Clear
          </Button>

          <Button
            size="sm"
            variant={autoScroll ? "default" : "outline"}
            onClick={() => setAutoScroll(!autoScroll)}
            className={cn(
              "text-xs px-2",
              autoScroll ? "bg-sky-400 text-[#07131f]" : ""
            )}
          >
            {autoScroll ? "Auto-scroll on" : "Auto-scroll off"}
          </Button>
        </div>

        {/* Log list */}
        <ScrollArea className="flex-1 min-h-0 p-1">
          <div className="space-y-0.5">
            {filtered.map((entry, i) => (
              <div
                key={i}
                className={cn(
                  "flex items-start gap-1.5 rounded px-1.5 py-0.5 border border-transparent hover:bg-[#121826]/40",
                  entry.level === "error"
                    ? "border-red-500/20 bg-red-500/5"
                    : entry.level === "warn"
                      ? "border-amber-500/20 bg-amber-500/5"
                      : ""
                )}
              >
                <span
                  className="text-[9px] font-mono text-slate-500 shrink-0 select-none"
                  title={entry.ts}
                >
                  {entry.ts.slice(11, 19)}
                </span>
                <Badge
                  variant="outline"
                  className={cn(
                    "text-[9px] shrink-0 border border-transparent",
                    entry.level === "error"
                      ? "border-red-500/40 bg-red-500/10 text-red-300"
                      : entry.level === "warn"
                        ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
                        : entry.level === "system"
                          ? "border-sky-500/40 bg-sky-500/10 text-sky-300"
                          : "border-slate-600/40 bg-slate-700/40 text-slate-300"
                  )}
                >
                  {SOURCE_LABELS[entry.source] || entry.source}
                </Badge>
                <span
                  className={cn(
                    "text-[10px] font-mono leading-none text-slate-300",
                    LEVEL_COLORS[entry.level] || "text-slate-300"
                  )}
                  title={entry.msg}
                >
                  {entry.msg}
                </span>
              </div>
            ))}
            <div ref={scrollRef} className="h-4" />
          </div>
        </ScrollArea>

        {/* Footer */}
        <div className="px-2 py-1 border-t border-border bg-[#0b0f17]/50 flex items-center justify-between">
          <span className="text-[10px] text-slate-500">
            {filtered.length} of {logs.length} entries
          </span>
          <span className="text-[10px] font-mono text-slate-500">
            {new Date().toISOString().slice(11, 19)}
          </span>
        </div>
      </div>
    </div>
  );
}
