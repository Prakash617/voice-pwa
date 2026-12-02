export type VoiceState =
  | "idle"
  | "listening"
  | "transcribing"
  | "thinking"
  | "speaking";

export type ConnectionState = "connecting" | "online" | "offline";

export type MessageRole =
  | "user"
  | "assistant"
  | "system"
  | "error"
  | "tool"
  | "approval";

export interface ChatMessage {
  id: string;
  dbId?: number;
  role: MessageRole;
  text: string;
  ts: string;
  streaming?: boolean;
  toolName?: string;
  toolCallId?: string;
  toolStatus?: "started" | "completed";
  toolError?: boolean;
  preview?: string;
  runId?: string;
  requestId?: string;
  command?: string;
  description?: string;
  choices?: string[];
  decision?: string;
}

export interface Project {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  lastMessagePreview?: string;
  lastMessageAt?: string;
}

export type TtsVoice = "troy" | "sarah" | "echo";

export interface VoiceSettings {
  vadThreshold: number;
  vadSilenceMs: number;
  ttsVoice: TtsVoice;
  speakTextReplies: boolean;
}

export const DEFAULT_SETTINGS: VoiceSettings = {
  vadThreshold: 0.018,
  vadSilenceMs: 800,
  ttsVoice: "troy",
  speakTextReplies: false,
};

export type ServerMessage =
  | { type: "state"; state: VoiceState }
  | { type: "pong" }
  | { type: "transcript"; role: "user" | "assistant"; text: string }
  | { type: "assistant_delta"; text: string }
  | { type: "audio_start"; format?: string }
  | { type: "audio_end" }
  | { type: "tts_fallback"; text: string }
  | { type: "system"; text?: string }
  | {
      type: "tool";
      status: "started" | "completed";
      tool: string;
      preview?: string;
      tool_call_id?: string;
      error?: boolean;
    }
  | {
      type: "approval_request";
      run_id: string;
      request_id?: string;
      command?: string;
      description?: string;
      choices?: string[];
    }
  | {
      type: "approval_resolved";
      run_id: string;
      request_id?: string;
      choice: string;
    }
  | { type: "error"; message?: string };

export interface LogEntry {
  ts: string;
  level: string;
  source: string;
  msg: string;
}
