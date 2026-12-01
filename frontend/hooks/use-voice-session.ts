"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { VoiceAudioEngine } from "@/lib/audio-engine";
import {
  clearMessages,
  clearOfflineOutbox,
  enqueueOfflineMessage,
  loadMessages,
  loadSettings,
  readOfflineOutbox,
  registerBackgroundSync,
  saveMessage,
  saveSettings,
} from "@/lib/storage";
import {
  ChatMessage,
  ConnectionState,
  DEFAULT_SETTINGS,
  ServerMessage,
  VoiceSettings,
  VoiceState,
} from "@/lib/types";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

function makeId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

export function useVoiceSession() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [settings, setSettings] = useState<VoiceSettings>(DEFAULT_SETTINGS);
  const [settingsLoaded, setSettingsLoaded] = useState(false);

  const [connState, setConnState] = useState<ConnectionState>("connecting");
  const [connLabel, setConnLabel] = useState("Connecting");
  const [serverState, setServerState] = useState<VoiceState>("idle");
  const [uiState, setUiState] = useState<VoiceState>("idle");
  const [handsFree, setHandsFree] = useState(false);
  const [manualCapturing, setManualCapturing] = useState(false);
  const [vadSpeaking, setVadSpeaking] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBackground, setIsBackground] = useState(false);
  const [isOnline, setIsOnline] = useState(true);
  const [audioLevel, setAudioLevel] = useState(0);

  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [canInstall, setCanInstall] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const backoffRef = useRef(1000);
  const serverStateRef = useRef<VoiceState>("idle");
  const settingsRef = useRef<VoiceSettings>(DEFAULT_SETTINGS);
  const activeAssistantIdRef = useRef<string | null>(null);
  const vizLevelRef = useRef(0);
  const deferredPromptRef = useRef<BeforeInstallPromptEvent | null>(null);
  const pointerDownAtRef = useRef(0);
  const wasCapturingOnDownRef = useRef(false);
  const handsFreeRef = useRef(false);
  const manualCapturingRef = useRef(false);
  const vadSpeakingRef = useRef(false);
  const isPlayingRef = useRef(false);

  const engineRef = useRef<VoiceAudioEngine | null>(null);
  const connectWsRef = useRef<(() => void) | null>(null);

  const sendJson = useCallback((payload: Record<string, unknown>): boolean => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
      return true;
    }
    return false;
  }, []);

  const sendPcm = useCallback((buf: ArrayBuffer): void => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN && ws.bufferedAmount < 512000) {
      ws.send(buf);
    }
  }, []);

  const appendAndPersist = useCallback((msg: ChatMessage) => {
    setMessages((prev) => [...prev, msg]);
    void saveMessage(msg);
  }, []);

  const updateLevel = useCallback((raw: number) => {
    vizLevelRef.current =
      vizLevelRef.current * 0.65 + Math.min(1, raw * 6) * 0.35;
    setAudioLevel(vizLevelRef.current);
  }, []);

  const setSafeUiState = useCallback(
    (next: VoiceState) => {
      setUiState(next);
      if (next === "idle") {
        vizLevelRef.current = 0;
        setAudioLevel(0);
      }
    },
    []
  );

  const flushOfflineOutbox = useCallback(() => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const queued = readOfflineOutbox();
    if (queued.length === 0) return;
    clearOfflineOutbox();
    for (const item of queued) {
      sendJson({ type: "text", text: item.text, speak: item.speak });
    }
  }, [sendJson]);

  const handleServerMessage = useCallback(
    (msg: ServerMessage) => {
      switch (msg.type) {
        case "state": {
          serverStateRef.current = msg.state;
          setServerState(msg.state);
          if (msg.state === "idle" && isPlayingRef.current) return;
          if (!manualCapturingRef.current && !vadSpeakingRef.current) {
            setSafeUiState(msg.state);
          }
          break;
        }
        case "transcript": {
          const ts = new Date().toISOString();
          if (msg.role === "user") {
            activeAssistantIdRef.current = null;
            appendAndPersist({
              id: makeId(),
              role: "user",
              text: msg.text,
              ts,
            });
          } else if (msg.role === "assistant") {
            const activeId = activeAssistantIdRef.current;
            if (activeId) {
              activeAssistantIdRef.current = null;
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === activeId
                    ? { ...m, text: msg.text, streaming: false, ts }
                    : m
                )
              );
              void saveMessage({
                id: activeId,
                role: "assistant",
                text: msg.text,
                ts,
              });
            } else {
              appendAndPersist({
                id: makeId(),
                role: "assistant",
                text: msg.text,
                ts,
              });
            }
          }
          break;
        }
        case "assistant_delta": {
          const ts = new Date().toISOString();
          if (!activeAssistantIdRef.current) {
            const newId = makeId();
            activeAssistantIdRef.current = newId;
            setMessages((prev) => [
              ...prev,
              {
                id: newId,
                role: "assistant",
                text: msg.text,
                ts,
                streaming: true,
              },
            ]);
          } else {
            const activeId = activeAssistantIdRef.current;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === activeId ? { ...m, text: m.text + msg.text } : m
              )
            );
          }
          break;
        }
        case "audio_start": {
          if (engineRef.current) {
            engineRef.current.audioStreamDone = false;
          }
          break;
        }
        case "audio_end": {
          engineRef.current?.markAudioStreamEnd();
          break;
        }
        case "tts_fallback": {
          engineRef.current?.speakFallback(
            msg.text,
            settingsRef.current.ttsVoice
          );
          break;
        }
        case "system": {
          appendAndPersist({
            id: makeId(),
            role: "system",
            text: msg.text || "",
            ts: new Date().toISOString(),
          });
          break;
        }
        case "tool": {
          const callId = msg.tool_call_id || `${msg.tool}-${Date.now()}`;
          if (msg.status === "started") {
            const label = msg.preview
              ? `${msg.tool}: ${msg.preview}`
              : `${msg.tool}…`;
            setMessages((prev) => [
              ...prev,
              {
                id: makeId(),
                role: "tool",
                text: label,
                ts: new Date().toISOString(),
                toolName: msg.tool,
                toolCallId: callId,
                toolStatus: "started",
                preview: msg.preview,
              },
            ]);
          } else {
            setMessages((prev) =>
              prev.map((m) =>
                m.role === "tool" && m.toolCallId === callId
                  ? {
                      ...m,
                      toolStatus: "completed",
                      toolError: Boolean(msg.error),
                    }
                  : m
              )
            );
          }
          break;
        }
        case "approval_request": {
          const choices =
            Array.isArray(msg.choices) && msg.choices.length > 0
              ? msg.choices
              : ["once", "session", "deny"];
          setMessages((prev) => [
            ...prev,
            {
              id: makeId(),
              role: "approval",
              text:
                msg.description ||
                "Hermes requests approval to run a command:",
              ts: new Date().toISOString(),
              runId: msg.run_id,
              requestId: msg.request_id || "",
              command: msg.command,
              description: msg.description,
              choices,
            },
          ]);
          break;
        }
        case "approval_resolved": {
          if (msg.request_id) {
            setMessages((prev) =>
              prev.map((m) =>
                m.role === "approval" && m.requestId === msg.request_id
                  ? { ...m, decision: msg.choice }
                  : m
              )
            );
          }
          break;
        }
        case "error": {
          if (activeAssistantIdRef.current) {
            const activeId = activeAssistantIdRef.current;
            activeAssistantIdRef.current = null;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === activeId ? { ...m, streaming: false } : m
              )
            );
          }
          appendAndPersist({
            id: makeId(),
            role: "error",
            text: msg.message || "Server error",
            ts: new Date().toISOString(),
          });
          break;
        }
        default:
          break;
      }
    },
    [appendAndPersist, setSafeUiState]
  );

  const connectWs = useCallback(() => {
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (pingTimerRef.current) {
      clearInterval(pingTimerRef.current);
      pingTimerRef.current = null;
    }

    if (typeof navigator !== "undefined" && !navigator.onLine) {
      setConnState("offline");
      setConnLabel("Offline");
      setSafeUiState("idle");
      return;
    }

    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(`${proto}//${window.location.host}/ws/voice`);
    socket.binaryType = "arraybuffer";
    wsRef.current = socket;
    setConnState("connecting");
    setConnLabel("Connecting");

    socket.onopen = () => {
      backoffRef.current = 1000;
      setConnState("online");
      setConnLabel("Connected");
      pingTimerRef.current = setInterval(() => {
        sendJson({ type: "ping" });
      }, 25000);
      flushOfflineOutbox();
    };

    socket.onmessage = (ev: MessageEvent) => {
      if (ev.data instanceof ArrayBuffer) {
        engineRef.current?.enqueueAudio(ev.data);
        return;
      }
      try {
        const parsed = JSON.parse(ev.data as string) as ServerMessage;
        handleServerMessage(parsed);
      } catch {
        // Ignore malformed server payload
      }
    };

    socket.onclose = () => {
      if (pingTimerRef.current) {
        clearInterval(pingTimerRef.current);
        pingTimerRef.current = null;
      }
      engineRef.current?.clearTimers();
      engineRef.current?.resetCaptureFlags();
      if (wsRef.current === socket) wsRef.current = null;
      const online = typeof navigator === "undefined" || navigator.onLine;
      setConnState("offline");
      setConnLabel(online ? "Reconnecting" : "Offline");
      if (online) {
        reconnectTimerRef.current = setTimeout(() => {
          connectWsRef.current?.();
        }, backoffRef.current);
        backoffRef.current = Math.min(10000, backoffRef.current * 2);
      }
    };

    socket.onerror = () => {
      socket.close();
    };
  }, [flushOfflineOutbox, handleServerMessage, sendJson, setSafeUiState]);

  const interruptAll = useCallback(() => {
    engineRef.current?.stopPlayback();
    if (manualCapturingRef.current) {
      engineRef.current?.stopManualCapture(false);
    } else {
      if (engineRef.current) {
        engineRef.current.vadSpeaking = false;
      }
      vadSpeakingRef.current = false;
      setVadSpeaking(false);
      sendJson({ type: "interrupt" });
      setSafeUiState("idle");
    }
  }, [sendJson, setSafeUiState]);

  const startManualCapture = useCallback(async () => {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
      appendAndPersist({
        id: makeId(),
        role: "error",
        text: "Not connected to voice server.",
        ts: new Date().toISOString(),
      });
      return;
    }
    try {
      activeAssistantIdRef.current = null;
      await engineRef.current?.startManualCapture();
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Microphone permission denied.";
      appendAndPersist({
        id: makeId(),
        role: "error",
        text: msg,
        ts: new Date().toISOString(),
      });
    }
  }, [appendAndPersist]);

  const stopManualCapture = useCallback((commit = true) => {
    engineRef.current?.stopManualCapture(commit);
  }, []);

  const toggleHandsFree = useCallback(async () => {
    const engine = engineRef.current;
    if (!engine) return;
    if (!handsFreeRef.current) {
      try {
        await engine.ensureMic();
        engine.handsFree = true;
        handsFreeRef.current = true;
        setHandsFree(true);
        setSafeUiState("idle");
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : "Microphone permission denied.";
        appendAndPersist({
          id: makeId(),
          role: "error",
          text: msg,
          ts: new Date().toISOString(),
        });
      }
    } else {
      engine.handsFree = false;
      handsFreeRef.current = false;
      setHandsFree(false);
      if (vadSpeakingRef.current) interruptAll();
      engine.releaseMic();
      setSafeUiState("idle");
    }
  }, [appendAndPersist, interruptAll, setSafeUiState]);

  const sendTextMessage = useCallback(
    async (rawText: string) => {
      const text = rawText.trim();
      if (!text) return;

      if (typeof navigator !== "undefined" && !navigator.onLine) {
        enqueueOfflineMessage({
          text,
          speak: settingsRef.current.speakTextReplies,
          queuedAt: new Date().toISOString(),
        });
        await registerBackgroundSync("voice-pwa-sync");
        appendAndPersist({
          id: makeId(),
          role: "system",
          text: `Offline — queued "${text}" for background sync.`,
          ts: new Date().toISOString(),
        });
        return;
      }

      if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) {
        appendAndPersist({
          id: makeId(),
          role: "error",
          text: "Not connected to voice server.",
          ts: new Date().toISOString(),
        });
        return;
      }

      if (settingsRef.current.speakTextReplies) {
        try {
          await engineRef.current?.ensureAudio();
        } catch {}
      }
      engineRef.current?.stopPlayback();
      if (manualCapturingRef.current) {
        engineRef.current?.stopManualCapture(false);
      }
      if (engineRef.current) {
        engineRef.current.vadSpeaking = false;
      }
      vadSpeakingRef.current = false;
      setVadSpeaking(false);
      activeAssistantIdRef.current = null;
      sendJson({
        type: "text",
        text,
        speak: settingsRef.current.speakTextReplies,
      });
    },
    [appendAndPersist, sendJson]
  );

  const approveCommand = useCallback(
    (msgId: string, runId: string, requestId: string, choice: string) => {
      sendJson({
        type: "approval",
        run_id: runId,
        request_id: requestId,
        choice,
      });
      setMessages((prev) =>
        prev.map((m) => (m.id === msgId ? { ...m, decision: choice } : m))
      );
    },
    [sendJson]
  );

  const resetSession = useCallback(() => {
    engineRef.current?.stopPlayback();
    activeAssistantIdRef.current = null;
    setMessages([]);
    void clearMessages();
    sendJson({ type: "reset" });
    setSafeUiState("idle");
  }, [sendJson, setSafeUiState]);

  const updateSettings = useCallback((patch: Partial<VoiceSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      settingsRef.current = next;
      if (engineRef.current) {
        engineRef.current.vadThreshold = next.vadThreshold;
        engineRef.current.vadSilenceMsLimit = next.vadSilenceMs;
      }
      void saveSettings(next);
      return next;
    });
  }, []);

  const handlePttPointerDown = useCallback(
    async (e: React.PointerEvent<HTMLButtonElement>) => {
      e.preventDefault();
      e.currentTarget.setPointerCapture?.(e.pointerId);
      if (handsFreeRef.current) {
        if (
          isPlayingRef.current ||
          serverStateRef.current !== "idle" ||
          vadSpeakingRef.current
        ) {
          interruptAll();
        }
        return;
      }
      pointerDownAtRef.current = performance.now();
      wasCapturingOnDownRef.current = manualCapturingRef.current;
      if (!manualCapturingRef.current) {
        await startManualCapture();
      }
    },
    [interruptAll, startManualCapture]
  );

  const handlePttPointerUp = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      e.preventDefault();
      if (handsFreeRef.current) return;
      const heldMs = performance.now() - pointerDownAtRef.current;
      if (wasCapturingOnDownRef.current || heldMs >= 250) {
        stopManualCapture(true);
      }
    },
    [stopManualCapture]
  );

  const handlePttPointerCancel = useCallback(() => {
    if (!handsFreeRef.current && manualCapturingRef.current) {
      stopManualCapture(true);
    }
  }, [stopManualCapture]);

  const installPwa = useCallback(async () => {
    const prompt = deferredPromptRef.current;
    if (!prompt) return;
    await prompt.prompt();
    await prompt.userChoice;
    deferredPromptRef.current = null;
    setCanInstall(false);
  }, []);

  const applySwUpdate = useCallback(async () => {
    if (!("serviceWorker" in navigator)) return;
    const reg = await navigator.serviceWorker.getRegistration("/");
    if (reg?.waiting) {
      reg.waiting.postMessage({ type: "SKIP_WAITING" });
    }
    setUpdateAvailable(false);
    window.location.reload();
  }, []);

  const dismissUpdate = useCallback(() => {
    setUpdateAvailable(false);
  }, []);

  // Initialize Audio Engine, load IndexedDB settings & history, then connect WS
  useEffect(() => {
    connectWsRef.current = connectWs;
  }, [connectWs]);

  useEffect(() => {
    let active = true;

    if (!engineRef.current) {
      engineRef.current = new VoiceAudioEngine({
        onSendJson: sendJson,
        onSendPcm: sendPcm,
        onUiState: setSafeUiState,
        onLevel: updateLevel,
        onPlayingChange: (playing) => {
          isPlayingRef.current = playing;
          setIsPlaying(playing);
        },
        onManualCapturingChange: (capturing) => {
          manualCapturingRef.current = capturing;
          setManualCapturing(capturing);
        },
        onVadSpeakingChange: (speaking) => {
          vadSpeakingRef.current = speaking;
          setVadSpeaking(speaking);
        },
        getServerState: () => serverStateRef.current,
        isWsOpen: () => wsRef.current?.readyState === WebSocket.OPEN,
      });
    }

    (async () => {
      const [loadedSettings, loadedMessages] = await Promise.all([
        loadSettings(),
        loadMessages(),
      ]);
      if (!active) return;
      if (typeof navigator !== "undefined") {
        setIsOnline(navigator.onLine);
      }
      settingsRef.current = loadedSettings;
      setSettings(loadedSettings);
      if (engineRef.current) {
        engineRef.current.vadThreshold = loadedSettings.vadThreshold;
        engineRef.current.vadSilenceMsLimit = loadedSettings.vadSilenceMs;
      }
      setSettingsLoaded(true);
      if (loadedMessages.length > 0) {
        setMessages(loadedMessages);
      }
      connectWs();
    })();

    return () => {
      active = false;
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      if (pingTimerRef.current) clearInterval(pingTimerRef.current);
      engineRef.current?.clearTimers();
      engineRef.current?.releaseMic();
      wsRef.current?.close();
    };
  }, [connectWs, sendJson, sendPcm, setSafeUiState, updateLevel]);

  // App badge & background indicator sync
  const showBgIndicator =
    isBackground &&
    connState === "online" &&
    (serverState !== "idle" || isPlaying || manualCapturing || vadSpeaking);

  useEffect(() => {
    const nav = navigator as Navigator & {
      setAppBadge?: (count?: number) => Promise<void>;
      clearAppBadge?: () => Promise<void>;
    };
    if (showBgIndicator) {
      nav.setAppBadge?.(1).catch(() => {});
    } else {
      nav.clearAppBadge?.().catch(() => {});
    }
  }, [showBgIndicator]);

  // Global window events (keyboard shortcuts, online/offline, visibility, PWA)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const isInput =
        tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
      if (
        e.code === "Space" &&
        !e.repeat &&
        !handsFreeRef.current &&
        !isInput
      ) {
        e.preventDefault();
        void startManualCapture();
      } else if (e.code === "Escape") {
        interruptAll();
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (
        e.code === "Space" &&
        !handsFreeRef.current &&
        manualCapturingRef.current
      ) {
        e.preventDefault();
        stopManualCapture(true);
      }
    };

    const onOnline = () => {
      setIsOnline(true);
      backoffRef.current = 1000;
      connectWs();
    };

    const onOffline = () => {
      setIsOnline(false);
      setConnState("offline");
      setConnLabel("Offline");
      setSafeUiState("idle");
    };

    const onVisibilityChange = () => {
      setIsBackground(document.hidden);
      if (
        document.hidden &&
        !handsFreeRef.current &&
        !manualCapturingRef.current
      ) {
        engineRef.current?.releaseMic();
      }
    };

    const onBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      deferredPromptRef.current = e as BeforeInstallPromptEvent;
      setCanInstall(true);
    };

    const onAppInstalled = () => {
      deferredPromptRef.current = null;
      setCanInstall(false);
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("beforeinstallprompt", onBeforeInstallPrompt);
    window.addEventListener("appinstalled", onAppInstalled);

    // Service worker registration & update listener
    const onSwMessage = (event: MessageEvent) => {
      if (event.data?.type === "UPDATE_AVAILABLE") {
        setUpdateAvailable(true);
      } else if (event.data?.type === "BACKGROUND_SYNC_FLUSH") {
        flushOfflineOutbox();
      }
    };

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker
        .register("/sw.js")
        .then((reg) => {
          reg.addEventListener("updatefound", () => {
            const sw = reg.installing;
            if (!sw) return;
            sw.addEventListener("statechange", () => {
              if (
                sw.state === "installed" &&
                navigator.serviceWorker.controller
              ) {
                setUpdateAvailable(true);
              }
            });
          });
        })
        .catch(() => {});

      navigator.serviceWorker.addEventListener("message", onSwMessage);
    }

    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("beforeinstallprompt", onBeforeInstallPrompt);
      window.removeEventListener("appinstalled", onAppInstalled);
      if ("serviceWorker" in navigator) {
        navigator.serviceWorker.removeEventListener("message", onSwMessage);
      }
    };
  }, [
    connectWs,
    flushOfflineOutbox,
    interruptAll,
    setSafeUiState,
    startManualCapture,
    stopManualCapture,
  ]);

  const stateLabels: Record<VoiceState, string> = {
    idle: handsFree ? "Hands-free ready" : "Tap or hold to talk",
    listening: manualCapturing
      ? "Listening… release or tap to send"
      : "Listening…",
    transcribing: "Transcribing…",
    thinking: "Thinking…",
    speaking: "Speaking… tap to interrupt",
  };

  const stateText = isOnline
    ? stateLabels[uiState]
    : "Offline — voice unavailable";

  const canStop =
    uiState !== "idle" || isPlaying || manualCapturing || vadSpeaking;

  return {
    messages,
    settings,
    settingsLoaded,
    connState,
    connLabel,
    uiState,
    stateText,
    handsFree,
    manualCapturing,
    isPlaying,
    audioLevel,
    canStop,
    showBgIndicator,
    updateAvailable,
    canInstall,
    sendTextMessage,
    approveCommand,
    toggleHandsFree,
    interruptAll,
    resetSession,
    updateSettings,
    handlePttPointerDown,
    handlePttPointerUp,
    handlePttPointerCancel,
    installPwa,
    applySwUpdate,
    dismissUpdate,
  };
}
