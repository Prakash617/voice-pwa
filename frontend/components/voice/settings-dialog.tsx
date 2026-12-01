"use client";

import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { TtsVoice, VoiceSettings } from "@/lib/types";

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  settings: VoiceSettings;
  onUpdateSettings: (patch: Partial<VoiceSettings>) => void;
  onClearHistory: () => void;
}

export function SettingsDialog({
  open,
  onOpenChange,
  settings,
  onUpdateSettings,
  onClearHistory,
}: SettingsDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="border-border bg-[#121826] text-slate-200 sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="text-base font-semibold text-slate-100">
            Settings
          </DialogTitle>
          <DialogDescription className="text-xs text-slate-400">
            Persisted locally in IndexedDB across refreshes.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4 py-1">
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="vad-sensitivity" className="text-slate-300">
                VAD Sensitivity (RMS threshold)
              </label>
              <span className="font-mono text-sky-400">
                {settings.vadThreshold.toFixed(3)}
              </span>
            </div>
            <Slider
              id="vad-sensitivity"
              min={0.005}
              max={0.1}
              step={0.005}
              value={[settings.vadThreshold]}
              onValueChange={([val]) => {
                if (typeof val === "number") {
                  onUpdateSettings({ vadThreshold: val });
                }
              }}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label
              htmlFor="vad-silence"
              className="text-xs font-medium text-slate-300"
            >
              Silence threshold (ms)
            </label>
            <Input
              id="vad-silence"
              type="number"
              min={400}
              max={3000}
              step={100}
              value={settings.vadSilenceMs}
              onChange={(e) => {
                const parsed = parseInt(e.target.value, 10);
                if (!Number.isNaN(parsed)) {
                  const clamped = Math.min(3000, Math.max(400, parsed));
                  onUpdateSettings({ vadSilenceMs: clamped });
                }
              }}
              className="bg-[#0b0f17] text-sm"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-slate-300">
              TTS Voice
            </label>
            <Select
              value={settings.ttsVoice}
              onValueChange={(val) =>
                onUpdateSettings({ ttsVoice: val as TtsVoice })
              }
            >
              <SelectTrigger className="w-full bg-[#0b0f17]">
                <SelectValue placeholder="Select voice" />
              </SelectTrigger>
              <SelectContent className="border-border bg-[#121826] text-slate-200">
                <SelectItem value="troy">Troy</SelectItem>
                <SelectItem value="sarah">Sarah</SelectItem>
                <SelectItem value="echo">Echo</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="flex items-center justify-between rounded-lg border border-border bg-[#0b0f17] px-3 py-2.5">
            <div className="flex flex-col">
              <span className="text-xs font-medium text-slate-200">
                Speak typed replies
              </span>
              <span className="text-[11px] text-slate-400">
                Play TTS audio for messages sent via text input
              </span>
            </div>
            <Switch
              checked={settings.speakTextReplies}
              onCheckedChange={(checked) =>
                onUpdateSettings({ speakTextReplies: checked })
              }
              aria-label="Speak typed replies"
            />
          </div>

          <Separator className="bg-border" />

          <div className="flex items-center justify-between">
            <div className="flex flex-col">
              <span className="text-xs font-medium text-slate-200">
                Chat history
              </span>
              <span className="text-[11px] text-slate-400">
                Remove saved conversation & reset Hermes session
              </span>
            </div>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              onClick={() => {
                onClearHistory();
                onOpenChange(false);
              }}
            >
              <Trash2 className="size-3.5" />
              Clear
            </Button>
          </div>
        </div>

        <DialogFooter className="border-t border-border pt-3 sm:justify-between">
          <span className="text-[11px] text-slate-400">
            Voice PWA — Hermes Agent
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
