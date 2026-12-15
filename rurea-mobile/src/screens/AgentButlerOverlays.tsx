import React, { useCallback, useEffect, useState } from 'react';
import { Keyboard } from 'react-native';

import { AgentAttachmentSheet, type PickedAgentAttachmentItem } from '../components/AgentAttachmentSheet';
import { AgentDeliverablePreview } from '../components/AgentDeliverableCard';
import { AgentFloatingPip } from '../components/AgentFloatingPip';
import { AgentModelEffortSheet } from '../components/AgentModelEffortSheet';
import { AgentSessionInfoSheet } from '../components/AgentSessionInfoSheet';
import { AgentSidebarDrawer, type SidebarGestureController } from '../components/AgentSidebarDrawer';
import { BuddyPanel, type BuddyTab } from '../components/BuddyPanel';
import { ChatDocumentShelf } from '../components/DocumentViewerHost';
import { TeachRureaSheet } from '../components/TeachRureaSheet';
import {
  agentClient,
  type AgentDeliverable,
  type AgentModelProfilesState,
  type AgentSessionsState,
  type AgentSessionSummary,
  type AgentThinkingEffort,
  type AgentWebSearchMode,
} from '../core/agent';
import type { AgentPipSizeMode, AgentPipViewModel, PipCorner, PipRect } from '../core/agentPip';
import { supportsTeachRurea } from '../core/rureaR21';

export interface AgentButlerOverlaysProps {
  visible: boolean;
  running: boolean;
  configured: boolean;
  sessionBusy: boolean;
  downgradeBlocked: boolean;
  sessionControlsLocked: boolean;
  backgroundBusy: boolean;
  backgroundConnected: boolean;
  backgroundFrame: string | null;
  activeSession: AgentSessionSummary | null;
  activeBuddySession: AgentSessionSummary | null;
  sessions: AgentSessionSummary[];
  activeSessionId: string;
  modelLabel: string;
  threadLength: number;
  estimatedTokens: number | null;
  teachOpen: boolean;
  sessionInfoOpen: boolean;
  sidebarOpen: boolean;
  sidebarGesture: SidebarGestureController;
  buddyPanel: { session: AgentSessionSummary | null; creating?: boolean; tab: BuddyTab } | null;
  modelSheetOpen: boolean;
  modelSheetBusy: boolean;
  modelSheetError: string | null;
  failoverRunId: string | null;
  compacting: boolean;
  profilesState: AgentModelProfilesState | null;
  attachSheetOpen: boolean;
  previewDeliverable: AgentDeliverable | null;
  pipModel: AgentPipViewModel;
  pipAttention: 'approval' | 'handoff' | null;
  pipCorner: PipCorner;
  pipRect: PipRect | null;
  insetsTop: number;
  insetsBottom: number;
  viewportWidth: number;
  viewportHeight: number;
  pipViewportTop: number;
  docShelfTop: number;
  composerHeight: number;
  onCloseTeach: () => void;
  onSavedTeach: () => void;
  onCloseSessionInfo: () => void;
  onRenameSession: (sessionId: string, nextTitle: string) => Promise<void>;
  onOpenModelSheet: () => void;
  onOpenSidebar: () => void;
  onClearThread: () => void;
  onOpenBuddyPanel: (panel: { session: AgentSessionSummary | null; creating?: boolean; tab: BuddyTab }) => void;
  onCloseBuddyPanel: () => void;
  onBuddyDispatch: () => void;
  onBuddySessions: (state: AgentSessionsState) => void;
  onOpenPipAttention: () => void;
  onOpenBackgroundSettings: () => void;
  onOpenBackgroundFullscreen: () => void;
  onStopBackground: () => Promise<void>;
  onChangePipCorner: (next: PipCorner) => void;
  onChangePipRect: (next: PipRect) => void;
  onChangePipMode: (next: AgentPipSizeMode) => void;
  onCloseSidebar: () => void;
  onCreateSession: () => Promise<void>;
  onSelectSession: (sessionId: string, anchor?: string) => Promise<void>;
  onDeleteSession: (session: AgentSessionSummary) => void;
  onOpenMiniApps: () => void;
  onOpenBrowser: () => void;
  onOpenFiles: () => void;
  onOpenReminders: () => void;
  onOpenSettings: () => void;
  onSelectProfile: (profileId: string) => Promise<void>;
  onSelectProfileModel: (profileId: string, modelId: string) => Promise<void>;
  onSelectEffort: (effort: AgentThinkingEffort) => Promise<void>;
  onSelectWebSearchMode: (mode: AgentWebSearchMode) => Promise<void>;
  onCompactSession: () => Promise<void>;
  onOpenModelSettingsFromSheet: () => void;
  onCloseModelSheet: () => void;
  onCloseAttachSheet: () => void;
  onPickedAttachments: (items: PickedAgentAttachmentItem[]) => Promise<void>;
  onAttachError: (message: string) => void;
  onClosePreviewDeliverable: () => void;
  onReportRenameError: (message: string) => void;
}

