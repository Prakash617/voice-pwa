import { ChatMessage, DEFAULT_SETTINGS, Project, VoiceSettings } from "./types";

const SETTINGS_DB = "voice-pwa-settings";
const SETTINGS_STORE = "settings";
const PROJECTS_DB = "voice-pwa-projects";
const PROJECTS_STORE = "projects";
const MESSAGES_DB = "voice-pwa-messages";
const LEGACY_MESSAGES_STORE = "messages";
const ACTIVE_PROJECT_KEY = "voice-pwa-active-project";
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

export function projectStoreName(projectId: string): string {
  return `messages_${projectId}`;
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

function openCurrentDb(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const req = indexedDB.open(name);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

let messagesDbQueue: Promise<unknown> = Promise.resolve();

function enqueueMessagesDbOp<T>(fn: () => Promise<T>): Promise<T> {
  const next = messagesDbQueue.then(fn, fn);
  messagesDbQueue = next.catch(() => {});
  return next;
}

async function ensureProjectMessageStore(projectId: string): Promise<IDBDatabase> {
  const storeName = projectStoreName(projectId);
  const db = await openCurrentDb(MESSAGES_DB);
  if (db.objectStoreNames.contains(storeName)) {
    return db;
  }
  const nextVersion = db.version + 1;
  db.close();
  return openDb(MESSAGES_DB, nextVersion, (upgradeDb) => {
    if (!upgradeDb.objectStoreNames.contains(storeName)) {
      const store = upgradeDb.createObjectStore(storeName, {
        keyPath: "id",
        autoIncrement: true,
      });
      store.createIndex("role", "role", { unique: false });
      store.createIndex("ts", "ts", { unique: false });
    }
  });
}

export async function createProjectStore(projectId: string): Promise<void> {
  try {
    await enqueueMessagesDbOp(async () => {
      const db = await ensureProjectMessageStore(projectId);
      db.close();
    });
  } catch {
    // Ignore storage errors
  }
}

async function deleteProjectMessageStore(projectId: string): Promise<void> {
  const storeName = projectStoreName(projectId);
  await enqueueMessagesDbOp(async () => {
    const db = await openCurrentDb(MESSAGES_DB);
    if (!db.objectStoreNames.contains(storeName)) {
      db.close();
      return;
    }
    const nextVersion = db.version + 1;
    db.close();
    const upgraded = await openDb(MESSAGES_DB, nextVersion, (upgradeDb) => {
      if (upgradeDb.objectStoreNames.contains(storeName)) {
        upgradeDb.deleteObjectStore(storeName);
      }
    });
    upgraded.close();
  });
}

function openSettingsDb(): Promise<IDBDatabase> {
  return openDb(SETTINGS_DB, 1, (db) => {
    if (!db.objectStoreNames.contains(SETTINGS_STORE)) {
      db.createObjectStore(SETTINGS_STORE, { keyPath: "id" });
    }
  });
}

function openProjectsDb(): Promise<IDBDatabase> {
  return openDb(PROJECTS_DB, 1, (db) => {
    if (!db.objectStoreNames.contains(PROJECTS_STORE)) {
      const store = db.createObjectStore(PROJECTS_STORE, { keyPath: "id" });
      store.createIndex("updatedAt", "updatedAt", { unique: false });
    }
  });
}

export function getActiveProjectId(): string | null {
  if (typeof localStorage === "undefined") return null;
  return localStorage.getItem(ACTIVE_PROJECT_KEY);
}

export function setActiveProjectId(projectId: string): void {
  if (typeof localStorage === "undefined") return;
  localStorage.setItem(ACTIVE_PROJECT_KEY, projectId);
}

export async function loadProjects(): Promise<Project[]> {
  try {
    const db = await openProjectsDb();
    try {
      const rows = await new Promise<Project[]>((resolve, reject) => {
        const tx = db.transaction(PROJECTS_STORE, "readonly");
        const req = tx.objectStore(PROJECTS_STORE).getAll();
        req.onsuccess = () => resolve((req.result as Project[]) || []);
        req.onerror = () => reject(req.error);
      });
      return rows.sort((a, b) =>
        (b.updatedAt || b.createdAt).localeCompare(a.updatedAt || a.createdAt)
      );
    } finally {
      db.close();
    }
  } catch {
    return [];
  }
}

export async function saveProject(project: Project): Promise<void> {
  try {
    const db = await openProjectsDb();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(PROJECTS_STORE, "readwrite");
        tx.objectStore(PROJECTS_STORE).put(project);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  } catch {
    // Ignore storage errors
  }
}

export async function deleteProjectFromDb(projectId: string): Promise<void> {
  try {
    const db = await openProjectsDb();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(PROJECTS_STORE, "readwrite");
        tx.objectStore(PROJECTS_STORE).delete(projectId);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
    await deleteProjectMessageStore(projectId);
  } catch {
    // Ignore storage errors
  }
}

export async function migrateLegacyMessagesIfAny(
  targetProjectId: string
): Promise<ChatMessage[]> {
  try {
    return await enqueueMessagesDbOp(async () => {
      const db = await openCurrentDb(MESSAGES_DB);
      if (!db.objectStoreNames.contains(LEGACY_MESSAGES_STORE)) {
        db.close();
        return [];
      }
      const rows = await new Promise<StoredMessageRow[]>((resolve, reject) => {
        const tx = db.transaction(LEGACY_MESSAGES_STORE, "readonly");
        const req = tx.objectStore(LEGACY_MESSAGES_STORE).getAll();
        req.onsuccess = () => resolve((req.result as StoredMessageRow[]) || []);
        req.onerror = () => reject(req.error);
      });
      db.close();
      if (rows.length === 0) return [];

      const storeName = projectStoreName(targetProjectId);
      const targetDb = await ensureProjectMessageStore(targetProjectId);
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = targetDb.transaction(
            [storeName, LEGACY_MESSAGES_STORE],
            "readwrite"
          );
          const targetStore = tx.objectStore(storeName);
          for (const row of rows) {
            const copy = { ...row };
            delete copy.id;
            targetStore.add(copy);
          }
          tx.objectStore(LEGACY_MESSAGES_STORE).clear();
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
      } finally {
        targetDb.close();
      }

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
    });
  } catch {
    return [];
  }
}

export async function loadSettings(): Promise<VoiceSettings> {
  try {
    const db = await openSettingsDb();
    try {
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
    } finally {
      db.close();
    }
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export async function saveSettings(settings: VoiceSettings): Promise<void> {
  try {
    const db = await openSettingsDb();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(SETTINGS_STORE, "readwrite");
        tx.objectStore(SETTINGS_STORE).put({ id: "default", ...settings });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  } catch {
    // Ignore storage quota or SSR errors
  }
}

export async function loadMessages(projectId: string): Promise<ChatMessage[]> {
  if (!projectId) return [];
  const storeName = projectStoreName(projectId);
  try {
    return await enqueueMessagesDbOp(async () => {
      const db = await ensureProjectMessageStore(projectId);
      try {
        const rows = await new Promise<StoredMessageRow[]>((resolve, reject) => {
          const tx = db.transaction(storeName, "readonly");
          const req = tx.objectStore(storeName).getAll();
          req.onsuccess = () =>
            resolve(
              ((req.result as StoredMessageRow[]) || []).sort(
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
      } finally {
        db.close();
      }
    });
  } catch {
    return [];
  }
}

export async function saveMessage(
  projectId: string,
  msg: ChatMessage
): Promise<number | undefined> {
  if (!projectId) return undefined;
  const storeName = projectStoreName(projectId);
  try {
    return await enqueueMessagesDbOp(async () => {
      const db = await ensureProjectMessageStore(projectId);
      try {
        return await new Promise<number>((resolve, reject) => {
          const tx = db.transaction(storeName, "readwrite");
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
          const req = tx.objectStore(storeName).add(row);
          req.onsuccess = () => resolve(req.result as number);
          tx.onerror = () => reject(tx.error);
        });
      } finally {
        db.close();
      }
    });
  } catch {
    return undefined;
  }
}

export async function clearMessages(projectId: string): Promise<void> {
  if (!projectId) return;
  const storeName = projectStoreName(projectId);
  try {
    await enqueueMessagesDbOp(async () => {
      const db = await ensureProjectMessageStore(projectId);
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(storeName, "readwrite");
          tx.objectStore(storeName).clear();
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
      } finally {
        db.close();
      }
    });
  } catch {
    // Ignore errors
  }
}

export interface QueuedOutboxItem {
  text: string;
  speak: boolean;
  queuedAt: string;
  projectId?: string;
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

export async function registerBackgroundSync(
  tag = "voice-pwa-sync"
): Promise<void> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  try {
    const reg = await navigator.serviceWorker.ready;
    const syncMgr = (
      reg as ServiceWorkerRegistration & {
        sync?: { register: (tag: string) => Promise<void> };
      }
    ).sync;
    if (syncMgr) {
      await syncMgr.register(tag);
    }
  } catch {
    // Background Sync API not supported in this browser
  }
}
