"use client";

import { LogEntry } from "@/lib/types";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE || "";

// Absolute SSE stream URL.
const getStreamUrl = (): string => {
  if (API_BASE) {
    const p = new URL(API_BASE, window.location.origin);
    const proto = p.protocol === "https:" ? "https:" : "http:";
    return `${proto}//${p.host}/logs/stream`;
  }
  const proto = window.location.protocol === "https:" ? "https:" : "http:";
  return `${proto}//${window.location.host}/logs/stream`;
};

const getRecentUrl = (limit?: number): string => {
  const base = API_BASE || `${window.location.protocol}//${window.location.host}`;
  const url = new URL("/logs/recent", base);
  if (limit) url.searchParams.set("limit", String(limit));
  return url.toString();
};

let es: EventSource | null = null;
let listeners: Array<(entry: LogEntry) => void> = [];
let backlog: LogEntry[] = [];

export function onLog(cb: (entry: LogEntry) => void): () => void {
  listeners.push(cb);
  // Play backlog immediately.
  backlog.forEach((e) => cb(e));
  return () => {
    listeners = listeners.filter((l) => l !== cb);
  };
}

export function connectLogs(): void {
  if (es) return; // already connected
  const url = getStreamUrl();
  es = new EventSource(url, { withCredentials: true });
  es.onmessage = (ev) => {
    try {
      const entry: LogEntry = JSON.parse(ev.data);
      backlog.push(entry);
      if (backlog.length > 500) backlog.shift();
      listeners.forEach((cb) => cb(entry));
    } catch {
      // ignore malformed lines
    }
  };
  es.onerror = () => {
    // SSE may drop; reconnect after a short backoff.
    es?.close();
    es = null;
    setTimeout(connectLogs, 3000);
  };
}

export function disconnectLogs(): void {
  if (es) {
    es.close();
    es = null;
  }
  listeners = [];
}

export async function fetchRecentLogs(limit = 200): Promise<LogEntry[]> {
  try {
    const res = await fetch(getRecentUrl(limit), { credentials: "include" });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}