export function AgentButlerOverlays({
  visible,
  running,
  configured,
  sessionBusy,
  downgradeBlocked,
  sessionControlsLocked,
  backgroundBusy,
  backgroundConnected,
  backgroundFrame,
  activeSession,
  activeBuddySession,
  sessions,
  activeSessionId,
  modelLabel,
  threadLength,
  estimatedTokens,
  teachOpen,
  sessionInfoOpen,
  sidebarOpen,
  sidebarGesture,
  buddyPanel,
  modelSheetOpen,
  modelSheetBusy,
  modelSheetError,
  failoverRunId,
  compacting,
  profilesState,
  attachSheetOpen,
  previewDeliverable,
  pipModel,
  pipAttention,
  pipCorner,
  pipRect,
  insetsTop,
  insetsBottom,
  viewportWidth,
  viewportHeight,
  pipViewportTop,
  docShelfTop,
  composerHeight,
  onCloseTeach,
  onSavedTeach,
  onCloseSessionInfo,
  onRenameSession,
  onOpenModelSheet,
  onOpenSidebar,
  onClearThread,
  onOpenBuddyPanel,
  onCloseBuddyPanel,
  onBuddyDispatch,
  onBuddySessions,
  onOpenPipAttention,
  onOpenBackgroundSettings,
  onOpenBackgroundFullscreen,
  onStopBackground,
  onChangePipCorner,
  onChangePipRect,
  onChangePipMode,
  onCloseSidebar,
  onCreateSession,
  onSelectSession,
  onDeleteSession,
  onOpenMiniApps,
  onOpenBrowser,
  onOpenFiles,
  onOpenReminders,
  onOpenSettings,
  onSelectProfile,
  onSelectProfileModel,
  onSelectEffort,
  onSelectWebSearchMode,
  onCompactSession,
  onOpenModelSettingsFromSheet,
  onCloseModelSheet,
  onCloseAttachSheet,
  onPickedAttachments,
  onAttachError,
  onClosePreviewDeliverable,
  onReportRenameError,
}: AgentButlerOverlaysProps) {
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null);
  const [renameTitle, setRenameTitle] = useState('');
  const [pipAudio, setPipAudio] = useState<{ supported: boolean; muted: boolean }>({
    supported: false,
    muted: false,
  });

  useEffect(() => {
    if (!sidebarOpen) setRenamingSessionId(null);
  }, [sidebarOpen]);

  useEffect(() => {
    if (!visible || !pipModel.connected || pipModel.mode !== 'expanded') {
      return;
    }
    let live = true;
    void agentClient
      .backgroundAudioState()
      .then((next) => {
        if (live) setPipAudio({ supported: Boolean(next.supported), muted: Boolean(next.muted) });
      })
      .catch(() => {
        if (live) setPipAudio({ supported: false, muted: false });
      });
    return () => {
      live = false;
    };
  }, [visible, pipModel.connected, pipModel.mode]);

  const togglePipAudio = useCallback(() => {
    const targetMuted = !pipAudio.muted;
    void agentClient
      .backgroundSetAudioMuted(targetMuted)
      .then((next) => setPipAudio({ supported: Boolean(next.supported), muted: Boolean(next.muted) }))
      .catch(() => undefined);
  }, [pipAudio.muted]);

  const commitRenameSession = useCallback(async () => {
    if (!renamingSessionId || sessionBusy) return;
    const clean = renameTitle.trim();
    if (!clean) {
      onReportRenameError('会话名称不能为空');
      return;
    }
    await onRenameSession(renamingSessionId, clean);
    setRenamingSessionId(null);
    setRenameTitle('');
  }, [onRenameSession, onReportRenameError, renameTitle, renamingSessionId, sessionBusy]);

  return (
    <>
      {supportsTeachRurea ? (
        <TeachRureaSheet
          visible={teachOpen && visible}
          running={running}
          onClose={onCloseTeach}
          onSaved={onSavedTeach}
        />
      ) : null}

      <AgentSessionInfoSheet
        visible={sessionInfoOpen}
        session={activeSession}
        running={running}
        configured={configured}
        modelLabel={modelLabel}
        threadLength={threadLength}
        estimatedTokens={estimatedTokens}
        busy={sessionBusy}
        downgradeBlocked={downgradeBlocked}
        onClose={onCloseSessionInfo}
        onRename={(nextTitle) => {
          if (activeSession?.id) return onRenameSession(activeSession.id, nextTitle);
          return Promise.resolve();
        }}
        onOpenModelSheet={onOpenModelSheet}
        onOpenSidebar={() => {
          Keyboard.dismiss();
          onOpenSidebar();
        }}
        onClearThread={onClearThread}
        onOpenBuddyPanel={(tab) => {
          onCloseSessionInfo();
          onOpenBuddyPanel({ session: activeSession, tab });
        }}
        buddyAvatarValue={activeSession?.buddyId ? activeBuddySession?.avatar : undefined}
        buddyDisplayName={activeSession?.buddyId ? activeBuddySession?.title : undefined}
      />

      <AgentFloatingPip
        model={pipModel}
        attention={pipAttention}
        onOpenAttention={onOpenPipAttention}
        frame={backgroundFrame}
        busy={backgroundBusy}
        audioSupported={pipAudio.supported}
        audioMuted={pipAudio.muted}
        onToggleAudio={togglePipAudio}
        onOpenSettings={onOpenBackgroundSettings}
        onOpenFullscreen={onOpenBackgroundFullscreen}
        onStop={() => void onStopBackground()}
        corner={pipCorner}
        onChangeCorner={onChangePipCorner}
        rect={pipRect}
        onChangeRect={onChangePipRect}
        safeInsets={{ top: insetsTop, bottom: insetsBottom }}
        viewport={{
          width: viewportWidth,
          height: viewportHeight,
          top: pipViewportTop,
          bottom: composerHeight,
        }}
        onChangeMode={onChangePipMode}
      />

      {visible && !sidebarGesture.interactive ? (
        <ChatDocumentShelf
          viewport={{
            width: viewportWidth,
            height: viewportHeight,
            top: docShelfTop,
            bottom: Math.max(composerHeight, insetsBottom),
          }}
          avoidRect={pipModel.visible && pipModel.mode !== 'hidden' ? pipRect : null}
        />
      ) : null}

      {buddyPanel ? (
        <BuddyPanel
          key={buddyPanel.session?.id ?? 'new'}
          session={buddyPanel.session}
          creating={buddyPanel.creating}
          initial={buddyPanel.tab}
          onClose={onCloseBuddyPanel}
          onDispatch={onBuddyDispatch}
          onSessions={onBuddySessions}
        />
      ) : null}

      <AgentSidebarDrawer
        onBuddy={(item) =>
          onOpenBuddyPanel({ session: item ?? null, creating: !item, tab: '档案' })
        }
        open={sidebarOpen}
        controller={sidebarGesture}
        sessions={sessions}
        activeSessionId={activeSessionId}
        sessionControlsLocked={sessionControlsLocked}
        sessionBusy={sessionBusy}
        downgradeBlocked={downgradeBlocked}
        renamingSessionId={renamingSessionId}
        renameTitle={renameTitle}
        running={running}
        configured={configured}
        backgroundConnected={backgroundConnected}
        onClose={() => {
          setRenamingSessionId(null);
          onCloseSidebar();
        }}
        onCreate={() => {
          setRenamingSessionId(null);
          void onCreateSession();
        }}
        onChatHit={(hit) => {
          setRenamingSessionId(null);
          void onSelectSession(hit.sessionId, hit.anchor);
        }}
        onSelect={(sessionId) => {
          setRenamingSessionId(null);
          void onSelectSession(sessionId);
        }}
        onBeginRename={(session) => {
          setRenamingSessionId(session.id);
          setRenameTitle(session.title);
        }}
        onRenameTitleChange={setRenameTitle}
        onCommitRename={() => void commitRenameSession()}
        onCancelRename={() => setRenamingSessionId(null)}
        onDelete={(session) => {
          if (renamingSessionId === session.id) setRenamingSessionId(null);
          onDeleteSession(session);
        }}
        onOpenMiniApps={onOpenMiniApps}
        onOpenBrowser={onOpenBrowser}
        onOpenFiles={onOpenFiles}
        onOpenReminders={onOpenReminders}
        onOpenBackgroundScreens={onOpenBackgroundSettings}
        onOpenSettings={onOpenSettings}
      />

      <AgentModelEffortSheet
        visible={modelSheetOpen}
        profilesState={profilesState}
        busy={modelSheetBusy}
        compacting={compacting}
        error={modelSheetError}
        estimatedTokens={estimatedTokens}
        resumeHint={failoverRunId ? '切换备用模型并从最近断点续跑' : null}
        onSelectProfile={(id) => void onSelectProfile(id)}
        onSelectProfileModel={(id, modelId) => void onSelectProfileModel(id, modelId)}
        onSelectEffort={(effort) => void onSelectEffort(effort)}
        onSelectWebSearchMode={(mode) => void onSelectWebSearchMode(mode)}
        onCompactSession={() => void onCompactSession()}
        onOpenSettings={onOpenModelSettingsFromSheet}
        onClose={onCloseModelSheet}
      />

      <AgentAttachmentSheet
        visible={attachSheetOpen}
        onClose={onCloseAttachSheet}
        onPicked={(items) => void onPickedAttachments(items)}
        onError={onAttachError}
      />

      {previewDeliverable ? (
        <AgentDeliverablePreview
          deliverable={previewDeliverable}
          onClose={onClosePreviewDeliverable}
        />
      ) : null}
    </>
  );
}
