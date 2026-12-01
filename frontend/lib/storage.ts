import { ChatMessage, DEFAULT_SETTINGS, VoiceSettings } from "./types";

const SETTINGS_DB = "voice-pwa-settings";
const SETTINGS_STORE = "settings";
const MESSAGES_DB = "voice-pwa-messages";
const MESSAGES_STORE = "messages";
const OUTBOX_KEY = "voice-pwa-offline-outbox";

interface StoredMessageRow {
  id?: number;
  role: ChatMessage["role"];
  text: string;
  ts: string;
  toolName?: string;
  toolCallId?: string;
  toolStatus?: ChatMessage["toolStatus"];
  toolError?: boolean;
  preview?: string;
  runId?: string;
  requestId?: string;
  command?: string;
  description?: string;
  choices?: string[];
  decision?: string;
}

function openDb(
  name: string,
  version: number,
  onUpgrade: (db: IDBDatabase) => void
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const req = indexedDB.open(name, version);
    req.onupgradeneeded = () => onUpgrade(req.result);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function openSettingsDb(): Promise<IDBDatabase> {
  return openDb(SETTINGS_DB, 1, (db) => {
    if (!db.objectStoreNames.contains(SETTINGS_STORE)) {
      db.createObjectStore(SETTINGS_STORE, { keyPath: "id" });
    }
  });
}

function openMessagesDb(): Promise<IDBDatabase> {
  return openDb(MESSAGES_DB, 1, (db) => {
    if (!db.objectStoreNames.contains(MESSAGES_STORE)) {
      const store = db.createObjectStore(MESSAGES_STORE, {
        keyPath: "id",
        autoIncrement: true,
      });
      store.createIndex("role", "role", { unique: false });
      store.createIndex("ts", "ts", { unique: false });
    }
  });
}

export async function loadSettings(): Promise<VoiceSettings> {
  try {
    const db = await openSettingsDb();
    return await new Promise<VoiceSettings>((resolve) => {
      const tx = db.transaction(SETTINGS_STORE, "readonly");
      const req = tx.objectStore(SETTINGS_STORE).get("default");
      req.onsuccess = () => {
        if (req.result) {
          resolve({
            vadThreshold:
              typeof req.result.vadThreshold === "number"
                ? req.result.vadThreshold
                : DEFAULT_SETTINGS.vadThreshold,
            vadSilenceMs:
              typeof req.result.vadSilenceMs === "number"
                ? req.result.vadSilenceMs
                : DEFAULT_SETTINGS.vadSilenceMs,
            ttsVoice:
              req.result.ttsVoice === "sarah" ||
              req.result.ttsVoice === "echo" ||
              req.result.ttsVoice === "troy"
                ? req.result.ttsVoice
                : DEFAULT_SETTINGS.ttsVoice,
            speakTextReplies: Boolean(req.result.speakTextReplies),
          });
        } else {
          resolve(DEFAULT_SETTINGS);
        }
      };
      req.onerror = () => resolve(DEFAULT_SETTINGS);
    });
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export async function saveSettings(settings: VoiceSettings): Promise<void> {
  try {
    const db = await openSettingsDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(SETTINGS_STORE, "readwrite");
      tx.objectStore(SETTINGS_STORE).put({ id: "default", ...settings });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore storage quota or SSR errors
  }
}

export async function loadMessages(): Promise<ChatMessage[]> {
  try {
    const db = await openMessagesDb();
    const rows = await new Promise<StoredMessageRow[]>((resolve, reject) => {
      const tx = db.transaction(MESSAGES_STORE, "readonly");
      const req = tx.objectStore(MESSAGES_STORE).getAll();
      req.onsuccess = () =>
        resolve(
          (req.result as StoredMessageRow[]).sort(
            (a, b) => (a.id ?? 0) - (b.id ?? 0)
          )
        );
      req.onerror = () => reject(req.error);
    });
    return rows.map((row, idx) => ({
      id: `db-${row.id ?? idx}`,
      dbId: row.id,
      role: row.role,
      text: row.text,
      ts: row.ts,
      toolName: row.toolName,
      toolCallId: row.toolCallId,
      toolStatus: row.toolStatus,
      toolError: row.toolError,
      preview: row.preview,
      runId: row.runId,
      requestId: row.requestId,
      command: row.command,
      description: row.description,
      choices: row.choices,
      decision: row.decision,
    }));
  } catch {
    return [];
  }
}

export async function saveMessage(msg: ChatMessage): Promise<number | undefined> {
  try {
    const db = await openMessagesDb();
    return await new Promise<number>((resolve, reject) => {
      const tx = db.transaction(MESSAGES_STORE, "readwrite");
      const row: StoredMessageRow = {
        role: msg.role,
        text: msg.text,
        ts: msg.ts,
        toolName: msg.toolName,
        toolCallId: msg.toolCallId,
        toolStatus: msg.toolStatus,
        toolError: msg.toolError,
        preview: msg.preview,
        runId: msg.runId,
        requestId: msg.requestId,
        command: msg.command,
        description: msg.description,
        choices: msg.choices,
        decision: msg.decision,
      };
      const req = tx.objectStore(MESSAGES_STORE).add(row);
      req.onsuccess = () => resolve(req.result as number);
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    return undefined;
  }
}

export async function clearMessages(): Promise<void> {
  try {
    const db = await openMessagesDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(MESSAGES_STORE, "readwrite");
      tx.objectStore(MESSAGES_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore errors
  }
}

export interface QueuedOutboxItem {
  text: string;
  speak: boolean;
  queuedAt: string;
}

export function enqueueOfflineMessage(item: QueuedOutboxItem): void {
  if (typeof localStorage === "undefined") return;
  try {
    const existing = readOfflineOutbox();
    existing.push(item);
    localStorage.setItem(OUTBOX_KEY, JSON.stringify(existing));
  } catch {
    // Ignore storage errors
  }
}

export function readOfflineOutbox(): QueuedOutboxItem[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(OUTBOX_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function clearOfflineOutbox(): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.removeItem(OUTBOX_KEY);
  } catch {
    // Ignore
  }
}

export async function registerBackgroundSync(tag = "voice-pwa-sync"): Promise<void> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.ready;
    const syncMgr = (reg as ServiceWorkerRegistration & {
      sync?: { register: (tag: string) => Promise<void> };
    }).sync;
    if (syncMgr) {
      await syncMgr.register(tag);
    }
  } catch {
    // Background Sync API not supported in this browser
  }
}
