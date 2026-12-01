"use client";

import { RefreshCw, X } from "lucide-react";
import { Button } from "@/components/ui/button";

interface UpdateBannerProps {
  visible: boolean;
  onUpdate: () => void;
  onDismiss: () => void;
}

export function UpdateBanner({
  visible,
  onUpdate,
  onDismiss,
}: UpdateBannerProps) {
  if (!visible) return null;

  return (
    <div
      role="status"
      aria-label="Update available"
      className="flex items-center justify-between gap-3 border-b border-border border-l-4 border-l-sky-400 bg-[#121826] px-4 py-2 text-xs text-slate-200"
    >
      <div className="flex items-center gap-2">
        <RefreshCw className="size-3.5 text-sky-400" />
        <span>New version available</span>
      </div>
      <div className="flex items-center gap-1.5">
        <Button
          type="button"
          size="xs"
          onClick={onUpdate}
          className="bg-sky-400 text-slate-950 hover:bg-sky-300"
        >
          Update
        </Button>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          onClick={onDismiss}
          aria-label="Dismiss update banner"
        >
          <X className="size-3.5" />
        </Button>
      </div>
    </div>
  );
}
