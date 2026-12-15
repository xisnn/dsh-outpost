/**
 * Rurea 主对话与执行可视化中枢（Wave 3 模块化薄壳）：
 * - 极简顶栏（AgentButlerTopBar）+ 主消息画布（AgentButlerFeed）+ 底部输入终端（AgentButlerComposer）+ 浮层抽屉（AgentButlerOverlays）；
 * - 滚动/键盘（useAgentButlerScroll）、生命周期/引导/外部接管（useAgentButlerIntake）、发送/会话/副屏控制（useAgentButlerActions）已独立抽离；
 * - 跨页共享状态与 4 路轮询统一托管至 `agentStore`，会话草稿经 `draftStore` 持久化。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  AppState,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  requireNativeComponent,
  StyleSheet,
  useWindowDimensions,
  View,
  type NativeSyntheticEvent,
  type ViewProps,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { makeAgentButlerStyles } from '../components/AgentButlerStyles';
import { isHtmlOutput } from '../components/AgentDeliverableCard';
import { useSidebarGesture } from '../components/AgentSidebarDrawer';
import type { BuddyTab } from '../components/BuddyPanel';
import { OnboardingFlow } from '../components/OnboardingFlow';
import { useDialog } from '../components/RureaDialog';
import {
  agentClient,
  type AgentAttachment,
  type AgentDeliverable,
  type AgentSessionsState,
  type AgentSessionSummary,
  type AgentSkill,
  type AgentSnapshot,
  type AgentStorageStatus,
  type AgentThreadMessage,
  type BackgroundDisplayStatus,
  type WelcomeCachePayload,
} from '../core/agent';
import { formatStorageNotice } from '../core/agentPersistence';
import {
  framePollIntervalForPip,
  jumpFabOffsetForPip,
  resolveAgentPipViewModel,
  type AgentPipSizeMode,
  type PipCorner,
  type PipRect,
} from '../core/agentPip';
import {
  classifyAgentFailure,
  extractAgentError,
  formatTimelineEvent,
  hasAccessibilityToolError,
  hasRunSideEffects,
  isBackgroundFailureState,
  isRecoverableInterruptedReason,
} from '../core/agentRecovery';
import { reconcileAgentThread } from '../core/agentScreenRefresh';
import {
  commitLatestSkillLoad,
  createSkillLoadCoordinator,
  parseSlashSkillQuery,
  visibleSkillsForBuddy,
} from '../core/agentSkills';
import {
  setBackgroundFrameLocal,
  setBackgroundStatusLocal,
  setModelProfilesLocal,
  setModelSettingsLocal,
  setPhoneCapabilitiesLocal,
  setSessionsLocal,
  useAgentStore,
  useButlerPolling,
} from '../core/agentStore';
import { isActiveAgentPhase, resolveStreamingBubble } from '../core/agentStream';
import { formatModelBadge } from '../core/agentUi';
import {
  getFloatingAvatarSnapshot,
  hydrateFloatingAvatar,
  subscribeFloatingAvatar,
} from '../core/chatAvatarPreference';
import {
  getCompactModeSnapshot,
  hydrateCompactMode,
  resolveChatCompactVisibility,
  subscribeCompactMode,
} from '../core/chatDisplayPreference';
import { computeComposerBottomPadding } from '../core/chatKeyboardLift';
import { getThreadDraft, hydrateDrafts, saveThreadDraft } from '../core/draftStore';
import { getModelThinkingSpec, normalizeEffortForModel } from '../core/modelThinking';
import { dismissResumeCard, phoneOperationReady } from '../core/onboarding';
import { useDisplayName } from '../core/useBrand';
import { openDocument, workspaceDocument } from '../core/useDocumentViewer';
import { haptic } from '../design/haptics';
import { useTheme } from '../design/theme';
import { useReduceMotion } from '../design/useReduceMotion';
import { useNav } from '../nav/NavHost';
import { AgentButlerComposer } from './AgentButlerComposer';
import { AgentButlerFeed } from './AgentButlerFeed';
import { AgentButlerOverlays } from './AgentButlerOverlays';
import { AgentButlerTopBar } from './AgentButlerTopBar';
import { describeBackgroundIssue, useAgentButlerActions } from './useAgentButlerActions';
import { useAgentButlerIntake } from './useAgentButlerIntake';
import { useAgentButlerScroll } from './useAgentButlerScroll';

const PIP_CORNER_STORAGE_KEY = 'rurea.pipCorner.v2';
const MAX_DRAFT = 4000;
const FLOATING_AVATAR_SIZE = 80;
const MAX_STAGED_ATTACHMENTS = 6;
const isAppForeground = () => AppState.currentState === 'active';

interface ButlerActionError {
  code: string | null;
  message: string;
  source: 'read' | 'action';
}

const AndroidChatImeInsets =
  Platform.OS === 'android' &&
  Number(Platform.Version) >= 30 &&
  typeof requireNativeComponent === 'function'
    ? requireNativeComponent<
        ViewProps & {
          readingScope?: string;
          restInset: number;
          onImeOverlapChange: (event: NativeSyntheticEvent<{ bottom: number }>) => void;
        }
      >('RureaChatImeInsets')
    : null;

export function AgentButlerScreen({
  active = true,
  voiceCalls = false,
}: {
  active?: boolean;
  voiceCalls?: boolean;
}) {
  const showDialog = useDialog();
  const tv = useTheme();
  const nav = useNav();
  const displayName = useDisplayName();
  const insets = useSafeAreaInsets();
  const reduceMotion = useReduceMotion();
  const windowDims = useWindowDimensions();
  const screenAspectRatio = windowDims.width > 0 ? windowDims.height / windowDims.width : undefined;
  const styles = useMemo(() => makeAgentButlerStyles(tv), [tv]);

  const store = useAgentStore();
  const settings = store.modelSettings;
  const profilesState = store.profiles;
  const modelConnection = store.connectionRecord;
  const connectionLoaded = store.connectionHydrated;
  const phone = store.phoneCapabilities;
  const background = store.backgroundStatus;
  const backgroundFrame = store.backgroundFrame;

  const floatingAvatar = useSyncExternalStore(
    subscribeFloatingAvatar,
    getFloatingAvatarSnapshot,
    getFloatingAvatarSnapshot,
  );
  const compactMode = useSyncExternalStore(
    subscribeCompactMode,
    getCompactModeSnapshot,
    getCompactModeSnapshot,
  );
  const compactVisibility = useMemo(() => resolveChatCompactVisibility(compactMode), [compactMode]);

  useEffect(() => {
    void hydrateFloatingAvatar();
    void hydrateCompactMode();
    void hydrateDrafts();
  }, []);

  const [foreground, setForeground] = useState(isAppForeground);
  const visible = active && foreground;
  const selectedThread = useRef<string | null>(null);
  const draftHydratedThread = useRef<string | null>(null);

  const [snapshot, storeSnapshot] = useState<AgentSnapshot | null>(null);
  const setSnapshot = useCallback((update: React.SetStateAction<AgentSnapshot | null>) => {
    storeSnapshot((previous) => {
      const next = typeof update === 'function' ? update(previous) : update;
      return next?.threadId && selectedThread.current && next.threadId !== selectedThread.current
        ? previous
        : next;
    });
  }, []);

  const [thread, setThread] = useState<AgentThreadMessage[]>([]);
  const [searchWindow, setSearchWindow] = useState<{
    anchor: string;
    rows: AgentThreadMessage[];
  } | null>(null);
  const [sessionsState, setSessionsState] = useState<AgentSessionsState | null>(null);
  const [storageStatus, setStorageStatus] = useState<AgentStorageStatus | null>(null);
  const [welcomeCache, setWelcomeCache] = useState<WelcomeCachePayload | null>(null);
  const [skills, setSkills] = useState<AgentSkill[]>([]);
  const [draft, setDraft] = useState('');
  const [stagedAttachments, setStagedAttachments] = useState<AgentAttachment[]>([]);

  const [uiFlags, setUiFlags] = useState<{
    busy: boolean;
    sessionBusy: boolean;
    stagingBusy: boolean;
    backgroundBusy: boolean;
    compacting: boolean;
    autoStartEnabled: boolean;
    sidebarOpen: boolean;
    sessionInfoOpen: boolean;
    attachSheetOpen: boolean;
    teachOpen: boolean;
    slashTrayOpen: boolean;
    titleEditing: boolean;
    overlayAttention: boolean;
    composerFocus?: number;
  }>({
    busy: false,
    sessionBusy: false,
    stagingBusy: false,
    backgroundBusy: false,
    compacting: false,
    autoStartEnabled: false,
    sidebarOpen: false,
    sessionInfoOpen: false,
    attachSheetOpen: false,
    teachOpen: false,
    slashTrayOpen: false,
    titleEditing: false,
    overlayAttention: false,
  });

  const [modelSheet, setModelSheet] = useState<{
    open: boolean;
    busy: boolean;
    error: string | null;
    failoverRunId: string | null;
  }>({ open: false, busy: false, error: null, failoverRunId: null });

  const [overlays, setOverlays] = useState<{
    previewDeliverable: AgentDeliverable | null;
    buddyPanel: { session: AgentSessionSummary | null; creating?: boolean; tab: BuddyTab } | null;
  }>({ previewDeliverable: null, buddyPanel: null });

  const [pip, setPip] = useState<{
    mode: AgentPipSizeMode;
    corner: PipCorner;
    rect: PipRect | null;
  }>({ mode: 'compact', corner: 'bottomEnd', rect: null });

  const [layout, setLayout] = useState<{
    kbHeight: number;
    chatBounds: { width: number; height: number } | null;
    rootBounds: { width: number; height: number } | null;
    topBarHeight: number;
    floatingAvatarHeight: number;
    composerBodyHeight: number;
  }>({
    kbHeight: 0,
    chatBounds: null,
    rootBounds: null,
    topBarHeight: 64,
    floatingAvatarHeight: 0,
    composerBodyHeight: 112,
  });

  const [errors, setErrors] = useState<{
    actionError: ButlerActionError | null;
    dismissedRunKey: string | null;
    dismissedBgState: string | null;
  }>({ actionError: null, dismissedRunKey: null, dismissedBgState: null });

  const patchUi = useCallback((patch: Partial<typeof uiFlags>) => {
    setUiFlags((prev) => ({ ...prev, ...patch }));
  }, []);
  const onTitleEditingChange = useCallback((titleEditing: boolean) => {
    patchUi({ titleEditing });
  }, [patchUi]);
  const bumpComposerFocus = useCallback(() => {
    setUiFlags((prev) => ({ ...prev, composerFocus: (prev.composerFocus ?? 0) + 1 }));
  }, []);

  const skillLoadCoordinator = useRef(createSkillLoadCoordinator()).current;
  const welcomeReadId = useRef(0);
  const previousApproval = useRef<string | null>(null);
  const previousPhase = useRef<string | null>(null);
  const prevBgConnectedRef = useRef(false);
  const snapshotReadId = useRef(0);
  const threadReadId = useRef(0);
  const backgroundReadId = useRef(0);
  const sessionsReadId = useRef(0);
  const phaseRef = useRef<AgentSnapshot['phase']>('idle');
  const autoStartRef = useRef(false);
  const errorSource = useRef<'read' | 'action' | null>(null);
  const horizontalChildLockRef = useRef(false);
  const liveComposer = useRef({ text: draft, files: stagedAttachments });
  liveComposer.current = { text: draft, files: stagedAttachments };
  const currentHistory = useRef(thread);
  currentHistory.current = thread;
  const resetScrollRef = useRef<() => void>(() => {});

  const persistCurrentDraft = useCallback((nextText: string, nextFiles: AgentAttachment[]) => {
    liveComposer.current = { text: nextText, files: nextFiles };
    if (selectedThread.current) {
      void saveThreadDraft(selectedThread.current, nextText, nextFiles);
    }
  }, []);

  const acceptStaged = useCallback(
    (origin: string | null, items: AgentAttachment[]) => {
      if (origin && selectedThread.current !== origin) {
        const saved = getThreadDraft(origin);
        void saveThreadDraft(origin, saved.text, [...saved.files, ...items].slice(0, MAX_STAGED_ATTACHMENTS));
      } else {
        setStagedAttachments((prev) => {
          const next = [...prev, ...items].slice(0, MAX_STAGED_ATTACHMENTS);
          persistCurrentDraft(liveComposer.current.text, next);
          return next;
        });
      }
    },
    [persistCurrentDraft],
  );

  useEffect(() => {
    AsyncStorage.getItem(PIP_CORNER_STORAGE_KEY)
      .then((raw) => {
        if (raw === 'topStart' || raw === 'topEnd' || raw === 'bottomStart' || raw === 'bottomEnd') {
          setPip((prev) => ({ ...prev, corner: raw }));
        }
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    const approvalId = snapshot?.pendingApproval?.callId ?? null;
    if (approvalId && approvalId !== previousApproval.current) haptic('confirm');
    if (snapshot?.phase === 'completed' && previousPhase.current !== 'completed') haptic('confirm');
    previousApproval.current = approvalId;
    previousPhase.current = snapshot?.phase ?? null;
    phaseRef.current = snapshot?.phase ?? 'idle';
  }, [snapshot?.pendingApproval?.callId, snapshot?.phase]);

  const reportError = useCallback((source: 'read' | 'action', failure: unknown) => {
    const parsed = extractAgentError(failure);
    errorSource.current = source;
    setErrors((prev) => ({ ...prev, actionError: { code: parsed.code, message: parsed.message, source } }));
  }, []);

  const clearError = useCallback(() => {
    errorSource.current = null;
    setErrors((prev) => (prev.actionError ? { ...prev, actionError: null } : prev));
  }, []);

  const openModelSheet = useCallback(() => {
    Keyboard.dismiss();
    setModelSheet((prev) => ({ ...prev, open: true, error: null }));
  }, []);

  const openMiniApp = useCallback(
    (app: { id: string; name: string }) => nav.push('MiniAppRunner', { id: app.id, title: app.name }),
    [nav],
  );

  const previewDeliverableFromTap = useCallback(
    (deliverable: AgentDeliverable) => {
      if (isHtmlOutput(deliverable)) {
        nav.push('Browser', { threadId: selectedThread.current, artifactPath: deliverable.relativePath });
        return;
      }
      if ((deliverable.kind === 'pptx' && !deliverable.pageCount) || deliverable.kind === 'pdf') {
        setOverlays((prev) => ({ ...prev, previewDeliverable: deliverable }));
        return;
      }
      openDocument(workspaceDocument(deliverable.name, deliverable.relativePath));
    },
    [nav],
  );

  // Data refreshers
  const refresh = useCallback(async () => {
    const readId = ++snapshotReadId.current;
    try {
      const next = await agentClient.snapshot();
      if (readId !== snapshotReadId.current) return;
      setSnapshot(next);
      if (errorSource.current === 'read') clearError();
    } catch (failure) {
      if (readId === snapshotReadId.current) reportError('read', failure);
    }
  }, [clearError, reportError, setSnapshot]);

  const refreshSettings = useCallback(async () => {
    try {
      const [cfg, prof] = await Promise.all([
        agentClient.getModelSettings(),
        agentClient.listModelProfiles().catch(() => null),
      ]);
      setModelSettingsLocal(cfg);
      if (prof) setModelProfilesLocal(prof);
    } catch (failure) {
      reportError('read', failure);
    }
  }, [reportError]);

  const checkPendingSkillLaunch = useCallback(async () => {
    try {
      const launch = await agentClient.consumePendingSkillLaunch();
      if (launch?.prompt) {
        setDraft(launch.prompt);
        persistCurrentDraft(launch.prompt, liveComposer.current.files);
        patchUi({ slashTrayOpen: false });
      }
    } catch {
      // Optional deep-link launch payload.
    }
  }, [patchUi, persistCurrentDraft]);

  const refreshPhone = useCallback(async () => {
    try {
      setPhoneCapabilitiesLocal(await agentClient.getPhoneCapabilities());
    } catch {
      // Optional readiness pill.
    }
  }, []);

  const refreshThread = useCallback(async () => {
    const readId = ++threadReadId.current;
    try {
      const next = await agentClient.thread();
      if (readId === threadReadId.current) {
        setThread((previous) => reconcileAgentThread(previous, next));
      }
    } catch {
      // Live status remains usable even if thread read fails.
    }
  }, []);

  const showSession = useCallback(
    (next: AgentSessionsState) => {
      ++sessionsReadId.current;
      const incomingId = next.activeSessionId;
      if (selectedThread.current && selectedThread.current !== incomingId) {
        ++snapshotReadId.current;
        ++threadReadId.current;
        void saveThreadDraft(
          selectedThread.current,
          liveComposer.current.text,
          liveComposer.current.files,
        );
        const saved = getThreadDraft(incomingId);
        liveComposer.current = saved;
        draftHydratedThread.current = incomingId;
        setDraft(saved.text);
        setStagedAttachments(saved.files);
        resetScrollRef.current();
        setThread([]);
        setSearchWindow(null);
        storeSnapshot(null);
        patchUi({ slashTrayOpen: false, overlayAttention: false });
      } else if (!selectedThread.current && incomingId) {
        if (
          draftHydratedThread.current !== incomingId &&
          !liveComposer.current.text &&
          liveComposer.current.files.length === 0
        ) {
          draftHydratedThread.current = incomingId;
          void hydrateDrafts().then(() => {
            if (
              selectedThread.current === incomingId &&
              !liveComposer.current.text &&
              liveComposer.current.files.length === 0
            ) {
              const saved = getThreadDraft(incomingId);
              if (saved.text || saved.files.length > 0) {
                liveComposer.current = saved;
                setDraft(saved.text);
                setStagedAttachments(saved.files);
              }
            }
          });
        }
      }
      selectedThread.current = incomingId;
      setSessionsState(next);
      setSessionsLocal(next.sessions);
    },
    [patchUi],
  );

  const refreshSessions = useCallback(async () => {
    const request = ++sessionsReadId.current;
    try {
      const next = await agentClient.sessions();
      if (request !== sessionsReadId.current) return;
      const switched =
        selectedThread.current !== null && selectedThread.current !== next.activeSessionId;
      showSession(next);
      if (switched) await Promise.all([refreshThread(), refresh()]);
    } catch {
      // Optional when native bridge unavailable.
    }
  }, [showSession, refreshThread, refresh]);

  const refreshStorage = useCallback(async () => {
    try {
      setStorageStatus(await agentClient.storageStatus());
    } catch {
      // Optional storage status.
    }
  }, []);

  const updateBackground = useCallback((next: BackgroundDisplayStatus) => {
    setBackgroundStatusLocal(next);
  }, []);

  const refreshBackground = useCallback(async () => {
    const readId = ++backgroundReadId.current;
    try {
      const next = await agentClient.backgroundStatus();
      if (readId === backgroundReadId.current) updateBackground(next);
    } catch {
      // Detailed error shown on background screen.
    }
  }, [updateBackground]);

  const pollPipFrame = useCallback(async () => {
    const next = await agentClient.backgroundFrame();
    if (next) setBackgroundFrameLocal(next, Date.now());
  }, []);

  const refreshSkills = useCallback(async () => {
    try {
      await commitLatestSkillLoad(
        skillLoadCoordinator,
        async () => {
          const state = await agentClient.sessions();
          const activeItem = state.sessions.find((session) => session.id === state.activeSessionId);
          return agentClient.listSkillsForBuddy(activeItem?.buddyId ?? null);
        },
        setSkills,
      );
    } catch {
      // Optional slash skills list.
    }
  }, [skillLoadCoordinator]);

  const ensureAutoStart = useCallback(async () => {
    if (autoStartRef.current) return;
    autoStartRef.current = true;
    try {
      const setting = await agentClient.getBackgroundAutoStart();
      patchUi({ autoStartEnabled: setting.enabled });
    } catch {
      // Best effort.
    }
  }, [patchUi]);

  // Derived view models
  const phase = snapshot?.phase ?? 'idle';
  const running = isActiveAgentPhase(phase);
  const downgradeBlocked = Boolean(storageStatus?.downgradeBlocked);
  const storageNotice = useMemo(() => formatStorageNotice(storageStatus), [storageStatus]);
  const sessions = sessionsState?.sessions ?? [];
  const activeSession = useMemo(
    () => sessions.find((s) => s.id === sessionsState?.activeSessionId) ?? sessions[0] ?? null,
    [sessions, sessionsState?.activeSessionId],
  );
  const activeBuddySession = useMemo(
    () =>
      activeSession?.buddyId
        ? sessions.find((session) => session.id === activeSession.buddyId) ?? activeSession
        : activeSession,
    [activeSession, sessions],
  );

  const lastSkillScopeRef = useRef<string | null>(null);
  useEffect(() => {
    const scopeKey = `${activeSession?.id ?? ''}:${activeSession?.buddyId ?? ''}`;
    if (lastSkillScopeRef.current !== scopeKey) {
      lastSkillScopeRef.current = scopeKey;
      skillLoadCoordinator.invalidate();
      setSkills([]);
    }
    if (!visible) return;
    void refreshSkills();
    return () => skillLoadCoordinator.invalidate();
  }, [activeSession?.id, activeSession?.buddyId, refreshSkills, skillLoadCoordinator, visible]);

  const traySkills = useMemo(
    () => visibleSkillsForBuddy(skills, activeSession?.buddyId ?? null),
    [activeSession?.buddyId, skills],
  );
  const sessionControlsLocked = uiFlags.sessionBusy || downgradeBlocked;
  const pending = snapshot?.pendingApproval ?? null;
  const handoff = snapshot?.pendingHandoff ?? null;
  const recovery = snapshot?.recovery ?? null;
  const queue = snapshot?.queue ?? [];
  const events = snapshot?.events ?? [];
  const configured = Boolean(settings?.hasKey && settings.model);
  const modelBadge = useMemo(() => formatModelBadge(settings), [settings]);
  const latestEventSummary = useMemo(
    () => (events.length > 0 ? formatTimelineEvent(events[events.length - 1]).label : null),
    [events],
  );
  const pipModel = useMemo(
    () =>
      resolveAgentPipViewModel({
        background,
        mode: pip.mode,
        running,
        runBackgroundDisplayId: snapshot?.backgroundDisplayId ?? null,
        latestEventLabel: latestEventSummary,
        events,
        screenAspectRatio,
      }),
    [background, events, latestEventSummary, pip.mode, running, screenAspectRatio, snapshot?.backgroundDisplayId],
  );
  const pipFramePollMs = framePollIntervalForPip({
    visible: pipModel.visible,
    connected: pipModel.connected,
    mode: pipModel.mode,
    isAgentOperating: pipModel.isAgentOperating,
  });

  // Single unified foreground- & focus-aware polling coordinator (replaces all 4 local polling loops!)
  useButlerPolling({
    active,
    phase,
    hasWorkQueued: Boolean(snapshot?.queue?.length) || uiFlags.busy,
    background,
    backgroundBusy: uiFlags.backgroundBusy,
    sidebarOpen: uiFlags.sidebarOpen,
    pipFramePollMs,
    onSnapshotPoll: refresh,
    onBackgroundPoll: refreshBackground,
    onSessionsPoll: refreshSessions,
    onPipFramePoll: pollPipFrame,
  });

  const jumpFabYield = useMemo(
    () =>
      jumpFabOffsetForPip({
        pipVisible: pipModel.visible,
        pipMode: pipModel.mode,
        pipCorner: pip.corner,
        pipWidth: pip.rect?.width,
        defaultRight: tv.layout.screenPadding,
      }),
    [pipModel.visible, pipModel.mode, pip.corner, pip.rect?.width, tv.layout.screenPadding],
  );
  const showTimelineA11yNotice = useMemo(
    () => !running && hasAccessibilityToolError(events),
    [events, running],
  );
  const sideEffects = hasRunSideEffects(events);
  const runFailureKey =
    snapshot &&
    (phase === 'failed' ||
      (phase === 'interrupted' && isRecoverableInterruptedReason(snapshot.error)))
      ? `${snapshot.runId ?? ''}:${phase}:${snapshot.error ?? ''}`
      : null;
  const runFailurePlan = useMemo(() => {
    if (!snapshot || !runFailureKey || runFailureKey === errors.dismissedRunKey) return null;
    return classifyAgentFailure({
      raw: snapshot.error ?? (phase === 'failed' ? '任务失败' : null),
      source: phase === 'interrupted' ? 'interrupted' : 'run',
      goal: snapshot.goal ?? null,
      hasSideEffects: sideEffects,
      background,
      autoStartEnabled: uiFlags.autoStartEnabled,
    });
  }, [uiFlags.autoStartEnabled, background, errors.dismissedRunKey, phase, runFailureKey, sideEffects, snapshot]);

  const actionErrorPlan = useMemo(() => {
    if (!errors.actionError) return null;
    return classifyAgentFailure({
      raw: errors.actionError.message,
      code: errors.actionError.code,
      source: errors.actionError.source,
      goal: draft.trim() || snapshot?.goal || null,
      hasSideEffects: false,
      background,
      autoStartEnabled: uiFlags.autoStartEnabled,
    });
  }, [errors.actionError, uiFlags.autoStartEnabled, background, draft, snapshot?.goal]);

  const backgroundPermissionMissing = Boolean(
    background && background.shizukuRunning && !background.permissionGranted,
  );
  const streamingBubble = useMemo(
    () => resolveStreamingBubble({ snapshot, thread, backgroundPermissionMissing }),
    [snapshot, thread, backgroundPermissionMissing],
  );
  const streamScope = `${snapshot?.runId ?? ''}:${snapshot?.step ?? 0}`;
  const liveDeliverableCount = streamingBubble.deliverables?.length ?? 0;

  const showWelcome =
    thread.length === 0 && !running && !pending && !handoff && events.length === 0;
  const showFloatingAvatar = floatingAvatar && !showWelcome && !uiFlags.titleEditing;
  const floatingAvatarInset = showFloatingAvatar
    ? Math.max(FLOATING_AVATAR_SIZE, layout.floatingAvatarHeight) + tv.space.xs
    : 0;
  const composerHeight =
    layout.composerBodyHeight +
    computeComposerBottomPadding({ keyboardHeight: layout.kbHeight, safeBottom: insets.bottom }) +
    (Platform.OS === 'android' ? layout.kbHeight : 0);

  const clearSearchWindow = useCallback(() => setSearchWindow(null), []);
  const onKeyboardHeightChange = useCallback(
    (kbHeight: number) => setLayout((prev) => (prev.kbHeight === kbHeight ? prev : { ...prev, kbHeight })),
    [],
  );

  // Extracted scroll & keyboard coordination hook
  const scrollCtrl = useAgentButlerScroll({
    visible,
    reduceMotion,
    hasAndroidImeInsets: Boolean(AndroidChatImeInsets),
    showWelcome,
    searchWindowActive: Boolean(searchWindow),
    clearSearchWindow,
    onKeyboardHeightChange,
    followDeps: [
      thread,
      running,
      pending?.callId,
      pending?.digest,
      handoff?.reason,
      queue.length,
      runFailurePlan,
      actionErrorPlan,
    ],
  });
  resetScrollRef.current = scrollCtrl.resetScrollForSessionSwitch;

  useEffect(() => {
    if (visible && liveDeliverableCount > 0) scrollCtrl.handleStreamAdvance();
  }, [visible, liveDeliverableCount, scrollCtrl]);

  useEffect(() => {
    const nowConnected = Boolean(background?.connected && (background?.displayId ?? -1) > 0);
    if (nowConnected && !prevBgConnectedRef.current) setPip((prev) => ({ ...prev, mode: 'compact' }));
    prevBgConnectedRef.current = nowConnected;
    if (!active || !nowConnected) setBackgroundFrameLocal(null, null);
    if (background?.connected) {
      setErrors((prev) => (prev.dismissedBgState ? { ...prev, dismissedBgState: null } : prev));
    }
  }, [active, background?.connected, background?.displayId]);

  const bgFailureNeedsAttention = Boolean(
    background &&
      !background.connected &&
      isBackgroundFailureState(background.state) &&
      background.state !== errors.dismissedBgState,
  );
  const backgroundNeedsAttention = Boolean(!snapshot?.backgroundLost && bgFailureNeedsAttention);
  const { title: backgroundIssueTitle, hint: backgroundIssueHint, action: backgroundIssueAction } =
    useMemo(() => describeBackgroundIssue(background), [background]);

  const agreeConsentRef = useRef<() => void>(() => {});
  const consentRef = useRef<boolean | null>(null);
  const dismissRunErrorKey = useCallback(
    (key: string) => setErrors((prev) => ({ ...prev, dismissedRunKey: key })),
    [],
  );
  const clearDismissedBgState = useCallback(
    () => setErrors((prev) => ({ ...prev, dismissedBgState: null })),
    [],
  );

  // Extracted commands & actions hook
  const actions = useAgentButlerActions({
    voiceCalls,
    maxDraft: MAX_DRAFT,
    maxStagedAttachments: MAX_STAGED_ATTACHMENTS,
    draft,
    setDraft,
    stagedAttachments,
    setStagedAttachments,
    liveComposerRef: liveComposer,
    currentHistoryRef: currentHistory,
    selectedThreadRef: selectedThread,
    snapshotReadIdRef: snapshotReadId,
    backgroundReadIdRef: backgroundReadId,
    phaseRef,
    snapshot,
    setSnapshot,
    setThread,
    setSearchWindow,
    sessionsState,
    setSessionsState,
    settings,
    background,
    storageStatus,
    consentRef,
    running,
    downgradeBlocked,
    busy: uiFlags.busy,
    stagingBusy: uiFlags.stagingBusy,
    sessionBusy: uiFlags.sessionBusy,
    compacting: uiFlags.compacting,
    failoverRunId: modelSheet.failoverRunId,
    runFailureKey,
    patchUi,
    bumpComposerFocus,
    setModelSheet,
    dismissRunErrorKey,
    clearDismissedBgState,
    setFollowing: scrollCtrl.setFollowing,
    markFollowingStartOfSend: scrollCtrl.markFollowingStartOfSend,
    persistCurrentDraft,
    acceptStaged,
    showSession,
    updateBackground,
    reportError,
    clearError,
    agreeConsent: () => agreeConsentRef.current(),
    refresh,
    refreshSettings,
    refreshThread,
    refreshSessions,
    refreshPhone,
    refreshBackground,
    refreshSkills,
    showDialog,
    nav,
  });

  // Extracted onboarding, stream, share & overlay intake hook
  const intake = useAgentButlerIntake({
    active,
    visible,
    foreground,
    setForeground,
    reduceMotion,
    maxDraft: MAX_DRAFT,
    maxStagedAttachments: MAX_STAGED_ATTACHMENTS,
    draft,
    setDraft,
    stagedAttachments,
    setStagedAttachments,
    liveComposerRef: liveComposer,
    selectedThreadRef: selectedThread,
    autoStartRef,
    scrollRef: scrollCtrl.scrollRef,
    attentionCardYRef: scrollCtrl.attentionCardYRef,
    snapshot,
    setSnapshot,
    settings,
    modelConnection,
    connectionLoaded,
    phone,
    background,
    overlayAttention: uiFlags.overlayAttention,
    patchUi,
    bumpComposerFocus,
    setFollowing: scrollCtrl.setFollowing,
    persistCurrentDraft,
    acceptStaged,
    handleDraftChange: actions.handleDraftChange,
    voiceResult: actions.voiceResult,
    openVoiceCall: actions.openVoiceCall,
    reportError,
    showDialog,
    nav,
    refresh,
    refreshSettings,
    refreshThread,
    refreshSessions,
    refreshStorage,
    refreshPhone,
    refreshBackground,
    checkPendingSkillLaunch,
    ensureAutoStart,
  });
  agreeConsentRef.current = intake.agreeConsent;
  consentRef.current = intake.onboarding.consent;

  const slashQuery = useMemo(() => parseSlashSkillQuery(draft), [draft]);
  const showSlashTray = uiFlags.slashTrayOpen || slashQuery !== null;

  const loadWelcomeCache = useCallback(
    async (forceRefresh = false) => {
      const reqId = ++welcomeReadId.current;
      const sessionId = activeSession?.id ?? null;
      try {
        const next = await agentClient.getWelcomeCache(sessionId, forceRefresh);
        if (reqId === welcomeReadId.current) setWelcomeCache(next);
      } catch {
        if (reqId === welcomeReadId.current && !forceRefresh) setWelcomeCache(null);
      }
    },
    [activeSession?.id],
  );

  useEffect(() => {
    if (!visible || !showWelcome) return;
    void loadWelcomeCache(false);
  }, [visible, showWelcome, activeSession?.id, activeSession?.buddyId, loadWelcomeCache]);

  const activeProfileObj = useMemo(
    () =>
      profilesState?.profiles.find((p) => p.id === profilesState.activeProfileId) ??
      profilesState?.profiles[0] ??
      null,
    [profilesState],
  );
  const activeThinkingSpec = useMemo(
    () =>
      getModelThinkingSpec(
        activeProfileObj?.protocol ?? settings?.protocol,
        activeProfileObj?.model ?? settings?.model,
      ),
    [activeProfileObj?.model, activeProfileObj?.protocol, settings?.model, settings?.protocol],
  );
  const activeEffectiveEffort = useMemo(
    () =>
      normalizeEffortForModel(
        activeProfileObj?.protocol ?? settings?.protocol,
        activeProfileObj?.model ?? settings?.model,
        profilesState?.thinkingEffort ?? settings?.thinkingEffort,
      ),
    [
      activeProfileObj?.model,
      activeProfileObj?.protocol,
      profilesState?.thinkingEffort,
      settings?.model,
      settings?.protocol,
      settings?.thinkingEffort,
    ],
  );

  const markHorizontalChildTouch = useCallback(() => {
    horizontalChildLockRef.current = true;
  }, []);
  const openSidebar = useCallback(() => {
    Keyboard.dismiss();
    void refreshSessions();
    patchUi({ sidebarOpen: true });
  }, [patchUi, refreshSessions]);
  const openSessionInfo = useCallback(() => {
    void refreshSessions();
    patchUi({ sessionInfoOpen: true });
  }, [patchUi, refreshSessions]);

  const sidebarGesture = useSidebarGesture({
    open: uiFlags.sidebarOpen,
    enabled:
      visible &&
      intake.onboarding.progress === 'done' &&
      !modelSheet.open &&
      !uiFlags.attachSheetOpen &&
      !uiFlags.teachOpen &&
      !uiFlags.sessionInfoOpen &&
      !overlays.previewDeliverable,
    screenWidth: windowDims.width,
    shouldYieldRef: horizontalChildLockRef,
    onOpen: openSidebar,
    onClose: () => patchUi({ sidebarOpen: false }),
  });

  const changePipCorner = useCallback((next: PipCorner) => {
    setPip((prev) => ({ ...prev, corner: next }));
    AsyncStorage.setItem(PIP_CORNER_STORAGE_KEY, next).catch(() => undefined);
  }, []);
  const changePipRect = useCallback((next: PipRect) => {
    setPip((prev) => ({ ...prev, rect: next }));
  }, []);

  if (!intake.onboarding.progress) return <View style={styles.root} />;
  if (intake.onboarding.progress !== 'done' && !running && !pending && !handoff) {
    return (
      <OnboardingFlow
        step={intake.onboarding.progress}
        phoneReady={phoneOperationReady(phone, background)}
        onNext={() => void intake.advanceOnboardingAction()}
        onDefer={() => void intake.advanceOnboardingAction(true)}
        onChatOnly={() => void intake.advanceOnboardingAction(true, true)}
        onRecheck={() => {
          void refreshPhone();
          void refreshBackground();
        }}
      />
    );
  }

  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior="padding"
      enabled={Platform.OS !== 'android'}
      keyboardVerticalOffset={0}
      onLayout={({ nativeEvent: { layout: { width, height } } }) => {
        setLayout((prev) =>
          prev.rootBounds?.width === width && prev.rootBounds?.height === height
            ? prev
            : { ...prev, rootBounds: { width, height } },
        );
      }}
    >
      {AndroidChatImeInsets ? (
        <AndroidChatImeInsets
          pointerEvents="none"
          collapsable={false}
          style={StyleSheet.absoluteFill}
          readingScope={scrollCtrl.scrollUi.reading ? undefined : `${activeSession?.id ?? 'default'}:${thread.length}:${showWelcome ? 1 : 0}`}
          restInset={insets.bottom}
          onImeOverlapChange={({ nativeEvent: { bottom } }) => {
            const next = Math.max(0, Math.round(bottom));
            setLayout((prev) => (prev.kbHeight === next ? prev : { ...prev, kbHeight: next }));
          }}
        />
      ) : null}

      <AgentButlerTopBar
        styles={styles}
        insetsTop={insets.top}
        backgroundConnected={Boolean(background?.connected && (background?.displayId ?? -1) > 0)}
        activeSession={activeSession}
        sessions={sessions}
        snapshot={snapshot}
        sessionControlsLocked={sessionControlsLocked}
        floatingAvatar={floatingAvatar}
        showWelcome={showWelcome}
        titleEditing={uiFlags.titleEditing}
        onTitleEditingChange={onTitleEditingChange}
        onTopBarHeightChange={(h) => setLayout((prev) => (prev.topBarHeight === h ? prev : { ...prev, topBarHeight: h }))}
        onOpenSidebar={openSidebar}
        onOpenSessionInfo={openSessionInfo}
        onRenameActiveSession={actions.renameActiveSession}
        onSelectSession={actions.selectSession}
        onStop={actions.stop}
      />

      <AgentButlerFeed
        styles={styles}
        displayName={displayName}
        visible={visible}
        configured={configured}
        running={running}
        busy={uiFlags.busy}
        backgroundBusy={uiFlags.backgroundBusy}
        downgradeBlocked={downgradeBlocked}
        reduceMotion={reduceMotion}
        hasAndroidImeInsets={Boolean(AndroidChatImeInsets)}
        reading={scrollCtrl.scrollUi.reading}
        showWelcome={showWelcome}
        showFloatingAvatar={showFloatingAvatar}
        floatingAvatarInset={floatingAvatarInset}
        openPanHandlers={sidebarGesture.openPanHandlers}
        scrollRef={scrollCtrl.scrollRef}
        scrollOffsetRef={scrollCtrl.scrollOffsetRef}
        attentionCardYRef={scrollCtrl.attentionCardYRef}
        chatBoundsHeight={layout.chatBounds?.height ?? 0}
        activeSession={activeSession}
        activeBuddySession={activeBuddySession}
        sessions={sessions}
        welcomeCache={welcomeCache}
        thread={thread}
        searchWindow={searchWindow}
        snapshot={snapshot}
        phase={phase}
        events={events}
        queue={queue}
        pending={pending}
        handoff={handoff}
        recovery={recovery}
        background={background}
        backgroundPermissionMissing={backgroundPermissionMissing}
        profilesState={profilesState}
        progress={intake.onboarding.progress}
        onboardingState={intake.onboarding.state}
        storageNotice={storageNotice}
        compactVisibility={compactVisibility}
        streamingBubble={streamingBubble}
        streamScope={streamScope}
        latestEventSummary={latestEventSummary}
        liveDeliverableCount={liveDeliverableCount}
        showTimelineA11yNotice={showTimelineA11yNotice}
        runFailurePlan={runFailurePlan}
        actionErrorPlan={actionErrorPlan}
        draftTrimmed={draft.trim()}
        showJumpFab={scrollCtrl.scrollUi.showJumpFab}
        hasNewBelow={scrollCtrl.scrollUi.hasNewBelow}
        jumpFabYield={jumpFabYield}
        markHorizontalChildTouch={markHorizontalChildTouch}
        onChatBoundsChange={(width, height) =>
          setLayout((prev) =>
            prev.chatBounds?.width === width && prev.chatBounds?.height === height
              ? prev
              : { ...prev, chatBounds: { width, height } },
          )
        }
        onFloatingAvatarHeightChange={(h) =>
          setLayout((prev) => (prev.floatingAvatarHeight === h ? prev : { ...prev, floatingAvatarHeight: h }))
        }
        onViewportLayout={scrollCtrl.handleViewportLayout}
        onScrollBeginDrag={scrollCtrl.onScrollBeginDrag}
        onScrollEndDrag={scrollCtrl.onScrollEndDrag}
        onMomentumScrollBegin={scrollCtrl.onMomentumScrollBegin}
        onMomentumScrollEnd={scrollCtrl.onMomentumScrollEnd}
        onScroll={scrollCtrl.onScroll}
        onContentSizeChange={scrollCtrl.onContentSizeChange}
        onOpenSessionInfo={openSessionInfo}
        onContinueOnboarding={(step) => nav.push('AgentSettings', { page: step === 'phone' ? 'phone' : 'model' })}
        onDismissOnboardingCard={() => {
          if (intake.onboarding.state) intake.persistOnboarding(dismissResumeCard(intake.onboarding.state));
        }}
        onResumeFromCheckpoint={actions.resumeFromCheckpoint}
        onFillDraftFromRecovery={(goal) => {
          actions.handleDraftChange(goal);
          bumpComposerFocus();
        }}
        onDismissRecovery={actions.dismissRecovery}
        onSelectPrompt={(prompt) => {
          actions.handleDraftChange(prompt);
          bumpComposerFocus();
        }}
        onSendSuggestion={(prompt) => actions.submitGoal(prompt, false)}
        onJumpToBottom={scrollCtrl.jumpToBottom}
        onSelectSession={actions.selectSession}
        onScrollToHighlight={scrollCtrl.scrollToHighlight}
        onDeleteMessage={actions.confirmDeleteMessage}
        onPreviewDeliverable={previewDeliverableFromTap}
        onOpenMiniApp={openMiniApp}
        onSnapshotChange={setSnapshot}
        onWithdrawSteer={(threadId, messageId) => {
          void agentClient
            .withdrawThreadSteer(threadId, messageId)
            .then((next) => setSnapshot(next))
            .catch((failure) => reportError('action', failure));
        }}
        onOpenShizuku={actions.openShizuku}
        onRetryBackground={actions.retryBackground}
        onOpenBackgroundDisplay={() => nav.push('BackgroundDisplay')}
        onStop={actions.stop}
        onStreamAdvance={scrollCtrl.handleStreamAdvance}
        onOpenAccessibility={actions.openAccessibility}
        onDecideApproval={actions.decide}
        onOpenBrowser={(threadId) => nav.push('Browser', threadId ? { threadId } : undefined)}
        onHandoffAction={actions.handoffAction}
        onResumeHandoff={actions.resumeHandoff}
        onRecoveryAction={actions.handleRecoveryAction}
        onOpenFailoverSheet={(runId) => {
          Keyboard.dismiss();
          setModelSheet({ open: true, busy: false, error: null, failoverRunId: runId });
        }}
        onQueueAction={(origin, task, action) => void actions.actOnQueue(origin, task, action)}
      />

      <AgentButlerComposer
        styles={styles}
        displayName={displayName}
        kbHeight={layout.kbHeight}
        insetsBottom={insets.bottom}
        maxDraft={MAX_DRAFT}
        draft={draft}
        stagedAttachments={stagedAttachments}
        busy={uiFlags.busy}
        stagingBusy={uiFlags.stagingBusy}
        running={running}
        configured={configured}
        consentLoaded={intake.onboarding.consent !== null}
        sendScope={snapshot?.threadId}
        background={background}
        backgroundNeedsAttention={backgroundNeedsAttention}
        backgroundIssueTitle={backgroundIssueTitle}
        backgroundIssueHint={backgroundIssueHint}
        backgroundIssueAction={backgroundIssueAction}
        backgroundBusy={uiFlags.backgroundBusy}
        autoStartEnabled={uiFlags.autoStartEnabled}
        showSlashTray={showSlashTray}
        slashQuery={slashQuery}
        traySkills={traySkills}
        modelBadge={modelBadge}
        activeProfileObj={activeProfileObj}
        activeThinkingSpec={activeThinkingSpec}
        activeEffectiveEffort={activeEffectiveEffort}
        voiceCalls={voiceCalls}
        composerFocus={uiFlags.composerFocus}
        onComposerHeightChange={(h) =>
          setLayout((prev) => (prev.composerBodyHeight === h ? prev : { ...prev, composerBodyHeight: h }))
        }
        onBackgroundIssue={actions.handleBackgroundIssue}
        onDisableAutoStart={actions.disableAutoStart}
        onDismissBgNotice={() => setErrors((prev) => ({ ...prev, dismissedBgState: background?.state ?? null }))}
        onSelectSkill={actions.handleSelectSkill}
        onOpenSkillsManage={() => {
          patchUi({ slashTrayOpen: false });
          nav.push('AgentWorkspace', { initialTab: 'skills', manageAllSkills: false });
        }}
        onCloseSlashTray={() => patchUi({ slashTrayOpen: false })}
        onToggleSlashTray={() => setUiFlags((prev) => ({ ...prev, slashTrayOpen: !prev.slashTrayOpen }))}
        onOpenModelSheet={openModelSheet}
        onOpenAttachSheet={() => patchUi({ attachSheetOpen: true })}
        onOpenTeachSheet={() => patchUi({ teachOpen: true })}
        onDraftChange={actions.handleDraftChange}
        onRemoveAttachment={actions.handleRemoveAttachment}
        onSend={actions.send}
        onVoiceResult={actions.voiceResult}
        onInstallPack={() =>
          showDialog('离线语音识别', '可以安装离线语音包继续使用麦克风。', [
            { text: '稍后', style: 'cancel' },
            { text: '安装语音包', onPress: () => nav.push('SpeechSettings') },
          ])
        }
        onVoiceCall={actions.openVoiceCall}
        onStop={actions.stop}
      />

      <AgentButlerOverlays
        visible={visible}
        running={running}
        configured={configured}
        sessionBusy={uiFlags.sessionBusy}
        downgradeBlocked={downgradeBlocked}
        sessionControlsLocked={sessionControlsLocked}
        backgroundBusy={uiFlags.backgroundBusy}
        backgroundConnected={Boolean(background?.connected && (background?.displayId ?? -1) > 0)}
        backgroundFrame={backgroundFrame}
        activeSession={activeSession}
        activeBuddySession={activeBuddySession}
        sessions={sessions}
        activeSessionId={sessionsState?.activeSessionId ?? 'default'}
        modelLabel={modelBadge.text}
        threadLength={thread.length}
        estimatedTokens={activeSession?.estimatedTokens ?? snapshot?.estimatedContextTokens ?? null}
        teachOpen={uiFlags.teachOpen}
        sessionInfoOpen={uiFlags.sessionInfoOpen}
        sidebarOpen={uiFlags.sidebarOpen}
        sidebarGesture={sidebarGesture}
        buddyPanel={overlays.buddyPanel}
        modelSheetOpen={modelSheet.open}
        modelSheetBusy={modelSheet.busy}
        modelSheetError={modelSheet.error}
        failoverRunId={modelSheet.failoverRunId}
        compacting={uiFlags.compacting}
        profilesState={profilesState}
        attachSheetOpen={uiFlags.attachSheetOpen}
        previewDeliverable={overlays.previewDeliverable}
        pipModel={pipModel}
        pipAttention={pending ? 'approval' : handoff ? 'handoff' : null}
        pipCorner={pip.corner}
        pipRect={pip.rect}
        insetsTop={insets.top}
        insetsBottom={insets.bottom}
        viewportWidth={layout.rootBounds?.width ?? layout.chatBounds?.width ?? windowDims.width}
        viewportHeight={layout.rootBounds?.height ?? windowDims.height}
        pipViewportTop={layout.topBarHeight + floatingAvatarInset}
        docShelfTop={Math.max(96, layout.topBarHeight)}
        composerHeight={composerHeight}
        onCloseTeach={() => patchUi({ teachOpen: false })}
        onSavedTeach={() => {
          patchUi({ teachOpen: false });
          void refreshSkills();
          nav.push('AgentWorkspace', { initialTab: 'skills', manageAllSkills: false });
        }}
        onCloseSessionInfo={() => patchUi({ sessionInfoOpen: false })}
        onRenameSession={actions.renameSessionById}
        onOpenModelSheet={openModelSheet}
        onOpenSidebar={openSidebar}
        onClearThread={actions.clearThread}
        onOpenBuddyPanel={(panel) => setOverlays((prev) => ({ ...prev, buddyPanel: panel }))}
        onCloseBuddyPanel={() => {
          setOverlays((prev) => ({ ...prev, buddyPanel: null }));
          if (showWelcome) void loadWelcomeCache(false);
        }}
        onBuddyDispatch={() => void refreshSessions()}
        onBuddySessions={(state) => {
          showSession(state);
          void Promise.all([refresh(), refreshThread(), refreshSessions()]);
        }}
        onOpenPipAttention={() => {
          setPip((prev) => ({ ...prev, mode: 'compact' }));
          scrollCtrl.setFollowing(false);
          scrollCtrl.scrollRef.current?.scrollTo({
            y: scrollCtrl.attentionCardYRef.current[pending ? 'approval' : 'handoff'],
            animated: !reduceMotion,
          });
        }}
        onOpenBackgroundSettings={() => nav.push('BackgroundDisplay')}
        onOpenBackgroundFullscreen={() => {
          setPip((prev) => ({ ...prev, mode: 'compact' }));
          nav.push('BackgroundDisplay', { initialFullscreen: true });
        }}
        onStopBackground={actions.stopBackground}
        onChangePipCorner={changePipCorner}
        onChangePipRect={changePipRect}
        onChangePipMode={(mode) => setPip((prev) => ({ ...prev, mode }))}
        onCloseSidebar={() => patchUi({ sidebarOpen: false })}
        onCreateSession={actions.createNewSession}
        onSelectSession={actions.selectSession}
        onDeleteSession={actions.confirmDeleteSession}
        onOpenMiniApps={() => nav.push('MiniApps')}
        onOpenBrowser={() => nav.push('Browser')}
        onOpenFiles={() => nav.push('AgentWorkspace', { initialTab: 'files', manageAllSkills: false })}
        onOpenReminders={() => nav.push('AgentWorkspace', { initialTab: 'reminders', manageAllSkills: false })}
        onOpenSettings={() => nav.push('AgentSettings')}
        onSelectProfile={actions.switchQuickProfile}
        onSelectProfileModel={actions.switchQuickProfileModel}
        onSelectEffort={actions.selectQuickEffort}
        onSelectWebSearchMode={actions.selectQuickWebSearchMode}
        onCompactSession={actions.compactActiveSession}
        onOpenModelSettingsFromSheet={() => {
          setModelSheet((prev) => ({ ...prev, failoverRunId: null, open: false }));
          nav.push('AgentSettings');
        }}
        onCloseModelSheet={() => setModelSheet((prev) => ({ ...prev, failoverRunId: null, open: false }))}
        onCloseAttachSheet={() => patchUi({ attachSheetOpen: false })}
        onPickedAttachments={actions.stagePickedItems}
        onAttachError={(msg) => reportError('action', new Error(msg))}
        onClosePreviewDeliverable={() => setOverlays((prev) => ({ ...prev, previewDeliverable: null }))}
        onReportRenameError={(msg) => reportError('action', new Error(msg))}
      />
    </KeyboardAvoidingView>
  );
}
