"use client";

import { useState } from "react";
import { HeaderBar } from "@/components/voice/header-bar";
import { MessageList } from "@/components/voice/message-list";
import { SettingsDialog } from "@/components/voice/settings-dialog";
import { UpdateBanner } from "@/components/voice/update-banner";
import { VoiceDock } from "@/components/voice/voice-dock";
import { useVoiceSession } from "@/hooks/use-voice-session";

export function VoiceApp() {
  const [settingsOpen, setSettingsOpen] = useState(false);

  const {
    messages,
    settings,
    connState,
    connLabel,
    uiState,
    stateText,
    handsFree,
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
  } = useVoiceSession();

  return (
    <div className="safe-area-shell mx-auto flex h-dvh w-full max-w-[720px] flex-col bg-[#0b0f17] text-slate-200">
      <UpdateBanner
        visible={updateAvailable}
        onUpdate={() => void applySwUpdate()}
        onDismiss={dismissUpdate}
      />

      <HeaderBar
        connState={connState}
        connLabel={connLabel}
        showBgIndicator={showBgIndicator}
        speakTextReplies={settings.speakTextReplies}
        canInstall={canInstall}
        onToggleSpeakText={() =>
          updateSettings({ speakTextReplies: !settings.speakTextReplies })
        }
        onOpenSettings={() => setSettingsOpen(true)}
        onInstall={() => void installPwa()}
        onReset={resetSession}
      />

      <MessageList messages={messages} onApprove={approveCommand} />

      <VoiceDock
        uiState={uiState}
        stateText={stateText}
        handsFree={handsFree}
        canStop={canStop}
        audioLevel={audioLevel}
        onSendText={sendTextMessage}
        onToggleHandsFree={toggleHandsFree}
        onStop={interruptAll}
        onPttPointerDown={handlePttPointerDown}
        onPttPointerUp={handlePttPointerUp}
        onPttPointerCancel={handlePttPointerCancel}
      />

      <SettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        settings={settings}
        onUpdateSettings={updateSettings}
        onClearHistory={resetSession}
      />
    </div>
  );
}
