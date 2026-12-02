"use client";

import { useState } from "react";
import { HeaderBar } from "@/components/voice/header-bar";
import { MessageList } from "@/components/voice/message-list";
import { ProjectSidebar } from "@/components/voice/project-sidebar";
import { SettingsDialog } from "@/components/voice/settings-dialog";
import { UpdateBanner } from "@/components/voice/update-banner";
import { VoiceDock } from "@/components/voice/voice-dock";
import { LiveLogsDrawer } from "@/components/voice/live-logs-drawer";
import { useVoiceSession } from "@/hooks/use-voice-session";

export function VoiceApp() {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  const {
    projects,
    activeProjectId,
    activeProject,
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
    createProject,
    selectProject,
    renameProject,
    deleteProject,
    sendTextMessage,
    approveCommand,
    toggleHandsFree,
    interruptAll,
    resetSession,
    updateSettings,
    handlePttPointerDown,
    handlePttPointerUp,
    handlePttPointerCancel,
    pttDraft,
    setPttDraft,
    sendPttDraft,
    installPwa,
    applySwUpdate,
    dismissUpdate,
  } = useVoiceSession();

  return (
    <div className="safe-area-shell flex h-dvh w-full overflow-hidden bg-[#0b0f17] text-slate-200">
      <ProjectSidebar
        projects={projects}
        activeProjectId={activeProjectId}
        mobileOpen={mobileSidebarOpen}
        onCloseMobile={() => setMobileSidebarOpen(false)}
        onSelectProject={(id) => void selectProject(id)}
        onCreateProject={() => void createProject()}
        onRenameProject={(id, name) => void renameProject(id, name)}
        onDeleteProject={(id) => void deleteProject(id)}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <UpdateBanner
          visible={updateAvailable}
          onUpdate={() => void applySwUpdate()}
          onDismiss={dismissUpdate}
        />

        <HeaderBar
          projectName={activeProject?.name || "Hermes Voice"}
          connState={connState}
          connLabel={connLabel}
          showBgIndicator={showBgIndicator}
          speakTextReplies={settings.speakTextReplies}
          canInstall={canInstall}
          onOpenSidebar={() => setMobileSidebarOpen(true)}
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
          pttDraft={pttDraft}
          setPttDraft={setPttDraft}
          sendPttDraft={sendPttDraft}
          onSendText={sendTextMessage}
          onToggleHandsFree={toggleHandsFree}
          onStop={interruptAll}
          onPttPointerDown={handlePttPointerDown}
          onPttPointerUp={handlePttPointerUp}
          onPttPointerCancel={handlePttPointerCancel}
        />

        <LiveLogsDrawer />
      </div>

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
