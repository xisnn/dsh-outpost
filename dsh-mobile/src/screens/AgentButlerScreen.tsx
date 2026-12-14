/**
 * Rurea 主对话与执行可视化中枢（CDS 编辑界面布局）：
 * - 极简顶栏 + MotionModal 底部会话抽屉 / 更多菜单抽屉；
 * - 空白欢迎画布（新手引导卡 / 就绪状态与示例任务）；
 * - 无外框 Markdown 助手正文（支持代码块一键复制、表格、列表）+ 复制/删除轻量行；
 * - 可折叠 TurnStatus 执行步骤时间线 + McpToolDecisionCard 安全审批卡 + 回到底部悬浮按钮。
 */
import { useDialog } from '../components/RureaDialog';
import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  AppState,
  DeviceEventEmitter,
  Dimensions,
  Keyboard,
  KeyboardAvoidingView,
  PermissionsAndroid,
  Platform,
  ScrollView,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AgentAttachmentSheet, type PickedAgentAttachmentItem } from '../components/AgentAttachmentSheet';
import { AgentApprovalPrompt } from '../components/AgentApprovalPrompt';
import { AgentBackgroundRecoveryNotice } from '../components/AgentBackgroundRecoveryNotice';
import { AgentDeliverableList, AgentDeliverablePreview } from '../components/AgentDeliverableCard';
import { AgentSessionInfoSheet } from '../components/AgentSessionInfoSheet';
import { BuddyPanel, type BuddyTab } from '../components/BuddyPanel';
import { AgentSidebarDrawer, useSidebarGesture } from '../components/AgentSidebarDrawer';
import { BrowserTakeoverCard } from './BrowserScreen';
import { PhoneSeatNotice } from '../components/AgentSessionsSheet';
import { AgentStreamingReply } from '../components/AgentStreamingReply';
import { AgentMessageAttachments } from '../components/AgentMessageAttachments';
import { DataBriefCard } from '../components/DataBriefCard';
import { AgentThreadHistory, QueuedMessageRow } from '../components/AgentThreadMessageRow';
import { makeAgentButlerStyles } from '../components/AgentButlerStyles';
import { BatchProgressCard } from '../components/BatchProgressCard';
import { AgentExecutionTimeline } from '../components/AgentExecutionTimeline';
import { OnboardingFlow, dataNotice } from '../components/OnboardingFlow';
import { OnboardingResumeCard } from '../components/OnboardingResumeCard';
import { mergeCapsuleAttachments } from '../core/capsuleDraft';
import {
  MODEL_CONNECTION_KEY,
  ONBOARDING_KEY,
  ONBOARDING_STATE_KEY,
  completeOnboardingStep,
  connectionRecordFor,
  deferOnboardingStep,
  dismissResumeCard,
  initialOnboardingState,
  migrateOnboarding,
  modelConnectionReady,
  parseModelConnectionRecord,
  parseOnboardingState,
  phoneOperationReady,
  recomputeOnboarding,
  wizardResume,
  wizardStepAfter,
  type ModelConnectionRecord,
  type OnboardingState,
  type Progress,
} from '../core/onboarding';
import { AgentFloatingPip } from '../components/AgentFloatingPip';
import { AgentModelEffortSheet } from '../components/AgentModelEffortSheet';
import { AgentRecoveryCard } from '../components/AgentRecoveryCard';
import { RureaLiveAvatar } from '../components/RureaLiveAvatar';
import { AgentSlashSkillsTray } from '../components/AgentSlashSkillsTray';
import { AgentThinkingAccordion } from '../components/AgentThinkingAccordion';
import { computeGlyphOpticalOffset } from '../rurea/capsuleOptics';
import { AgentWelcomeCanvas } from '../components/AgentWelcomeCanvas';
import { ChatComposer } from '../components/ChatComposer';
import { startCall, supportsCall } from '../rurea/voiceCallStore';
import { TeachRureaSheet } from '../components/TeachRureaSheet';
import { rureaR21, supportsTeachRurea } from '../core/rureaR21';
import { appendVoiceTranscript } from '../core/voiceHold';
import { JumpToBottomFab } from '../components/JumpToBottomFab';
import { MotionPressable as Pressable } from '../components/MotionPressable';
import { ThemedTextInput as TextInput } from '../components/ThemedTextInput';
import { useNav } from '../nav/NavHost';
import { useTheme } from '../design/theme';
import { useReduceMotion } from '../design/useReduceMotion';
import { haptic } from '../design/haptics';
import {
  agentClient,
  type AgentApproval,
  type AgentAttachment,
  type AgentDeliverable,
  type AgentModelProfilesState,
  type AgentModelSettings,
  type AgentSessionsState,
  type AgentSessionSummary,
  type AgentSkill,
  type AgentStorageStatus,
  type AgentThinkingEffort,
  type AgentWebSearchMode,
  type BackgroundDisplayStatus,
  type AgentSnapshot,
  type AgentThreadMessage,
  type AgentQueuedTask,
  type PhoneCapabilities,
  type WelcomeCachePayload,
} from '../core/agent';
import { formatTokenUsage, THINKING_EFFORT_OPTIONS } from '../core/agentR4';
import { subscribeLivePhoneCapabilities } from '../core/agentCapabilities';
import { formatCheckpointSummary, shouldOfferFailoverResume } from '../core/agentR5';
import {
  formatStorageNotice,
  truncateSessionTitle,
} from '../core/agentPersistence';
import { isApprovalAllowDisabled } from '../core/agentApproval';
import {
  classifyAgentFailure,
  extractAgentError,
  formatCrashRecoveryReason,
  formatTimelineEvent,
  hasAccessibilityToolError,
  hasRunSideEffects,
  isBackgroundFailureState,
  isRecoverableInterruptedReason,
  type AgentRecoveryActionId,
} from '../core/agentRecovery';
import { formatModelBadge } from '../core/agentUi';
import {
  framePollIntervalForPip,
  jumpFabOffsetForPip,
  resolveAgentPipViewModel,
  type AgentPipSizeMode,
  type PipCorner,
  type PipRect,
} from '../core/agentPip';
import { useDisplayName } from '../core/useBrand';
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
import { HorizontalGestureYieldProvider } from '../core/horizontalGestureYield';
import { ChatDocumentShelf } from '../components/DocumentViewerHost';
import { workspaceDocument, openDocument } from '../core/useDocumentViewer';

import {
  applySkillToDraft,
  canUseSkillInBuddy,
  commitLatestSkillLoad,
  createSkillLoadCoordinator,
  consumePendingSkillDraft,
  parseSlashSkillQuery,
  visibleSkillsForBuddy,
} from '../core/agentSkills';
import {
  applyStreamEvent,
  isActiveAgentPhase,
  isTerminalAgentPhase,
  resolveStreamingBubble,
} from '../core/agentStream';
import {
  agentScreenPollIntervals,
  reconcileAgentThread,
  sameBackgroundStatus,
  startAgentScreenPoll,
} from '../core/agentScreenRefresh';
import {
  distanceFromBottom,
  NEAR_BOTTOM_PX,
  RETURN_TO_BOTTOM_PX,
  shouldShowJumpToBottom,
} from '../core/scrollFollow';
import {
  computeComposerBottomPadding,
  computeViewportShrinkScrollAction,
  resolveNextNearBottom,
} from '../core/chatKeyboardLift';
import {
  compactModelLabel,
  getModelThinkingSpec,
  normalizeEffortForModel,
} from '../core/modelThinking';
import {
  acknowledgeSharedMessage,
  listSharedMessages,
  subscribeSharedMessages,
} from '../core/shareIntake';

const CONSENT_KEY = 'agent_consent_v1';
const MAX_DRAFT = 4000;
/** 悬浮人物头像的舞台尺寸（dp）：用户草图要求约 76–84dp。 */
const FLOATING_AVATAR_SIZE = 80;
const MAX_STAGED_ATTACHMENTS = 6;
const HANDOFF_PROBLEM_HINTS: Record<string, string> = {
  MOVE_TO_MAIN_UNSUPPORTED: '此系统不支持跨屏搬运：可「暂停副屏去主屏处理」或「重置副屏」。',
  MOVE_TO_MAIN_FAILED: '搬到主屏失败：可重试「我来处理」或「重置副屏」。',
  MOVE_BACK_FAILED: '搬回副屏失败：可重试「处理好了」或点「我自己做完了」。',
  TASK_GONE: '目标任务已不在：可直接继续或重置副屏。',
};
const isAppForeground = () => AppState.currentState === 'active';

interface ButlerActionError {
  code: string | null;
  message: string;
  source: 'read' | 'action';
}

export function AgentButlerScreen({ active = true, voiceCalls = false }: { active?: boolean; voiceCalls?: boolean }) {
  const showDialog = useDialog();
  const tv = useTheme();
  const nav = useNav();
  const openMiniApp = useCallback((app: {id: string; name: string}) => nav.push('MiniAppRunner', {id: app.id, title: app.name}), [nav.push]);
  const scrollToHighlight = useCallback((y: number) => scroll.current?.scrollTo({y: Math.max(0, y - 16), animated: false}), []);
  const displayName = useDisplayName();
  // 「聊天页悬浮人物头像」开关：默认开启，持久化；关闭后把空间还给消息。
  const floatingAvatar = useSyncExternalStore(
    subscribeFloatingAvatar,
    getFloatingAvatarSnapshot,
    getFloatingAvatarSnapshot,
  );
  // 「精简模式」开关：默认关闭，持久化；开启后隐藏思考过程与执行步骤，安全审批与人工接管永不隐藏。
  const compactMode = useSyncExternalStore(
    subscribeCompactMode,
    getCompactModeSnapshot,
    getCompactModeSnapshot,
  );
  const compactVisibility = useMemo(() => resolveChatCompactVisibility(compactMode), [compactMode]);
  useEffect(() => {
    void hydrateFloatingAvatar();
    void hydrateCompactMode();
  }, []);
  const insets = useSafeAreaInsets();
  const reduceMotion = useReduceMotion();
  const windowDims = useWindowDimensions();
  const screenAspectRatio =
    windowDims.width > 0 ? windowDims.height / windowDims.width : undefined;
  const styles = useMemo(() => makeAgentButlerStyles(tv), [tv]);
  const [foreground, setForeground] = useState(isAppForeground);
  const visible = active && foreground;
  const selectedThread = useRef<string | null>(null);
  const [snapshot, storeSnapshot] = useState<AgentSnapshot | null>(null);
  const setSnapshot = useCallback((update: React.SetStateAction<AgentSnapshot | null>) => {
    storeSnapshot(previous => {
      const next = typeof update === 'function' ? update(previous) : update;
      return next?.threadId && selectedThread.current && next.threadId !== selectedThread.current ? previous : next;
    });
  }, []);
  const [settings, setSettings] = useState<AgentModelSettings | null>(null);
  const [profilesState, setProfilesState] = useState<AgentModelProfilesState | null>(null);
  const [modelSheetOpen, setModelSheetOpen] = useState(false);
  const [modelSheetBusy, setModelSheetBusy] = useState(false);
  const [modelSheetError, setModelSheetError] = useState<string | null>(null);
  const [compacting, setCompacting] = useState(false);
  const [failoverRunId, setFailoverRunId] = useState<string | null>(null);
  const [phone, setPhone] = useState<PhoneCapabilities | null>(null);
  const [thread, setThread] = useState<AgentThreadMessage[]>([]);
  const [searchWindow, setSearchWindow] = useState<{anchor: string; rows: AgentThreadMessage[]} | null>(null);
  const [previewDeliverable, setPreviewDeliverable] = useState<AgentDeliverable | null>(null);
  // R26.3 悬浮文档查看器 + 小书架（跨对话共用）
  /** 产出卡预览：记下点击位置并入架（同一文档只入架一次）。 */
  const previewDeliverableFromTap = useCallback((deliverable: AgentDeliverable) => {
    if ((deliverable.kind === 'pptx' && !deliverable.pageCount) || deliverable.kind === 'pdf') {
      setPreviewDeliverable(deliverable);
      return;
    }
    // 其余内置可看的文档统一走 App 根部的悬浮光晕查看器 + 小书架宿主。
    openDocument(workspaceDocument(deliverable.name, deliverable.relativePath));
  }, []);
  const [sessionsState, setSessionsState] = useState<AgentSessionsState | null>(null);
  const [buddyPanel, setBuddyPanel] = useState<{session: AgentSessionSummary | null; creating?: boolean; tab: BuddyTab} | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sessionInfoOpen, setSessionInfoOpen] = useState(false);
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null);
  const [renameTitle, setRenameTitle] = useState('');
  const [titleEditing, setTitleEditing] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [kbHeight, setKbHeight] = useState(0);
  const [welcomeCache, setWelcomeCache] = useState<WelcomeCachePayload | null>(null);
  const welcomeReadId = useRef(0);
  const [sessionBusy, setSessionBusy] = useState(false);
  const [storageStatus, setStorageStatus] = useState<AgentStorageStatus | null>(null);
  const [skills, setSkills] = useState<AgentSkill[]>([]);
  const skillLoadCoordinator = useRef(createSkillLoadCoordinator()).current;
  const [slashTrayOpen, setSlashTrayOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [teachOpen, setTeachOpen] = useState(false);
  const [composerFocus, setComposerFocus] = useState<number>();
  const [overlayAttention, setOverlayAttention] = useState(false);
  const overlayIntake = useRef(false);
  const [stagedAttachments, setStagedAttachments] = useState<AgentAttachment[]>([]);
  const composers = useRef(new Map<string, { text: string; files: AgentAttachment[] }>());
  const acceptStaged = useCallback((origin: string | null, items: AgentAttachment[]) => {
    if (origin && selectedThread.current !== origin) {
      const saved = composers.current.get(origin) ?? { text: '', files: [] };
      composers.current.set(origin, { ...saved, files: [...saved.files, ...items].slice(0, MAX_STAGED_ATTACHMENTS) });
    } else {
      setStagedAttachments(prev => [...prev, ...items].slice(0, MAX_STAGED_ATTACHMENTS));
    }
  }, []);
  const [stagingBusy, setStagingBusy] = useState(false);
  const [attachSheetOpen, setAttachSheetOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [consent, setConsent] = useState<boolean | null>(null);
  const [onboardingState, setOnboardingState] = useState<OnboardingState | null>(null);
  const [modelConnection, setModelConnection] = useState<ModelConnectionRecord | null>(null);
  const [connectionLoaded, setConnectionLoaded] = useState(false);
  const modelProbeInFlight = useRef(false);
  const [actionError, setActionError] = useState<ButlerActionError | null>(null);
  const [dismissedRunKey, setDismissedRunKey] = useState<string | null>(null);
  const [dismissedBgState, setDismissedBgState] = useState<string | null>(null);
  const [background, setBackground] = useState<BackgroundDisplayStatus | null>(null);
  const [backgroundFrame, setBackgroundFrame] = useState<string | null>(null);
  const [backgroundBusy, setBackgroundBusy] = useState(false);
  const [autoStartEnabled, setAutoStartEnabled] = useState(false);
  const [pipMode, setPipMode] = useState<AgentPipSizeMode>('compact');
  const [pipCorner, setPipCorner] = useState<PipCorner>('bottomEnd');
  const [pipAudio, setPipAudio] = useState<{ supported: boolean; muted: boolean }>({ supported: false, muted: false });
  const [pipRect, setPipRect] = useState<PipRect | null>(null);
  const pipCornerStorageKey = 'rurea.pipCorner.v2';
  useEffect(() => {
    AsyncStorage.getItem(pipCornerStorageKey)
      .then((raw) => {
        if (raw === 'topStart' || raw === 'topEnd' || raw === 'bottomStart' || raw === 'bottomEnd') {
          setPipCorner(raw);
        }
      })
      .catch(() => undefined);
  }, []);
  const changePipCorner = useCallback((next: PipCorner) => {
    setPipCorner(next);
    AsyncStorage.setItem(pipCornerStorageKey, next).catch(() => undefined);
  }, []);
  const changePipRect = useCallback((next: PipRect) => {
    setPipRect(next);
  }, []);
  const previousApproval = useRef<string | null>(null);
  const previousPhase = useRef<string | null>(null);
  useEffect(() => {
    const approvalId = snapshot?.pendingApproval?.callId ?? null;
    if (approvalId && approvalId !== previousApproval.current) haptic('confirm');
    if (snapshot?.phase === 'completed' && previousPhase.current !== 'completed') haptic('confirm');
    previousApproval.current = approvalId;
    previousPhase.current = snapshot?.phase ?? null;
  }, [snapshot?.pendingApproval?.callId, snapshot?.phase]);
  const prevBgConnectedRef = useRef(false);
  const snapshotReadId = useRef(0);
  const threadReadId = useRef(0);
  const backgroundReadId = useRef(0);
  const [showJumpFab, setShowJumpFab] = useState(false);
  const [hasNewBelow, setHasNewBelow] = useState(false);
  const [chatBounds, setChatBounds] = useState<{width: number; height: number} | null>(null);
  const [rootBounds, setRootBounds] = useState<{width: number; height: number} | null>(null);
  const [topBarHeight, setTopBarHeight] = useState(64);
  const [floatingAvatarHeight, setFloatingAvatarHeight] = useState(0);
  const [composerHeight, setComposerHeight] = useState(112);
  const attentionCardY = useRef({ approval: 0, handoff: 0 });
  const scroll = useRef<ScrollView>(null);
  const nearBottomRef = useRef(true);
  const scrollOffsetRef = useRef(0);
  const scrollContentHeightRef = useRef(0);
  const scrollViewportHeightRef = useRef(0);
  const userDraggingRef = useRef(false);
  const userMomentumRef = useRef(false);
  const kbLiftTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const phaseRef = useRef<AgentSnapshot['phase']>('idle');
  const autoStartRef = useRef(false);
  const errorSource = useRef<'read' | 'action' | null>(null);
  const deciding = useRef(false);
  const shareIntakeBusy = useRef(false);

  const reportError = useCallback((source: 'read' | 'action', failure: unknown) => {
    const parsed = extractAgentError(failure);
    errorSource.current = source;
    setActionError({ code: parsed.code, message: parsed.message, source });
  }, []);

  const clearError = useCallback(() => {
    errorSource.current = null;
    setActionError(null);
  }, []);

  const refresh = useCallback(async () => {
    const readId = ++snapshotReadId.current;
    try {
      const next = await agentClient.snapshot();
      if (readId !== snapshotReadId.current) return;
      setSnapshot(next);
      if (errorSource.current === 'read') {
        clearError();
      }
    } catch (failure) {
      if (readId === snapshotReadId.current) reportError('read', failure);
    }
  }, [clearError, reportError]);

  const refreshSettings = useCallback(async () => {
    try {
      const [cfg, prof] = await Promise.all([
        agentClient.getModelSettings(),
        agentClient.listModelProfiles().catch(() => null),
      ]);
      setSettings(cfg);
      if (prof) setProfilesState(prof);
    } catch (failure) {
      reportError('read', failure);
    }
  }, [reportError]);

  const checkPendingSkillLaunch = useCallback(async () => {
    try {
      const launch = await agentClient.consumePendingSkillLaunch();
      if (launch?.prompt) {
        setDraft(launch.prompt);
        setSlashTrayOpen(false);
      }
    } catch {
      // Optional deep-link launch payload when notification opens the app.
    }
  }, []);

  const selectQuickEffort = useCallback(async (effort: AgentThinkingEffort) => {
    setModelSheetBusy(true);
    setModelSheetError(null);
    try {
      const next = await agentClient.setThinkingEffort(effort);
      setProfilesState(next);
      setSettings((prev) => (prev ? { ...prev, thinkingEffort: effort } : prev));
    } catch (failure) {
      setModelSheetError(String((failure as Error)?.message ?? failure));
    } finally {
      setModelSheetBusy(false);
    }
  }, []);

  const selectQuickWebSearchMode = useCallback(async (mode: AgentWebSearchMode) => {
    setModelSheetBusy(true);
    setModelSheetError(null);
    try {
      const next = await agentClient.setWebSearchMode(mode);
      setProfilesState(next);
      setSettings((prev) => (prev ? { ...prev, webSearchMode: mode } : prev));
    } catch (failure) {
      setModelSheetError(String((failure as Error)?.message ?? failure));
    } finally {
      setModelSheetBusy(false);
    }
  }, []);

  const refreshPhone = useCallback(async () => {
    try {
      setPhone(await agentClient.getPhoneCapabilities());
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
      // The live status remains usable even if the thread read fails.
    }
  }, []);

  const sessionsReadId = useRef(0);
  const liveComposer = useRef({text: draft, files: stagedAttachments});
  liveComposer.current = {text: draft, files: stagedAttachments};
  const showSession = useCallback((next: AgentSessionsState) => {
    ++sessionsReadId.current;
    if (selectedThread.current && selectedThread.current !== next.activeSessionId) {
      ++snapshotReadId.current;
      ++threadReadId.current;
      composers.current.set(selectedThread.current, liveComposer.current);
      const saved = composers.current.get(next.activeSessionId) ?? {text: '', files: []};
      liveComposer.current = saved;
      setDraft(saved.text);
      setStagedAttachments(saved.files);
      setThread([]);
      setSearchWindow(null);
      storeSnapshot(null);
      setSlashTrayOpen(false);
      setOverlayAttention(false);
    }
    selectedThread.current = next.activeSessionId;
    setSessionsState(next);
  }, []);

  const refreshSessions = useCallback(async () => {
    const request = ++sessionsReadId.current;
    try {
      const next = await agentClient.sessions();
      if (request !== sessionsReadId.current) return;
      const switched = selectedThread.current !== null && selectedThread.current !== next.activeSessionId;
      showSession(next);
      if (switched) await Promise.all([refreshThread(), refresh()]);
    } catch {
      // Session list stays optional when native bridge is unavailable.
    }
  }, [showSession, refreshThread, refresh]);

  useEffect(() => {
    if (!visible || !sidebarOpen) return;
    return startAgentScreenPoll(refreshSessions, 650, isAppForeground);
  }, [visible, sidebarOpen, refreshSessions]);

  const refreshStorage = useCallback(async () => {
    try {
      setStorageStatus(await agentClient.storageStatus());
    } catch {
      // Optional storage migration status.
    }
  }, []);

  const updateBackground = useCallback((next: BackgroundDisplayStatus) => {
    setBackground((previous) => sameBackgroundStatus(previous, next) ? previous : next);
  }, []);

  const refreshBackground = useCallback(async () => {
    const readId = ++backgroundReadId.current;
    try {
      const next = await agentClient.backgroundStatus();
      if (readId === backgroundReadId.current) updateBackground(next);
    } catch {
      // The experiment screen reports the detailed Shizuku/display error.
    }
  }, [updateBackground]);

  const refreshSkills = useCallback(async () => {
    try {
      await commitLatestSkillLoad(
        skillLoadCoordinator,
        async () => {
          const state = await agentClient.sessions();
          const active = state.sessions.find((session) => session.id === state.activeSessionId);
          return agentClient.listSkillsForBuddy(active?.buddyId ?? null);
        },
        setSkills,
      );
    } catch {
      // Optional slash skills list when native bridge is unavailable.
    }
  }, [skillLoadCoordinator]);

  const ensureAutoStart = useCallback(async () => {
    if (autoStartRef.current) return;
    autoStartRef.current = true;
    try {
      const setting = await agentClient.getBackgroundAutoStart();
      setAutoStartEnabled(setting.enabled);
    } catch {
      // On-demand preference read is best effort; virtual display wakes lazily when needed.
    }
  }, []);

  const persistOnboarding = useCallback((next: OnboardingState) => {
    setOnboardingState(next);
    void AsyncStorage.setItem(ONBOARDING_STATE_KEY, JSON.stringify(next)).catch(() => undefined);
  }, []);

  const verifyModelConnection = useCallback(async () => {
    if (modelProbeInFlight.current) return;
    modelProbeInFlight.current = true;
    try {
      const [cfg, connRaw] = await Promise.all([
        agentClient.getModelSettings().catch(() => null),
        AsyncStorage.getItem(MODEL_CONNECTION_KEY).catch(() => null),
      ]);
      if (cfg) setSettings(cfg);
      const record = parseModelConnectionRecord(connRaw);
      setModelConnection(record);
      setConnectionLoaded(true);
      if (!cfg?.hasKey || !cfg.model || modelConnectionReady(record, cfg)) return;
      const result = await agentClient
        .testModelConnection(cfg.protocol, cfg.baseUrl, cfg.model, null)
        .catch(() => ({ ok: false, latencyMs: 0, errorCode: 'probe-error', message: '模型连接暂时不可用' }));
      const next = connectionRecordFor(result, { profileId: cfg.activeProfileId ?? null, model: cfg.model, baseUrl: cfg.baseUrl }, Date.now());
      await AsyncStorage.setItem(MODEL_CONNECTION_KEY, JSON.stringify(next)).catch(() => undefined);
      setModelConnection(next);
    } finally {
      modelProbeInFlight.current = false;
    }
  }, []);

  useEffect(() => {
    let live = true;
    void Promise.all([
      AsyncStorage.getItem(CONSENT_KEY).catch(() => null),
      AsyncStorage.getItem(ONBOARDING_KEY).catch(() => null),
      AsyncStorage.getItem(ONBOARDING_STATE_KEY).catch(() => null),
      AsyncStorage.getItem(MODEL_CONNECTION_KEY).catch(() => null),
      agentClient.getModelSettings().catch(() => null),
      agentClient.getPhoneCapabilities().catch(() => null),
      agentClient.backgroundStatus().catch(() => null),
    ]).then(([agreed, saved, stateRaw, connRaw, cfg, caps, bg]) => {
      if (!live) return;
      const consentNow = agreed === '1';
      setConsent(consentNow);
      if (cfg) setSettings(cfg);
      if (caps) setPhone(caps);
      if (bg) setBackground(bg);
      const record = parseModelConnectionRecord(connRaw);
      setModelConnection(record);
      setConnectionLoaded(true);
      const facts = {
        consent: consentNow,
        modelVerified: modelConnectionReady(record, cfg),
        phoneReady: phoneOperationReady(caps, bg),
      };
      const parsed = parseOnboardingState(stateRaw);
      const base = parsed ?? migrateOnboarding(saved, { ...facts, modelConfigured: Boolean(cfg?.hasKey && cfg.model) });
      const next = recomputeOnboarding(base, facts);
      setOnboardingState(next);
      void AsyncStorage.setItem(ONBOARDING_STATE_KEY, JSON.stringify(next)).catch(() => undefined);
      setProgress(wizardResume(next));
      if (cfg?.hasKey && cfg.model && !modelConnectionReady(record, cfg)) void verifyModelConnection();
    });
    return () => { live = false; };
  }, [verifyModelConnection]);

  const onboardingFacts = useMemo(() => ({
    consent: consent === true,
    modelVerified: modelConnectionReady(modelConnection, settings),
    phoneReady: phoneOperationReady(phone, background),
  }), [consent, modelConnection, settings, phone, background]);
  const onboardingFactsReady = consent !== null && settings !== null && phone !== null && background !== null && connectionLoaded;

  useEffect(() => {
    if (!onboardingFactsReady) return;
    setOnboardingState((prev) => {
      if (!prev) return prev;
      const next = recomputeOnboarding(prev, onboardingFacts);
      if (JSON.stringify(next) === JSON.stringify(prev)) return prev;
      void AsyncStorage.setItem(ONBOARDING_STATE_KEY, JSON.stringify(next)).catch(() => undefined);
      return next;
    });
  }, [onboardingFactsReady, onboardingFacts]);

  useEffect(() => {
    phaseRef.current = snapshot?.phase ?? 'idle';
  }, [snapshot?.phase]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      setForeground(state === 'active');
      if (state === 'active') {
        void refreshSettings();
        void refreshPhone();
        void refreshBackground();
        void verifyModelConnection();
      }
    });
    setForeground(isAppForeground());
    return () => sub.remove();
  }, [refreshSettings, refreshPhone, refreshBackground, verifyModelConnection]);

  useEffect(() => {
    if (!visible) return;
    let stopped = false;
    const unsubscribeStream = agentClient.subscribeStream((event) => {
      if (stopped || !isAppForeground()) return;
      if (event.threadId && selectedThread.current && event.threadId !== selectedThread.current) {
        if (event.threadChanged || event.phase === 'waiting_user' || isTerminalAgentPhase(event.phase)) void refreshSessions();
        return;
      }
      setSnapshot((prev) => applyStreamEvent(prev, event));
      if (event.threadChanged) {
        void refreshThread();
        void refresh();
        void refreshSessions();
      } else if (isTerminalAgentPhase(event.phase)) {
        void refresh();
      }
    });
    const unsubscribeCapabilities = subscribeLivePhoneCapabilities({
      onUpdate: (cap) => {
        if (!stopped) setPhone(cap);
      },
    });
    void refresh();
    void refreshSettings();
    void refreshThread();
    void refreshSessions();
    void refreshStorage();
    void refreshBackground();
    void checkPendingSkillLaunch();
    void ensureAutoStart();
    return () => {
      stopped = true;
      unsubscribeCapabilities();
      unsubscribeStream();
      autoStartRef.current = false;
    };
  }, [visible, checkPendingSkillLaunch, refresh, refreshSettings, refreshThread, refreshSessions, refreshStorage, refreshBackground, refreshSkills, ensureAutoStart]);

  useEffect(() => {
    if (!active) return;
    let stopped = false;
    const absorbShareInbox = async () => {
      if (stopped || !isAppForeground() || shareIntakeBusy.current) return;
      shareIntakeBusy.current = true;
      try {
        const pendingShares = await listSharedMessages();
        for (const msg of pendingShares) {
          if (stopped) break;
          if (msg.text && msg.text.trim()) {
            setDraft((prev) => (prev ? `${prev}\n${msg.text.trim()}` : msg.text.trim()).slice(0, MAX_DRAFT));
          }
          const shareFiles = [...msg.files, ...(msg.textFile ? [msg.textFile] : [])].slice(
            0,
            MAX_STAGED_ATTACHMENTS,
          );
          if (shareFiles.length > 0) {
            setStagingBusy(true);
            try {
              const origin = selectedThread.current;
              const staged = await agentClient.stageAttachments(
                shareFiles.map((f) => ({
                  uri: f.uri,
                  name: f.name,
                  size: f.size,
                  mime: f.mime,
                  kind: f.kind,
                })),
              );
              if (!stopped && staged.length > 0) {
                acceptStaged(origin, staged);
              }
            } finally {
              if (!stopped) setStagingBusy(false);
            }
          }
          await acknowledgeSharedMessage(msg.id).catch(() => undefined);
        }
      } catch {
        // Optional Android system Share intake.
      } finally {
        shareIntakeBusy.current = false;
      }
    };
    const unsubscribeShare = subscribeSharedMessages(() => {
      void absorbShareInbox();
    });
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void absorbShareInbox();
    });
    void absorbShareInbox();
    const pendingSkill = consumePendingSkillDraft();
    if (pendingSkill) {
      setDraft(pendingSkill);
      setSlashTrayOpen(false);
    }
    return () => {
      stopped = true;
      unsubscribeShare();
      sub.remove();
    };
  }, [active]);

  useEffect(() => {
    if (!visible) return;
    if (snapshot?.runId) void refreshThread();
    if (isTerminalAgentPhase(snapshot?.phase ?? 'idle')) {
      void refreshSessions();
      void refreshBackground();
    }
  }, [visible, snapshot?.runId, snapshot?.phase, refreshThread, refreshSessions, refreshBackground]);

  useEffect(() => { if (consent) rureaR21.confirmOverlayDataNotice(); }, [consent]);

  const agreeConsent = useCallback(() => {
    setConsent(true);
    void AsyncStorage.setItem(CONSENT_KEY, '1').catch(() => undefined);
  }, []);

  const advanceOnboardingAction = useCallback(async (defer = false, chatOnly = false) => {
    if (!progress || progress === 'done') return;
    const step = progress;
    const base = onboardingState ?? initialOnboardingState();
    if (!defer && step === 'welcome') agreeConsent();
    if (!defer && step === 'model') {
      const [connRaw, cfg] = await Promise.all([
        AsyncStorage.getItem(MODEL_CONNECTION_KEY).catch(() => null),
        agentClient.getModelSettings().catch(() => null),
      ]);
      setModelConnection(parseModelConnectionRecord(connRaw));
      setConnectionLoaded(true);
      if (cfg) setSettings(cfg);
    }
    const next = defer ? deferOnboardingStep(base, step, chatOnly) : completeOnboardingStep(base, step);
    persistOnboarding(next);
    if (defer) {
      setProgress('done');
      return;
    }
    if (step === 'model') void refreshSettings();
    if (step === 'phone') { void refreshPhone(); void refreshBackground(); }
    setProgress(wizardStepAfter(next, step));
  }, [progress, onboardingState, agreeConsent, persistOnboarding, refreshSettings, refreshPhone, refreshBackground]);

  const slashQuery = useMemo(() => parseSlashSkillQuery(draft), [draft]);
  const showSlashTray = slashTrayOpen || slashQuery !== null;

  const handleDraftChange = useCallback((next: string) => {
    setDraft(next);
    if (!next.startsWith('/')) {
      setSlashTrayOpen(false);
    }
  }, []);

  const handleSelectSkill = useCallback(async (skill: AgentSkill) => {
    const threadId = selectedThread.current;
    if (!threadId) {
      await refreshSessions();
      void refreshSkills();
      return;
    }
    try {
      const state = await agentClient.sessions();
      if (state.activeSessionId !== threadId || selectedThread.current !== threadId) {
        void refreshSkills();
        return;
      }
      const active = state.sessions.find((session) => session.id === state.activeSessionId);
      const buddyId = active?.buddyId ?? null;
      const visible = await agentClient.listSkillsForBuddy(buddyId);
      if (state.activeSessionId !== threadId || selectedThread.current !== threadId) {
        void refreshSkills();
        return;
      }
      const currentSkill = visible.find((row) => row.id === skill.id);
      if (!currentSkill || !canUseSkillInBuddy(currentSkill, buddyId)) {
        void refreshSkills();
        reportError('action', new Error('此技能未启用，或当前对话不可见'));
        return;
      }
      const nextDraft = applySkillToDraft(currentSkill, liveComposer.current.text);
      const nextComposer = {...liveComposer.current, text: nextDraft};
      liveComposer.current = nextComposer;
      if (threadId) composers.current.set(threadId, nextComposer);
      setDraft(nextDraft);
      setSlashTrayOpen(false);
    } catch (failure) {
      reportError('action', failure);
    }
  }, [refreshSessions, refreshSkills, reportError]);

  const stagePickedItems = useCallback(
    async (items: PickedAgentAttachmentItem[]) => {
      if (items.length === 0) return;
      const room = MAX_STAGED_ATTACHMENTS - stagedAttachments.length;
      if (room <= 0) {
        reportError('action', new Error(`单条消息最多添加 ${MAX_STAGED_ATTACHMENTS} 个附件`));
        return;
      }
      const batch = items.slice(0, room);
      if (items.length > room) {
        reportError('action', new Error(`已截取前 ${room} 个附件（单次上限 ${MAX_STAGED_ATTACHMENTS} 个）`));
      } else {
        clearError();
      }
      setStagingBusy(true);
      try {
        const origin = selectedThread.current;
        const staged = await agentClient.stageAttachments(batch);
        acceptStaged(origin, staged);
      } catch (failure) {
        reportError('action', failure);
      } finally {
        setStagingBusy(false);
      }
    },
    [clearError, reportError, stagedAttachments.length],
  );

  const handleRemoveAttachment = useCallback((id: string) => {
    setStagedAttachments((prev) => prev.filter((item) => item.id !== id));
    void agentClient.removeStagedAttachment(id).catch(() => undefined);
  }, []);

  const submitGoal = useCallback(
    (rawGoal: string, clearMatchingDraft: boolean, attachmentsToSend: readonly AgentAttachment[] = []) => {
      const text = rawGoal.trim();
      if ((!text && attachmentsToSend.length === 0) || busy || stagingBusy) return;
      if (storageStatus?.downgradeBlocked) {
        reportError('action', new Error('STORAGE_DOWNGRADE_BLOCKED'));
        return;
      }
      if (!consent) {
        showDialog('发送前，请确认数据说明', dataNotice, [{ text: '稍后', style: 'cancel' }, { text: '同意', onPress: agreeConsent }]);
        return;
      }
      if (!settings?.hasKey || !settings.model) {
        nav.push('AgentSettings', { page: 'model' });
        return;
      }
      nearBottomRef.current = true;
      setHasNewBelow(false);
      setShowJumpFab(false);
      setBusy(true);
      clearError();
      void (async () => {
        try {
          const origin = selectedThread.current;
          const nextSnapshot = origin ? await agentClient.startInThread(origin, text, attachmentsToSend) :
            attachmentsToSend.length > 0
              ? await agentClient.startCloudWithAttachments(text, attachmentsToSend)
              : await agentClient.startCloud(text);
          if (nextSnapshot.threadId && selectedThread.current !== nextSnapshot.threadId) return;
          setSnapshot(nextSnapshot);
          if (clearMatchingDraft) {
            setDraft((current) => (current.trim() === text ? '' : current));
            if (attachmentsToSend.length > 0) {
              const sentIds = new Set(attachmentsToSend.map((a) => a.id));
              setStagedAttachments((prev) => prev.filter((a) => !sentIds.has(a.id)));
            }
          }
          await refreshThread();
          await refreshSessions();
        } catch (failure) {
          reportError('action', failure);
        } finally {
          setBusy(false);
        }
      })();
    },
    [
      showDialog,
      busy,
      clearError,
      consent,
      agreeConsent,
      nav,
      refreshSessions,
      refreshThread,
      reportError,
      settings?.hasKey,
      settings?.model,
      stagingBusy,
      storageStatus?.downgradeBlocked,
    ],
  );

  const send = useCallback(() => {
    setSlashTrayOpen(false);
    submitGoal(draft, true, stagedAttachments);
  }, [draft, stagedAttachments, submitGoal]);

  const queueActionBusy = useRef(false);
  const actOnQueue = async (origin: string, task: AgentQueuedTask, action: 'edit' | 'steer') => {
    if (queueActionBusy.current || selectedThread.current !== origin) return;
    const current = liveComposer.current;
    if (action === 'edit' && ([current.text, task.goal].filter(Boolean).join('\n').length > MAX_DRAFT ||
        mergeCapsuleAttachments(current.files, task.attachments ?? []).length > MAX_STAGED_ATTACHMENTS)) {
      showDialog('草稿空间不足', '请先发送或缩短当前草稿，再修改这条排队消息。');
      return;
    }
    queueActionBusy.current = true;
    try {
      const next = action === 'edit' ? await agentClient.editQueuedMessage(origin, task.id) :
        await agentClient.promoteQueuedToSteer(origin, task.id);
      if (selectedThread.current === origin) {
        ++snapshotReadId.current;
        setSnapshot(next);
      }
      if (next.withdrawn) {
        const visibleHere = selectedThread.current === origin;
        const prior = visibleHere ? liveComposer.current : composers.current.get(origin);
        const restored = {
          text: [prior?.text, next.withdrawn.goal].filter(Boolean).join('\n'),
          files: mergeCapsuleAttachments(prior?.files ?? [], next.withdrawn.attachments ?? []),
        };
        if (visibleHere) {
          liveComposer.current = restored;
          setDraft(restored.text);
          setStagedAttachments(restored.files);
          setComposerFocus(value => (value ?? 0) + 1);
        } else {
          composers.current.set(origin, restored);
        }
      }
    } catch (failure) {
      if (selectedThread.current !== origin) return;
      const code = extractAgentError(failure).code;
      if (code === 'QUEUE_ALREADY_CONSUMED') {
        showDialog(action === 'edit' ? '已开始处理，无法修改' : '已开始处理，无法插话', '这条消息已由当前对话接手。');
      } else if (code === 'STEER_UNAVAILABLE') {
        showDialog('当前轮无法接收插话', '这条消息会按原顺序处理。');
      } else {
        reportError('action', failure);
      }
      void refresh();
    } finally {
      queueActionBusy.current = false;
    }
  };

  const voiceResult = useCallback((text: string, sendNow: boolean) => {
    if (!isAppForeground()) return;
    const merged = appendVoiceTranscript(draft, text, MAX_DRAFT);
    if (merged === draft) {
      reportError('action', new Error('草稿字数已满，请删减后再试'));
      return;
    }
    handleDraftChange(merged);
    if (sendNow) submitGoal(merged, true, stagedAttachments);
  }, [draft, handleDraftChange, reportError, stagedAttachments, submitGoal]);

  const openVoiceCall = () => {
    if (!voiceCalls || !supportsCall) { reportError('action', new Error('当前版本不支持语音对讲')); return; }
    const open = () => { nav.push('VoiceCall'); void startCall(); };
    if (consent) open();
    else showDialog('语音通话数据说明', dataNotice, [{text: '稍后', style: 'cancel'},
      {text: '同意', onPress: () => { agreeConsent(); open(); }}]);
  };

  const handleOverlay = useRef<() => Promise<void>>(async () => {});
  handleOverlay.current = async () => {
    if (!isAppForeground() || overlayIntake.current) return;
    overlayIntake.current = true;
    try {
      const next = await rureaR21.takeOverlayAction(MAX_STAGED_ATTACHMENTS - stagedAttachments.length, MAX_DRAFT - draft.length - (draft ? 1 : 0));
      if (!next) return;
      if (!active) nav.popToRoot();
      if (next.route === 'teach') setTeachOpen(true);
      else if (next.route === 'people') nav.push('PeopleContext');
      else if (next.route === 'attention') setOverlayAttention(true);
      else if (next.route === 'mini_apps') nav.push('MiniApps');
      else if (next.route === 'arc_voice') openVoiceCall();
      else if (next.route === 'voice_settings') nav.push('SpeechSettings');
      else if (next.route === 'voice_permission') {
        if (Platform.OS === 'android') {
          void PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO).catch(() => undefined);
        }
        setComposerFocus(value => (value ?? 0) + 1);
      }
      else if (next.route === 'voice_draft' || next.route === 'voice_send') voiceResult(next.text, next.route === 'voice_send');
      else if (next.route === 'compose') setComposerFocus(value => (value ?? 0) + 1);
      else if (next.route === 'assistant') {
        if (next.text) handleDraftChange(appendVoiceTranscript(draft, '当前页面摘要\n' + next.text, MAX_DRAFT));
        else showDialog('页面内容未带入', '当前页面受保护、系统未提供内容，或草稿空间已满。你可以直接输入想问的问题。');
        setComposerFocus(value => (value ?? 0) + 1);
      } else if (next.route === 'tray_draft') {
        if (selectedThread.current !== next.sessionId) {
          const saved = composers.current.get(next.sessionId) ?? {text: '', files: []};
          composers.current.set(next.sessionId, {text: next.text ? appendVoiceTranscript(saved.text, next.text, MAX_DRAFT) : saved.text,
            files: mergeCapsuleAttachments(saved.files, next.attachments)});
          return;
        }
        setStagedAttachments(previous => mergeCapsuleAttachments(previous, next.attachments));
        if (next.text) setDraft(previous => appendVoiceTranscript(previous, next.text ?? '', MAX_DRAFT));
        setComposerFocus(value => (value ?? 0) + 1);
      }
    } catch (failure) { reportError('action', failure); }
    finally { overlayIntake.current = false; }
  };

  useEffect(() => {
    if (foreground) void handleOverlay.current();
    const listener = DeviceEventEmitter.addListener('rureaOverlayAction', () => { void handleOverlay.current(); });
    return () => listener.remove();
  }, [foreground]);

  useEffect(() => {
    if (!overlayAttention || !visible || !(snapshot?.pendingApproval || snapshot?.pendingHandoff)) return;
    nearBottomRef.current = false;
    const timer = setTimeout(() => {
      scroll.current?.scrollTo({ y: attentionCardY.current[snapshot.pendingApproval ? 'approval' : 'handoff'], animated: !reduceMotion });
      setOverlayAttention(false);
    }, 180);
    return () => clearTimeout(timer);
  }, [overlayAttention, reduceMotion, snapshot?.pendingApproval, snapshot?.pendingHandoff, visible]);

  const stop = useCallback(() => {
    if (busy || phaseRef.current === 'stopping') return;
    setBusy(true);
    clearError();
    void (async () => {
      try {
        setSnapshot(await agentClient.stop(snapshot));
        await refreshThread();
      } catch (failure) {
        reportError('action', failure);
      } finally {
        setBusy(false);
      }
    })();
  }, [busy, clearError, refreshThread, reportError, snapshot]);

  const decide = useCallback(async (pending: AgentApproval, allow: boolean) => {
    if (deciding.current || (allow && isApprovalAllowDisabled(pending, Date.now()))) return;
    deciding.current = true;
    setBusy(true);
    clearError();
    try {
      setSnapshot(await agentClient.decide(pending.callId, pending.digest, allow, snapshot));
    } catch (failure) {
      reportError('action', failure);
    } finally {
      deciding.current = false;
      setBusy(false);
    }
  }, [clearError, reportError, snapshot]);

  const resumeHandoff = useCallback(async () => {
    setBusy(true);
    clearError();
    try {
      setSnapshot(await agentClient.resumeHandoff(snapshot));
      await refreshThread();
    } catch (failure) {
      reportError('action', failure);
    } finally {
      setBusy(false);
    }
  }, [clearError, refreshThread, reportError, snapshot]);

  const handoffAction = useCallback(
    async (action: 'takeOver' | 'handBack' | 'finishedMyself' | 'skip' | 'resetDisplay' | 'pauseToMain') => {
      setBusy(true);
      clearError();
      try {
        const next =
          action === 'takeOver'
            ? await agentClient.handoffTakeOver(snapshot)
            : action === 'handBack'
              ? await agentClient.handoffHandBack(snapshot)
              : action === 'finishedMyself'
                ? await agentClient.handoffFinishedMyself(snapshot)
                : action === 'skip'
                  ? await agentClient.handoffSkip(snapshot)
                  : action === 'resetDisplay'
                    ? await agentClient.handoffResetDisplay(snapshot)
                    : await agentClient.handoffPauseToMain(snapshot);
        setSnapshot(next);
        await refreshThread();
      } catch (failure) {
        reportError('action', failure);
      } finally {
        setBusy(false);
      }
    },
    [clearError, refreshThread, reportError, snapshot],
  );

  const dismissRecovery = useCallback(async () => {
    setBusy(true);
    clearError();
    try {
      setSnapshot(await agentClient.dismissRecovery());
    } catch (failure) {
      reportError('action', failure);
    } finally {
      setBusy(false);
    }
  }, [clearError, reportError]);

  const resumeFromCheckpoint = useCallback(
    async (runId: string) => {
      setBusy(true);
      clearError();
      try {
        setSnapshot(await agentClient.resumeRun(runId));
        await Promise.all([refreshThread(), refreshSessions()]);
      } catch (failure) {
        reportError('action', failure);
      } finally {
        setBusy(false);
      }
    },
    [clearError, refreshSessions, refreshThread, reportError],
  );

  const confirmDeleteMessage = useCallback(
    (index: number, message: AgentThreadMessage) => {
      const origin = selectedThread.current;
      if (!origin) return;
      showDialog(
        '删除这条消息？',
        '仅从当前对话移除这一条记录与后续模型上下文，不影响其他消息与任务历史。',
        [
          { text: '取消', style: 'cancel' },
          {
            text: '删除',
            style: 'destructive',
            onPress: () => {
              void (async () => {
                clearError();
                try {
                  const next = await agentClient.deleteThreadMessage(index, message.role, message.at, origin);
                  if (selectedThread.current === origin) setThread(next);
                  haptic('tick');
                  await Promise.all([refresh(), refreshSessions()]);
                } catch (failure) {
                  reportError('action', failure);
                }
              })();
            },
          },
        ],
      );
    },
    [showDialog, clearError, refresh, refreshSessions, reportError],
  );

  const clearThread = useCallback(() => {
    setSessionInfoOpen(false);
    setSidebarOpen(false);
    showDialog('清空当前对话？', '当前会话消息与后续模型上下文会清空，任务历史与其它会话会保留。', [
      { text: '取消', style: 'cancel' },
      {
        text: '清空',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            clearError();
            try {
              setSnapshot(await agentClient.clearThread());
              await refreshThread();
              await refreshSessions();
            } catch (failure) {
              reportError('action', failure);
            }
          })();
        },
      },
    ]);
  }, [showDialog, clearError, refreshSessions, refreshThread, reportError]);


  const createNewSession = useCallback(async () => {
    if (sessionBusy) return;
    setSessionBusy(true);
    clearError();
    try {
      showSession(await agentClient.createSession());
      setSidebarOpen(false);
      setSessionInfoOpen(false);
      setRenamingSessionId(null);
      await refresh();
      await Promise.all([refreshThread(), refreshPhone()]);
    } catch (failure) {
      reportError('action', failure);
    } finally {
      setSessionBusy(false);
    }
  }, [clearError, refresh, refreshPhone, refreshThread, reportError, sessionBusy, showSession]);

  const selectSession = useCallback(async (sessionId: string, anchor?: string) => {
    if (sessionBusy) return;
    setSessionBusy(true);
    clearError();
    try {
      showSession(await agentClient.switchSession(sessionId));
      const rows = anchor ? await agentClient.chatAnchor(sessionId, anchor) : null;
      if (selectedThread.current !== sessionId) return;
      setSearchWindow(anchor && rows ? {anchor, rows} : null);
      if (anchor) nearBottomRef.current = false;
      setSidebarOpen(false);
      setSessionInfoOpen(false);
      setRenamingSessionId(null);
      await refresh();
      await Promise.all([refreshThread(), refreshSettings()]);
    } catch (failure) {
      reportError('action', failure);
    } finally {
      setSessionBusy(false);
    }
  }, [clearError, refresh, refreshSettings, refreshThread, reportError, sessionBusy, showSession]);

  const renameActiveSession = useCallback(async (nextTitle: string) => {
    const targetId = sessionsState?.activeSessionId;
    const clean = nextTitle.trim();
    if (!targetId || !clean || sessionBusy) return;
    setSessionBusy(true);
    clearError();
    try {
      setSessionsState(await agentClient.renameSession(targetId, clean));
    } catch (failure) {
      reportError('action', failure);
    } finally {
      setSessionBusy(false);
    }
  }, [clearError, reportError, sessionBusy, sessionsState?.activeSessionId]);

  const commitRenameSession = useCallback(async () => {
    if (!renamingSessionId || sessionBusy) return;
    const clean = renameTitle.trim();
    if (!clean) {
      reportError('action', new Error('会话名称不能为空'));
      return;
    }
    setSessionBusy(true);
    clearError();
    try {
      setSessionsState(await agentClient.renameSession(renamingSessionId, clean));
      setRenamingSessionId(null);
      setRenameTitle('');
    } catch (failure) {
      reportError('action', failure);
    } finally {
      setSessionBusy(false);
    }
  }, [clearError, renameTitle, renamingSessionId, reportError, sessionBusy]);

  const confirmDeleteSession = useCallback((session: AgentSessionSummary) => {
    showDialog('删除这段对话？', `「${session.title}」的上下文将被移除，任务执行历史会保留。`, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            setSessionBusy(true);
            clearError();
            try {
              showSession(await agentClient.deleteSession(session.id));
              if (renamingSessionId === session.id) setRenamingSessionId(null);
              await refresh();
              await refreshThread();
            } catch (failure) {
              reportError('action', failure);
            } finally {
              setSessionBusy(false);
            }
          })();
        },
      },
    ]);
  }, [showDialog, clearError, refresh, refreshThread, renamingSessionId, reportError, showSession]);

  useEffect(() => {
    const nowConnected = Boolean(background?.connected && (background?.displayId ?? -1) > 0);
    if (nowConnected && !prevBgConnectedRef.current) {
      setPipMode('compact');
    }
    prevBgConnectedRef.current = nowConnected;
    if (!active || !nowConnected) {
      setBackgroundFrame(null);
    }
  }, [active, background?.connected, background?.displayId]);

  const retryBackground = useCallback(async () => {
    setBackgroundBusy(true);
    clearError();
    setDismissedBgState(null);
    try {
      const next = await agentClient.backgroundRetry();
      ++backgroundReadId.current;
      updateBackground(next);
    } catch (failure) {
      reportError('action', failure);
    } finally {
      setBackgroundBusy(false);
    }
  }, [clearError, reportError, updateBackground]);

  const openShizuku = useCallback(async () => {
    setBackgroundBusy(true);
    clearError();
    try {
      const result = await agentClient.backgroundOpenShizuku();
      if (!result.opened) {
        reportError('action', new Error(result.installed ? '未能打开副屏助手' : '未安装副屏助手'));
      }
    } catch (failure) {
      reportError('action', failure);
    } finally {
      setBackgroundBusy(false);
    }
  }, [clearError, reportError]);

  const openAccessibility = useCallback(async () => {
    clearError();
    try {
      const prep = await agentClient.prepareSystemAuthorization().catch(() => null);
      if (prep?.action === 'blocked') {
        reportError('action', new Error(prep.hint || '请先停止当前任务，再进行系统授权/更新'));
        return;
      }
      await agentClient.openAccessibilitySettings();
    } catch (failure) {
      reportError('action', failure);
    }
  }, [clearError, reportError]);

  const disableAutoStart = useCallback(async () => {
    clearError();
    try {
      await agentClient.setBackgroundAutoStart(false);
      setAutoStartEnabled(false);
    } catch (failure) {
      reportError('action', failure);
    }
  }, [clearError, reportError]);

  const stopBackground = useCallback(async () => {
    setBackgroundBusy(true);
    clearError();
    try {
      const next = await agentClient.backgroundStop();
      ++backgroundReadId.current;
      updateBackground(next);
      setBackgroundFrame(null);
    } catch (failure) {
      reportError('action', failure);
    } finally {
      setBackgroundBusy(false);
    }
  }, [clearError, reportError, updateBackground]);

  const phase = snapshot?.phase ?? 'idle';
  const running = isActiveAgentPhase(phase);
  const downgradeBlocked = Boolean(storageStatus?.downgradeBlocked);
  const storageNotice = useMemo(() => formatStorageNotice(storageStatus), [storageStatus]);
  const sessions = sessionsState?.sessions ?? [];
  const activeSession = useMemo(
    () =>
      sessions.find((s) => s.id === sessionsState?.activeSessionId) ?? sessions[0] ?? null,
    [sessions, sessionsState?.activeSessionId],
  );
  const activeBuddySession = useMemo(
    () => activeSession?.buddyId
      ? sessions.find(session => session.id === activeSession.buddyId) ?? activeSession
      : activeSession,
    [activeSession, sessions],
  );
  const lastSkillScopeRef = useRef<string | null>(null);
  useEffect(() => {
    const scopeKey = `${activeSession?.id ?? ''}:${activeSession?.buddyId ?? ''}`;
    const scopeChanged = lastSkillScopeRef.current !== scopeKey;
    if (scopeChanged) {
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
  const sessionControlsLocked = sessionBusy || downgradeBlocked;
  const pending = snapshot?.pendingApproval ?? null;
  const { snapshotMs, backgroundMs } = agentScreenPollIntervals(
    phase, Boolean(snapshot?.queue?.length) || busy, background, backgroundBusy,
  );
  useEffect(() => {
    if (visible) return startAgentScreenPoll(refresh, snapshotMs, isAppForeground);
  }, [visible, refresh, snapshotMs]);
  useEffect(() => {
    if (visible) return startAgentScreenPoll(refreshBackground, backgroundMs, isAppForeground);
  }, [visible, refreshBackground, backgroundMs]);

  const switchQuickProfileModel = useCallback(
    async (profileId: string, modelId: string) => {
      setModelSheetBusy(true);
      setModelSheetError(null);
      try {
        const next = await agentClient.selectProfileModel(profileId, modelId);
        setProfilesState(next);
        setSettings(await agentClient.getModelSettings());
      void verifyModelConnection();
        await refreshSessions();
        if (failoverRunId) {
          const targetRunId = failoverRunId;
          setFailoverRunId(null);
          setModelSheetOpen(false);
          setSnapshot(await agentClient.resumeRun(targetRunId));
          await Promise.all([refreshThread(), refreshSessions()]);
        }
      } catch (failure) {
        setModelSheetError(String((failure as Error)?.message ?? failure));
      } finally {
        setModelSheetBusy(false);
      }
    },
    [failoverRunId, refreshSessions, refreshThread],
  );

  const switchQuickProfile = useCallback(
    async (profileId: string) => {
      setModelSheetBusy(true);
      setModelSheetError(null);
      try {
        const next = await agentClient.selectModelProfile(profileId);
        setProfilesState(next);
        setSettings(await agentClient.getModelSettings());
        await refreshSessions();
        if (failoverRunId) {
          const targetRunId = failoverRunId;
          setFailoverRunId(null);
          setModelSheetOpen(false);
          setSnapshot(await agentClient.resumeRun(targetRunId));
          await Promise.all([refreshThread(), refreshSessions()]);
        }
      } catch (failure) {
        setModelSheetError(String((failure as Error)?.message ?? failure));
      } finally {
        setModelSheetBusy(false);
      }
    },
    [failoverRunId, refreshSessions, refreshThread],
  );

  const compactActiveSession = useCallback(async () => {
    if (compacting || running || sessionBusy || downgradeBlocked) return;
    setCompacting(true);
    setModelSheetError(null);
    clearError();
    try {
      const res = await agentClient.compactSession();
      setSessionsState(res.sessions);
      await Promise.all([refreshThread(), refresh()]);
    } catch (failure) {
      setModelSheetError(String((failure as Error)?.message ?? failure));
      reportError('action', failure);
    } finally {
      setCompacting(false);
    }
  }, [clearError, compacting, downgradeBlocked, refresh, refreshThread, reportError, running, sessionBusy]);

  const handoff = snapshot?.pendingHandoff ?? null;
  const handoffBackground = handoff?.background === true;
  const handoffHandedOver = handoffBackground && handoff?.stage === 'handed_over';
  const handoffProblem = handoff?.problem ?? null;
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
        mode: pipMode,
        running,
        runBackgroundDisplayId: snapshot?.backgroundDisplayId ?? null,
        latestEventLabel: latestEventSummary,
        events,
        screenAspectRatio,
      }),
    [background, events, latestEventSummary, pipMode, running, screenAspectRatio, snapshot?.backgroundDisplayId],
  );
  const pipFramePollMs = framePollIntervalForPip({
    visible: pipModel.visible,
    connected: pipModel.connected,
    mode: pipModel.mode,
    isAgentOperating: pipModel.isAgentOperating,
  });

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

  const jumpFabYield = useMemo(
    () =>
      jumpFabOffsetForPip({
        pipVisible: pipModel.visible,
        pipMode: pipModel.mode,
        pipCorner,
        pipWidth: pipRect?.width,
        defaultRight: tv.layout.screenPadding,
      }),
    [pipModel.visible, pipModel.mode, pipCorner, pipRect?.width, tv.layout.screenPadding],
  );

  useEffect(() => {
    if (!visible || pipFramePollMs === null) {
      return;
    }
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      if (stopped || !isAppForeground()) return;
      try {
        const next = await agentClient.backgroundFrame();
        if (!stopped && isAppForeground() && next) setBackgroundFrame(next);
      } catch {
        // Status polling will surface a disconnected display.
      }
      if (!stopped) timer = setTimeout(tick, pipFramePollMs);
    };
    void tick();
    return () => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [visible, pipFramePollMs]);
  const showTimelineA11yNotice = useMemo(
    () => !running && hasAccessibilityToolError(events),
    [events, running],
  );
  const sideEffects = hasRunSideEffects(events);
  const runFailureKey = snapshot &&
    (phase === 'failed' || (phase === 'interrupted' && isRecoverableInterruptedReason(snapshot.error)))
    ? `${snapshot.runId ?? ''}:${phase}:${snapshot.error ?? ''}`
    : null;
  const runFailurePlan = useMemo(() => {
    if (!snapshot || !runFailureKey || runFailureKey === dismissedRunKey) return null;
    return classifyAgentFailure({
      raw: snapshot.error ?? (phase === 'failed' ? '任务失败' : null),
      source: phase === 'interrupted' ? 'interrupted' : 'run',
      goal: snapshot.goal ?? null,
      hasSideEffects: sideEffects,
      background,
      autoStartEnabled,
    });
  }, [autoStartEnabled, background, dismissedRunKey, phase, runFailureKey, sideEffects, snapshot]);
  const actionErrorPlan = useMemo(() => {
    if (!actionError) return null;
    return classifyAgentFailure({
      raw: actionError.message,
      code: actionError.code,
      source: actionError.source,
      goal: draft.trim() || snapshot?.goal || null,
      hasSideEffects: false,
      background,
      autoStartEnabled,
    });
  }, [actionError, autoStartEnabled, background, draft, snapshot?.goal]);

  const handleRecoveryAction = useCallback(
    async (actionId: AgentRecoveryActionId, targetGoal: string | null, kind: 'run' | 'action') => {
      const clearSource = () => {
        if (kind === 'run' && runFailureKey) setDismissedRunKey(runFailureKey);
        if (kind === 'action') clearError();
      };
      switch (actionId) {
        case 'dismiss':
          clearSource();
          break;
        case 'refresh_snapshot':
          if (kind === 'action') clearError();
          await Promise.all([refresh(), refreshSettings(), refreshPhone(), refreshBackground()]);
          break;
        case 'edit_goal':
          if (targetGoal) setDraft(targetGoal);
          clearSource();
          break;
        case 'retry_goal':
          clearSource();
          if (targetGoal) submitGoal(targetGoal, false);
          break;
        case 'open_settings':
          nav.push('AgentSettings');
          break;
        case 'open_background':
          nav.push('BackgroundDisplay');
          break;
        case 'open_accessibility':
          await openAccessibility();
          break;
        case 'open_shizuku':
          await openShizuku();
          break;
        case 'retry_background':
          await retryBackground();
          break;
        case 'disable_auto_start':
          await disableAutoStart();
          break;
      }
    },
    [
      clearError,
      disableAutoStart,
      nav,
      openAccessibility,
      openShizuku,
      refresh,
      refreshBackground,
      refreshPhone,
      refreshSettings,
      retryBackground,
      runFailureKey,
      submitGoal,
    ],
  );
  const backgroundPermissionMissing = Boolean(
    background && background.shizukuRunning && !background.permissionGranted,
  );
  const streamingBubble = useMemo(
    () => resolveStreamingBubble({ snapshot, thread, backgroundPermissionMissing }),
    [snapshot, thread, backgroundPermissionMissing],
  );
  const streamScope = `${snapshot?.runId ?? ''}:${snapshot?.step ?? 0}`;
  const handleStreamAdvance = useCallback(() => {
    if (!nearBottomRef.current) setHasNewBelow(true);
    // ScrollView follows new lines in onContentSizeChange when already near the bottom.
  }, []);
  const liveDeliverableCount = streamingBubble.deliverables?.length ?? 0;
  useEffect(() => {
    if (visible && liveDeliverableCount > 0) handleStreamAdvance();
  }, [visible, liveDeliverableCount, handleStreamAdvance]);

  useEffect(() => {
    if (background?.connected) setDismissedBgState(null);
  }, [background?.connected]);

  const bgFailureNeedsAttention = Boolean(
    background &&
      !background.connected &&
      isBackgroundFailureState(background.state) &&
      background.state !== dismissedBgState,
  );
  const backgroundNeedsAttention = Boolean(!snapshot?.backgroundLost && bgFailureNeedsAttention);
  const backgroundIssueTitle = !background
    ? ''
    : background.state === 'wireless_setup_required'
      ? '副屏需要首次配对授权'
      : background.state === 'wireless_connect_required'
        ? '无线调试未开启'
        : !background.shizukuRunning && !background.builtinPaired && !background.builtinAvailable
          ? (background.installed ? '副屏助手未运行' : '副屏尚未配置')
          : !background.permissionGranted && background.shizukuRunning
            ? (background.state === 'permission_revoked' ? '副屏授权已撤销' : '需要授权副屏助手')
            : '后台屏不可用';
  const backgroundIssueHint = !background
    ? ''
    : background.state === 'wireless_setup_required'
      ? '在后台副屏设置中完成一次无线配对，Rurea 就能按需打开后台小窗。'
      : background.state === 'wireless_connect_required'
        ? '请在开发者选项里打开无线调试，再重试。'
        : !background.shizukuRunning && !background.builtinPaired && !background.builtinAvailable
          ? (background.installed
              ? '打开副屏助手，或者在后台副屏设置中使用配对码。'
              : '请在后台副屏设置中使用配对码。')
          : !background.permissionGranted && background.shizukuRunning
            ? (background.state === 'permission_denied'
                ? '上一次授权被拒绝。重新授权后会自动创建后台屏。'
                : '副屏助手的授权已被撤销。重新授权后会自动恢复，任务不会切回主屏。')
            : '可在后台副屏设置中重试或查看诊断。';
  const backgroundIssueAction = !background
    ? '重试'
    : background.state === 'wireless_setup_required'
      ? '去设置'
      : !background.shizukuRunning && !background.builtinPaired && !background.builtinAvailable
        ? (background.installed ? '打开副屏助手' : '去设置')
        : !background.permissionGranted && background.shizukuRunning
          ? '重新授权'
          : '重试';

  const handleBackgroundIssue = useCallback(() => {
    if (!background) return;
    if (
      background.state === 'wireless_setup_required' ||
      (!background.shizukuRunning && !background.installed && !background.builtinPaired && !background.builtinAvailable)
    ) {
      nav.push('BackgroundDisplay');
    } else if (!background.shizukuRunning && background.installed && !background.builtinPaired && !background.builtinAvailable) {
      void openShizuku();
    } else {
      void retryBackground();
    }
  }, [background, nav, openShizuku, retryBackground]);

  useEffect(() => {
    if (!visible) return;
    if (nearBottomRef.current) {
      const timer = setTimeout(() => {
        if (isAppForeground() && nearBottomRef.current) scroll.current?.scrollToEnd({ animated: !reduceMotion });
      }, 60);
      return () => clearTimeout(timer);
    }
    setHasNewBelow(true);
    return undefined;
  }, [visible, thread, running, pending?.callId, pending?.digest, handoff?.reason, queue.length, runFailurePlan, actionErrorPlan, reduceMotion]);

  const jumpToBottom = useCallback(() => {
    nearBottomRef.current = true;
    setHasNewBelow(false);
    setShowJumpFab(false);
    scroll.current?.scrollToEnd({ animated: !reduceMotion });
  }, [reduceMotion]);

  const showWelcome =
    thread.length === 0 &&
    !running &&
    !pending &&
    !handoff &&
    events.length === 0;

  const loadWelcomeCache = useCallback(async (refresh = false) => {
    const reqId = ++welcomeReadId.current;
    const sessionId = activeSession?.id ?? null;
    try {
      const next = await agentClient.getWelcomeCache(sessionId, refresh);
      if (reqId === welcomeReadId.current) {
        setWelcomeCache(next);
      }
    } catch {
      if (reqId === welcomeReadId.current && !refresh) {
        setWelcomeCache(null);
      }
    }
  }, [activeSession?.id]);

  useEffect(() => {
    if (!visible || !showWelcome) return;
    void loadWelcomeCache(false);
  }, [visible, showWelcome, activeSession?.id, activeSession?.buddyId, loadWelcomeCache]);

  const beginTopBarRename = useCallback(() => {
    if (sessionControlsLocked || !activeSession) {
      void refreshSessions();
      setSessionInfoOpen(true);
      return;
    }
    setTitleDraft(activeSession.title);
    setTitleEditing(true);
  }, [activeSession, refreshSessions, sessionControlsLocked]);

  const commitTopBarRename = useCallback(async () => {
    const clean = titleDraft.trim();
    setTitleEditing(false);
    if (!clean || !activeSession || clean === activeSession.title) return;
    await renameActiveSession(clean);
  }, [activeSession, renameActiveSession, titleDraft]);

  useEffect(() => {
    setTitleEditing(false);
  }, [activeSession?.id]);

  const clearKbLiftTimers = useCallback(() => {
    for (const t of kbLiftTimersRef.current) clearTimeout(t);
    kbLiftTimersRef.current = [];
  }, []);

  useEffect(() => {
    if (!visible) {
      clearKbLiftTimers();
      setKbHeight(0);
      return;
    }
    let alive = true;
    const initialKb = Keyboard.metrics?.()?.height ?? 0;
    setKbHeight(initialKb > 0 ? initialKb : 0);
    const onShow = Keyboard.addListener('keyboardDidShow', (event) => {
      if (!alive) return;
      const h = event.endCoordinates?.height ?? 0;
      setKbHeight(h > 0 ? h : 0);
      if (nearBottomRef.current && !searchWindow) {
        clearKbLiftTimers();
        kbLiftTimersRef.current = [
          setTimeout(() => {
            if (alive && nearBottomRef.current) scroll.current?.scrollToEnd({ animated: !reduceMotion });
          }, 40),
          setTimeout(() => {
            if (alive && nearBottomRef.current) scroll.current?.scrollToEnd({ animated: false });
          }, 150),
        ];
      }
    });
    const onHide = Keyboard.addListener('keyboardDidHide', () => {
      if (!alive) return;
      clearKbLiftTimers();
      setKbHeight(0);
      if (nearBottomRef.current && !searchWindow) {
        kbLiftTimersRef.current = [
          setTimeout(() => {
            if (alive && nearBottomRef.current) scroll.current?.scrollToEnd({ animated: false });
          }, 40),
        ];
      }
    });
    let screen = Dimensions.get('screen');
    let windowWidth = Dimensions.get('window').width;
    const dimSub = Platform.OS === 'android'
      ? Dimensions.addEventListener('change', (next) => {
          const resized =
            next.screen.width !== screen.width ||
            next.screen.height !== screen.height ||
            next.window.width !== windowWidth;
          screen = next.screen;
          windowWidth = next.window.width;
          if (resized && alive && Keyboard.isVisible()) Keyboard.dismiss();
        })
      : undefined;
    return () => {
      alive = false;
      clearKbLiftTimers();
      onShow.remove();
      onHide.remove();
      dimSub?.remove();
    };
  }, [clearKbLiftTimers, reduceMotion, searchWindow, visible]);

  const handleScrollViewportLayout = useCallback(
    (nextViewportHeight: number) => {
      const prevViewportHeight = scrollViewportHeightRef.current;
      scrollViewportHeightRef.current = nextViewportHeight;
      if (showWelcome || searchWindow || prevViewportHeight <= 0) return;
      const action = computeViewportShrinkScrollAction({
        prevViewportHeight,
        nextViewportHeight,
        contentHeight: scrollContentHeightRef.current,
        offsetY: scrollOffsetRef.current,
        nearBottom: nearBottomRef.current,
        userDragging: userDraggingRef.current || userMomentumRef.current,
      });
      if (action.kind === 'scrollToEnd') {
        scrollOffsetRef.current = action.targetY;
        scroll.current?.scrollToEnd({ animated: !reduceMotion });
      } else if (action.kind === 'compensate') {
        scrollOffsetRef.current = action.targetY;
        scroll.current?.scrollTo({ y: action.targetY, animated: false });
      }
    },
    [reduceMotion, searchWindow, showWelcome],
  );

  const activeProfileObj = useMemo(
    () =>
      profilesState?.profiles.find((p) => p.id === profilesState.activeProfileId) ??
      profilesState?.profiles[0] ??
      null,
    [profilesState],
  );
  const activeThinkingSpec = useMemo(
    () => getModelThinkingSpec(activeProfileObj?.protocol ?? settings?.protocol, activeProfileObj?.model ?? settings?.model),
    [activeProfileObj?.model, activeProfileObj?.protocol, settings?.model, settings?.protocol],
  );
  const activeEffectiveEffort = useMemo(
    () =>
      normalizeEffortForModel(
        activeProfileObj?.protocol ?? settings?.protocol,
        activeProfileObj?.model ?? settings?.model,
        profilesState?.thinkingEffort ?? settings?.thinkingEffort,
      ),
    [activeProfileObj?.model, activeProfileObj?.protocol, profilesState?.thinkingEffort, settings?.model, settings?.protocol, settings?.thinkingEffort],
  );

  const horizontalChildLockRef = useRef(false);
  const markHorizontalChildTouch = useCallback(() => {
    horizontalChildLockRef.current = true;
  }, []);

  const sidebarGesture = useSidebarGesture({
    open: sidebarOpen,
    enabled:
      visible &&
      progress === 'done' &&
      !modelSheetOpen &&
      !attachSheetOpen &&
      !teachOpen &&
      !sessionInfoOpen &&
      !previewDeliverable,
    screenWidth: windowDims.width,
    shouldYieldRef: horizontalChildLockRef,
    onOpen: () => {
      Keyboard.dismiss();
      void refreshSessions();
      setSidebarOpen(true);
    },
    onClose: () => {
      setSidebarOpen(false);
      setRenamingSessionId(null);
    },
    onDragBegin: () => {
      Keyboard.dismiss();
      void refreshSessions();
    },
  });

  if (!progress) return <View style={styles.root} />;
  if (progress !== 'done' && !running && !pending && !handoff) {
    return <OnboardingFlow step={progress} phoneReady={phoneOperationReady(phone, background)} onNext={() => void advanceOnboardingAction()} onDefer={() => void advanceOnboardingAction(true)} onChatOnly={() => void advanceOnboardingAction(true, true)} onRecheck={() => { void refreshPhone(); void refreshBackground(); }} />;
  }
  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior="padding"
      keyboardVerticalOffset={0}
      onLayout={({ nativeEvent: { layout: { width, height } } }) => {
        setRootBounds((prev) => (prev?.width === width && prev.height === height ? prev : { width, height }));
      }}
    >
      {/* 1. 极致留白顶栏：左 ☰ 侧边栏 · 正中纯标题（轻点直接改名，长按/详情入口保留会话详情与缓存用量）· 右上角 0 按钮留白 */}
      <View
        style={[styles.topBar, { paddingTop: insets.top + 8 }]}
        onLayout={(event) => {
          const h = Math.round(event.nativeEvent.layout.height);
          if (h > 0) setTopBarHeight((prev) => (prev === h ? prev : h));
        }}
      >
        <Pressable
          onPress={() => {
            Keyboard.dismiss();
            void refreshSessions();
            setSidebarOpen(true);
          }}
          feedback="icon"
          accessibilityRole="button"
          accessibilityLabel="打开侧边栏"
          style={styles.iconBtn}
        >
          <Text style={styles.iconBtnMenu}>☰</Text>
          {background?.connected ? <View style={styles.bgHeaderDot} /> : null}
        </Pressable>

        <View style={styles.topBarCenter}>
          {titleEditing ? (
            <View style={styles.titleEditRow}>
              <TextInput
                autoFocus
                value={titleDraft}
                onChangeText={setTitleDraft}
                maxLength={40}
                returnKeyType="done"
                selectTextOnFocus
                onSubmitEditing={() => void commitTopBarRename()}
                onBlur={() => void commitTopBarRename()}
                placeholder="输入对话标题"
                placeholderTextColor={tv.colors.textFaint}
                accessibilityLabel="编辑当前对话标题"
                style={styles.titleEditInput}
              />
              <Pressable
                onPress={() => void commitTopBarRename()}
                feedback="icon"
                accessibilityRole="button"
                accessibilityLabel="保存当前对话标题"
                style={styles.titleEditDoneBtn}
              >
                <Text style={styles.titleEditDoneText}>✓</Text>
              </Pressable>
            </View>
          ) : (
            <Pressable
              onPress={beginTopBarRename}
              onLongPress={() => {
                haptic('tick');
                void refreshSessions();
                setSessionInfoOpen(true);
              }}
              feedback="button"
              accessibilityRole="button"
              accessibilityLabel={`当前对话：${activeSession?.title ?? '默认对话'}，点击修改标题`}
              accessibilityHint="长按查看会话详情与缓存用量"
              style={styles.sessionTitleHit}
            >
              <Text style={styles.sessionTitle} numberOfLines={1} ellipsizeMode="tail">
                {truncateSessionTitle(activeSession?.title ?? '默认对话', 14)}
              </Text>
            </Pressable>
          )}
        </View>

        <View style={styles.topBarSpacer} pointerEvents="none" accessible={false} />
      </View>

      {/* 标题编辑态或关闭悬浮头像时，保留柔和居中入口直达会话详情与缓存用量（右上仍 0 按钮） */}
      {(titleEditing || (!floatingAvatar && !showWelcome)) ? (
        <View style={styles.titleInfoRibbon}>
          <Pressable
            onPress={() => {
              setTitleEditing(false);
              void refreshSessions();
              setSessionInfoOpen(true);
            }}
            feedback="button"
            accessibilityRole="button"
            accessibilityLabel="查看当前对话信息"
            style={styles.titleInfoChip}
          >
            <Text style={styles.titleInfoChipText}>会话详情与缓存用量 ›</Text>
          </Pressable>
        </View>
      ) : null}

      {activeSession?.buddyId && (activeSession.parentId || sessions.some(item => item.parentId === activeSession.id)) && (
        <View style={styles.buddyStrip}>
          {activeSession.parentId ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => void selectSession(activeSession.parentId!)}
              style={styles.buddyBackBtn}
            >
              <Text style={styles.buddyBackText}>‹ 返回伙伴主线</Text>
            </Pressable>
          ) : (
            <>
              {sessions
                .filter((item) => item.parentId === activeSession.id)
                .filter(
                  (job, i) =>
                    i < 4 || ['waiting_user', 'running', 'waiting_phone_seat'].includes(job.runPhase ?? ''),
                )
                .map((job) => (
                  <Pressable
                    key={job.id}
                    accessibilityRole="button"
                    accessibilityLabel={'后台任务详情 ' + job.title}
                    onPress={() => void selectSession(job.id)}
                    style={styles.buddyJobCard}
                  >
                    <View
                      style={[
                        styles.buddyJobDot,
                        {
                          backgroundColor:
                            job.runPhase === 'waiting_user'
                              ? tv.colors.warning
                              : job.runPhase === 'running'
                                ? tv.colors.gold
                                : tv.colors.brand,
                        },
                      ]}
                    />
                    <Text numberOfLines={1} style={styles.buddyJobText}>
                      {job.runPhase === 'waiting_user'
                        ? '需要你确认'
                        : job.runPhase === 'running'
                          ? '后台执行中'
                          : job.runPhase === 'waiting_phone_seat'
                            ? '等待手机座位'
                            : '后台任务'}{' '}
                      · {job.title}
                    </Text>
                    <Text style={styles.buddyJobChevron}>›</Text>
                  </Pressable>
                ))}
            </>
          )}
        </View>
      )}
      <PhoneSeatNotice snapshot={snapshot} styles={styles} onView={selectSession} onCancel={stop} />

      {/* 2. 主滚动容器（对话页任意内容区横向右拉 1:1 跟手拉出侧边抽屉，横滑子容器自动仲裁让位） */}
      <View
        style={styles.bodyWrap}
        {...sidebarGesture.openPanHandlers}
        onLayout={({ nativeEvent: { layout: { width, height } } }) => {
          setChatBounds(previous => previous?.width === width && previous.height === height ? previous : { width, height });
        }}
      >
        {/* 悬浮圆形人物头像：仅圆形头像本体及柔和光环悬浮在消息流上方，左右两侧完全透明不挡字；
            空会话欢迎页本身已有大头像，此处礼让绝无双头像重影。 */}
        {floatingAvatar && !showWelcome && !titleEditing ? (
          <View
            style={styles.floatingAvatarOverlay}
            pointerEvents="box-none"
            onLayout={(event) => {
              const h = Math.round(event.nativeEvent.layout.height);
              if (h > 0) setFloatingAvatarHeight((prev) => (prev === h ? prev : h));
            }}
          >
            <RureaLiveAvatar
              variant="hero"
              size={FLOATING_AVATAR_SIZE}
              active={running}
              visible={visible}
              unconfigured={!configured}
              avatarValue={activeSession?.buddyId ? activeBuddySession?.avatar : undefined}
              onTap={() => {
                void refreshSessions();
                setSessionInfoOpen(true);
              }}
              accessibilityLabel={`${activeSession?.buddyId ? activeBuddySession?.title ?? displayName : displayName}，查看当前对话信息`}
              accessibilityHint="轻触查看当前对话信息"
              imageAccessibilityLabel={`${activeSession?.buddyId ? activeBuddySession?.title ?? displayName : displayName} 头像`}
            />
          </View>
        ) : null}
        <HorizontalGestureYieldProvider value={markHorizontalChildTouch}>
        <ScrollView
          ref={scroll}
          style={styles.scroll}
          contentContainerStyle={[
            styles.messages,
            showWelcome ? styles.messagesWelcome : null,
            floatingAvatar && !showWelcome && !titleEditing ? styles.messagesWithFloatingAvatar : null,
          ]}
          keyboardShouldPersistTaps="handled"
          scrollEventThrottle={32}
          onLayout={(event) => {
            handleScrollViewportLayout(event.nativeEvent.layout.height);
          }}
          onScrollBeginDrag={() => {
            userDraggingRef.current = true;
          }}
          onScrollEndDrag={() => {
            userDraggingRef.current = false;
          }}
          onMomentumScrollBegin={() => {
            userMomentumRef.current = true;
          }}
          onMomentumScrollEnd={() => {
            userMomentumRef.current = false;
          }}
          onScroll={(event) => {
            const { contentSize, contentOffset, layoutMeasurement } = event.nativeEvent;
            scrollOffsetRef.current = contentOffset.y;
            scrollContentHeightRef.current = contentSize.height;
            scrollViewportHeightRef.current = layoutMeasurement.height;
            const dist = distanceFromBottom({
              contentHeight: contentSize.height,
              offsetY: contentOffset.y,
              viewportHeight: layoutMeasurement.height,
            });
            nearBottomRef.current = resolveNextNearBottom({
              distance: dist,
              nearBottomThreshold: NEAR_BOTTOM_PX,
              prevNearBottom: nearBottomRef.current,
              userInteracting: userDraggingRef.current || userMomentumRef.current,
            });
            setShowJumpFab((prev) => shouldShowJumpToBottom(dist, prev));
            if (dist < RETURN_TO_BOTTOM_PX) setHasNewBelow(false);
          }}
          onContentSizeChange={(_w, h) => {
            scrollContentHeightRef.current = h;
            if (!searchWindow && !showWelcome && visible && nearBottomRef.current) scroll.current?.scrollToEnd({ animated: false });
          }}
        >
          {storageNotice ? (
            <View style={[styles.systemCard, storageNotice.tone === 'danger' ? styles.errorCard : styles.attentionCard]}>
              <Text style={styles.systemTitle}>{storageNotice.title}</Text>
              <Text style={styles.systemText}>{storageNotice.body}</Text>
            </View>
          ) : null}

          {progress === 'done' && onboardingState ? (
            <OnboardingResumeCard
              state={onboardingState}
              onContinue={(step) => setProgress(step)}
              onDismiss={() => persistOnboarding(dismissResumeCard(onboardingState))}
            />
          ) : null}

          {recovery ? (
            <View style={[styles.systemCard, styles.attentionCard]}>
              <Text style={styles.systemTitle}>上次任务中断</Text>
              <Text style={styles.systemText}>{formatCrashRecoveryReason(recovery)}</Text>
              {recovery.checkpoint && formatCheckpointSummary(recovery.checkpoint) ? (
                <Text style={styles.systemHint}>
                  {formatCheckpointSummary(recovery.checkpoint)}
                </Text>
              ) : null}
              <Text style={styles.systemHint}>
                旧审批已失效，不会自动复活或重放。{recovery.requiresReconciliation
                  ? ' 崩溃时可能正在执行有副作用的工具，结果未知。'
                  : ' 这次没有未知副作用记录。'}
              </Text>
              <View style={styles.actions}>
                {recovery.resumable && !recovery.requiresReconciliation ? (
                  <Pressable
                    onPress={() => void resumeFromCheckpoint(recovery.runId)}
                    disabled={busy || running}
                    accessibilityRole="button"
                    accessibilityLabel="从断点续跑上次任务"
                    style={[styles.brandBtn, busy || running ? styles.muted : null]}
                  >
                    <Text style={styles.brandBtnText}>
                      从第 {recovery.step ?? recovery.checkpoint?.step ?? 1} 步断点续跑
                    </Text>
                  </Pressable>
                ) : null}
                {recovery.goal ? (
                  <Pressable
                    onPress={() => {
                      setDraft(recovery.goal!);
                      void dismissRecovery();
                    }}
                    disabled={busy}
                    accessibilityRole="button"
                    accessibilityLabel="填入上次任务到输入框"
                    style={[styles.secondaryBtn, busy ? styles.muted : null]}
                  >
                    <Text style={styles.secondaryText}>填入输入框</Text>
                  </Pressable>
                ) : null}
                <Pressable
                  onPress={() => void dismissRecovery()}
                  disabled={busy}
                  accessibilityRole="button"
                  accessibilityLabel="知道了"
                  style={styles.smallAction}
                >
                  <Text style={styles.smallActionText}>知道了</Text>
                </Pressable>
              </View>
            </View>
          ) : null}

          {showWelcome ? (
            <AgentWelcomeCanvas
              configured={configured}
              buddySession={activeSession?.buddyId ? activeSession : null}
              welcomeCache={welcomeCache}
              viewportHeight={chatBounds?.height ?? 0}
              sessionKey={activeSession?.id ?? ''}
              scrollOffsetRef={scrollOffsetRef}
              onSelectPrompt={setDraft}
              onSendSuggestion={(prompt) => submitGoal(prompt, false)}
            />
          ) : null}

          {searchWindow && <Pressable accessibilityRole="button" onPress={() => { setSearchWindow(null); nearBottomRef.current = true; }} style={styles.secondaryBtn}>
            <Text style={styles.secondaryText}>返回最新消息</Text>
          </Pressable>}
          <AgentThreadHistory
            onChild={selectSession}
            buddy={activeSession?.buddyId ? sessions.find(item => item.id === activeSession.buddyId) : undefined}
            thread={searchWindow?.rows ?? thread}
            highlight={searchWindow?.anchor}
            onHighlightLayout={searchWindow ? scrollToHighlight : undefined}
            styles={styles}
            onDeleteMessage={searchWindow || downgradeBlocked || running ? undefined : confirmDeleteMessage}
            onPreviewDeliverable={previewDeliverableFromTap}
            onOpenMiniApp={openMiniApp}
            onBuddyAvatar={activeSession?.buddyId ? () => {
              void refreshSessions();
              setSessionInfoOpen(true);
            } : undefined}
          />

          {snapshot?.dataBrief && snapshot.threadId ? <DataBriefCard key={snapshot.dataBrief.taskId}
            card={snapshot.dataBrief} styles={styles} threadId={snapshot.threadId} onDecision={setSnapshot} /> : null}

          {snapshot?.pendingSteers?.map(message => (
            <View key={message.id} style={styles.userRow}>
              {message.attachments?.length ? <AgentMessageAttachments attachments={message.attachments} /> : null}
              <Pressable accessibilityLabel="长按撤回插话" onLongPress={() => {
                if (!snapshot.threadId || selectedThread.current !== snapshot.threadId) return;
                void agentClient.withdrawThreadSteer(snapshot.threadId, message.id).then(setSnapshot).catch(failure => reportError('action', failure));
              }} style={styles.userBubble}><Text style={styles.userText}>{message.text}</Text></Pressable>
              <Text style={styles.bubbleSaveText}>插话已收到 · 正在加入当前轮</Text>
            </View>
          ))}

          {snapshot?.backgroundLost ? (
            <View style={[styles.systemCard, styles.attentionCard]}>
              <Text style={styles.systemTitle}>
                {backgroundPermissionMissing ? '后台屏权限已撤销' : '后台屏已断开'}
              </Text>
              <Text style={styles.systemText}>
                {backgroundPermissionMissing
                  ? '任务已暂停在下一步，重新授权后会自动继续；不会切回主屏操作。'
                  : '任务已暂停在下一步，不会切回主屏继续操作。重试后台屏恢复后可继续。'}
              </Text>
              {background?.error ? <Text style={styles.systemHint}>可在后台副屏的高级诊断中查看详情。</Text> : null}
              <View style={styles.actions}>
                {background && !background.shizukuRunning && background.installed ? (
                  <>
                    <Pressable
                      onPress={() => void openShizuku()}
                      disabled={backgroundBusy}
                      accessibilityRole="button"
                      accessibilityLabel="打开副屏助手"
                      style={[styles.brandBtn, backgroundBusy ? styles.muted : null]}
                    >
                      <Text style={styles.brandBtnText}>{backgroundBusy ? '处理中…' : '打开副屏助手'}</Text>
                    </Pressable>
                    <Pressable
                      onPress={() => void retryBackground()}
                      disabled={backgroundBusy}
                      accessibilityRole="button"
                      accessibilityLabel="重试后台屏并继续任务"
                      style={[styles.secondaryBtn, backgroundBusy ? styles.muted : null]}
                    >
                      <Text style={styles.secondaryText}>重试后台屏</Text>
                    </Pressable>
                  </>
                ) : (
                  <Pressable
                    onPress={() => void retryBackground()}
                    disabled={backgroundBusy}
                    accessibilityRole="button"
                    accessibilityLabel={backgroundPermissionMissing ? '重新授权后台屏并继续任务' : '重试后台屏并继续任务'}
                    style={[styles.brandBtn, backgroundBusy ? styles.muted : null]}
                  >
                    <Text style={styles.brandBtnText}>
                      {backgroundBusy ? '处理中…' : backgroundPermissionMissing ? '重新授权' : '重试后台屏'}
                    </Text>
                  </Pressable>
                )}
                <Pressable
                  onPress={() => nav.push('BackgroundDisplay')}
                  accessibilityRole="button"
                  accessibilityLabel="打开后台屏设置"
                  style={styles.secondaryBtn}
                >
                  <Text style={styles.secondaryText}>后台屏设置</Text>
                </Pressable>
                <Pressable
                  onPress={() => void stop()}
                  disabled={busy}
                  accessibilityRole="button"
                  accessibilityLabel="停止任务"
                  style={styles.dangerBtn}
                >
                  <Text style={styles.dangerText}>停止任务</Text>
                </Pressable>
              </View>
            </View>
          ) : null}

          {compactVisibility.showRuntimeNotices && snapshot?.compactionNotice ? (
            <View style={styles.usagePillWrap}>
              <View style={styles.runtimeNoticePill}>
                <Text style={styles.runtimeNoticeText}>{snapshot.compactionNotice}</Text>
              </View>
            </View>
          ) : null}

          {compactVisibility.showRuntimeNotices && snapshot?.retryNotice ? (
            <View style={styles.usagePillWrap}>
              <View style={styles.runtimeNoticePill}>
                <Text style={styles.runtimeNoticeText}>{snapshot.retryNotice}</Text>
              </View>
            </View>
          ) : null}

          {compactVisibility.showThinking ? (
            <AgentThinkingAccordion
              thinkingText={snapshot?.thinkingText}
              live={Boolean(snapshot?.thinkingLive)}
              durationMs={snapshot?.thinkingMs}
            />
          ) : null}

          {streamingBubble.visible && streamingBubble.mode !== 'hidden' ? (
            <AgentStreamingReply
              key={streamScope}
              bubble={streamingBubble}
              latestEventSummary={compactVisibility.showStreamingEventDetail ? latestEventSummary : null}
              active={visible}
              stopDisabled={busy || phase === 'stopping'}
              reduceMotion={reduceMotion}
              avatarValue={activeSession?.buddyId ? activeBuddySession?.avatar : undefined}
              settledLabel={activeSession?.buddyId ? activeBuddySession?.title ?? displayName : displayName}
              onStop={stop}
              onAdvance={handleStreamAdvance}
            />
          ) : null}
          {liveDeliverableCount > 0 ? (
            <View style={{ paddingHorizontal: tv.layout.screenPadding + tv.layout.assistantInset }}>
              <AgentDeliverableList
                key={snapshot?.runId}
                deliverables={streamingBubble.deliverables}
                onPreview={previewDeliverableFromTap}
              />
            </View>
          ) : null}

          {compactVisibility.showBatchProgress ? (
            <BatchProgressCard events={events} running={running} stop={stop} />
          ) : null}
          {compactVisibility.showExecutionTimeline ? (
            <AgentExecutionTimeline
              events={events.filter(event => event.type !== 'batch_progress')}
              running={running}
              onOpenAccessibility={showTimelineA11yNotice || events.length > 0 ? () => void openAccessibility() : undefined}
            />
          ) : null}

          {pending ? (
            <View onLayout={e => { attentionCardY.current.approval = e.nativeEvent.layout.y; }}>
            <AgentApprovalPrompt
              key={`${pending.callId}:${pending.digest}:${pending.expiresAt}`}
              pending={pending}
              active={visible}
              busy={busy}
              backgroundBusy={backgroundBusy}
              onDecide={decide}
              onRetryBackground={retryBackground}
            />
            </View>
          ) : null}

          {handoff?.browserTabId ? (
            <View onLayout={e => { attentionCardY.current.handoff = e.nativeEvent.layout.y; }}>
              <BrowserTakeoverCard active={visible} threadId={snapshot?.threadId}
                onOpen={() => nav.push('Browser', { threadId: snapshot?.threadId })} />
            </View>
          ) : null}

          {handoff && !handoff.browserTabId ? (
            <View onLayout={e => { attentionCardY.current.handoff = e.nativeEvent.layout.y; }} style={[styles.systemCard, styles.attentionCard]}>
              <Text style={styles.systemTitle}>
                {handoffHandedOver ? '目标 App 已搬到主屏' : '需要你接管手机'}
              </Text>
              <Text style={styles.systemText}>{handoff.reason}</Text>
              {handoffProblem && HANDOFF_PROBLEM_HINTS[handoffProblem] ? (
                <Text style={styles.systemHint}>{HANDOFF_PROBLEM_HINTS[handoffProblem]}</Text>
              ) : null}
              <Text style={styles.systemHint}>
                {handoffHandedOver
                  ? '请在主屏亲自操作目标 App；完成后点「处理好了」搬回副屏续跑。此期间不会误判副屏丢失。'
                  : handoffBackground
                    ? '模型已暂停。点「我来处理」把副屏任务搬到主屏亲自操作。'
                    : '模型已暂停，不会执行后续手机动作。'}
              </Text>
              <View style={styles.actions}>
                {handoffHandedOver ? (
                  <>
                    <Pressable
                      onPress={() => void handoffAction('handBack')}
                      disabled={busy}
                      accessibilityRole="button"
                      accessibilityLabel="处理好了，搬回副屏续跑"
                      style={styles.brandBtn}
                    >
                      <Text style={styles.brandBtnText}>处理好了</Text>
                    </Pressable>
                    <Pressable
                      onPress={() => void handoffAction('finishedMyself')}
                      disabled={busy}
                      accessibilityRole="button"
                      accessibilityLabel="我自己做完了"
                      style={styles.secondaryBtn}
                    >
                      <Text style={styles.secondaryText}>我自己做完了</Text>
                    </Pressable>
                  </>
                ) : handoffBackground ? (
                  <>
                    <Pressable
                      onPress={() => void handoffAction('takeOver')}
                      disabled={busy}
                      accessibilityRole="button"
                      accessibilityLabel="我来处理，搬到主屏"
                      style={styles.brandBtn}
                    >
                      <Text style={styles.brandBtnText}>我来处理</Text>
                    </Pressable>
                    <Pressable
                      onPress={() => void handoffAction('skip')}
                      disabled={busy}
                      accessibilityRole="button"
                      accessibilityLabel="跳过本次接管"
                      style={styles.secondaryBtn}
                    >
                      <Text style={styles.secondaryText}>跳过</Text>
                    </Pressable>
                    <Pressable
                      onPress={() => void handoffAction('resetDisplay')}
                      disabled={busy}
                      accessibilityRole="button"
                      accessibilityLabel="重置副屏"
                      style={styles.secondaryBtn}
                    >
                      <Text style={styles.secondaryText}>重置副屏</Text>
                    </Pressable>
                    {handoff.moveSupported === false || handoffProblem === 'MOVE_TO_MAIN_UNSUPPORTED' ? (
                      <Pressable
                        onPress={() => void handoffAction('pauseToMain')}
                        disabled={busy}
                        accessibilityRole="button"
                        accessibilityLabel="暂停副屏去主屏处理"
                        style={styles.secondaryBtn}
                      >
                        <Text style={styles.secondaryText}>暂停副屏去主屏</Text>
                      </Pressable>
                    ) : null}
                  </>
                ) : (
                  <Pressable onPress={() => void resumeHandoff()} disabled={busy} style={styles.brandBtn}>
                    <Text style={styles.brandBtnText}>已接管，继续</Text>
                  </Pressable>
                )}
                <Pressable onPress={() => void stop()} disabled={busy} style={styles.dangerBtn}>
                  <Text style={styles.dangerText}>停止</Text>
                </Pressable>
              </View>
            </View>
          ) : null}

          {compactVisibility.showUsagePill && !running && formatTokenUsage(snapshot?.usage) ? (
            <View style={styles.usagePillWrap}>
              <View style={styles.usagePill}>
                <Text style={styles.usagePillText}>
                  本轮消耗 {formatTokenUsage(snapshot?.usage)}
                </Text>
              </View>
            </View>
          ) : null}

          {runFailurePlan ? (
            <>
              <AgentRecoveryCard
                plan={runFailurePlan}
                busy={busy || backgroundBusy}
                onAction={(actionId) => void handleRecoveryAction(actionId, snapshot?.goal ?? null, 'run')}
              />
              {snapshot?.runId &&
              shouldOfferFailoverResume({
                phase,
                error: snapshot.error ?? null,
                resumable: Boolean(
                  (events.length > 0 || snapshot.step > 0) &&
                    (!recovery || recovery.runId !== snapshot.runId || !recovery.requiresReconciliation),
                ),
                profileCount: profilesState?.profiles.length ?? 0,
              }) ? (
                <Pressable
                  onPress={() => {
                    setFailoverRunId(snapshot.runId);
                    setModelSheetOpen(true);
                  }}
                  disabled={busy || running}
                  accessibilityRole="button"
                  accessibilityLabel="切换备用模型续跑"
                  style={[styles.failoverBtn, busy || running ? styles.muted : null]}
                >
                  <Text style={styles.failoverBtnText}>切换备用模型并从断点续跑</Text>
                </Pressable>
              ) : null}
            </>
          ) : null}

          {actionErrorPlan ? (
            <AgentRecoveryCard
              plan={actionErrorPlan}
              busy={busy || backgroundBusy}
              onAction={(actionId) => void handleRecoveryAction(actionId, draft.trim() || snapshot?.goal || null, 'action')}
            />
          ) : null}

          {queue.map(task => <QueuedMessageRow key={task.id} task={task} styles={styles}
            onAction={action => { if (snapshot?.threadId) void actOnQueue(snapshot.threadId, task, action); }} />)}
        </ScrollView>
        </HorizontalGestureYieldProvider>

        <JumpToBottomFab
          visible={showJumpFab}
          hasNewContent={hasNewBelow}
          bottomOffset={jumpFabYield.extraBottom}
          rightOffset={jumpFabYield.rightOffset}
          onPress={jumpToBottom}
        />
      </View>

      {/* 3. 底部后台屏异常恢复提示 + 输入终端 */}
      <View
        onLayout={(event) => setComposerHeight(event.nativeEvent.layout.height)}
        style={{ paddingBottom: computeComposerBottomPadding({ keyboardHeight: kbHeight, safeBottom: insets.bottom }) }}
      >
        <AgentBackgroundRecoveryNotice
          visible={backgroundNeedsAttention}
          styles={styles}
          title={backgroundIssueTitle}
          hint={backgroundIssueHint}
          actionLabel={backgroundIssueAction}
          busy={backgroundBusy}
          autoStartEnabled={autoStartEnabled}
          onAction={handleBackgroundIssue}
          onDisableAutoStart={() => void disableAutoStart()}
          onDismiss={() => setDismissedBgState(background?.state ?? null)}
        />

        <AgentSlashSkillsTray
          visible={showSlashTray}
          query={slashQuery}
          skills={traySkills}
          onSelectSkill={handleSelectSkill}
          onOpenManage={() => {
            setSlashTrayOpen(false);
            nav.push('AgentWorkspace', { initialTab: 'skills', manageAllSkills: false });
          }}
          onClose={() => setSlashTrayOpen(false)}
        />

        <ChatComposer
          value={draft}
          attachments={stagedAttachments.map((att) => ({
            id: att.id,
            kind: att.kind,
            uri: att.uri,
            name: att.name,
            mimeType: att.mimeType,
            size: att.sizeBytes,
            summary: att.screenSummary,
          }))}
          sending={busy}
          uploading={stagingBusy}
          running={running}
          maxLength={MAX_DRAFT}
          sendScope={snapshot?.threadId}
          attachmentsEnabled={false}
          showStopButton={false}
          brandSend
          enabled={consent !== null}
          placeholder={
            // 紧凑态下输入框右侧为语音双键预留 106dp，实测正文可用宽度约 173dp；
            // 提示语按 15dp 字宽控制在 160dp 以内，避免在窄屏上被裁成半句。
            background?.connected
              ? '后台屏就绪，说任务…'
              : configured
                ? '输入任务，/ 呼出技能…'
                : `告诉 ${displayName} 想做什么…`
          }
          footerLeft={
              <Pressable
                onPress={() => {
                  setModelSheetError(null);
                  setModelSheetOpen(true);
                }}
                accessibilityRole="button"
                accessibilityLabel={`当前模型 ${modelBadge.text}，点击切换方案或推理强度`}
                style={styles.composerModelPill}
              >
                <View
                  style={[
                    styles.dotSmall,
                    { backgroundColor: modelBadge.ready ? tv.colors.success : tv.colors.warning },
                  ]}
                />
                <Text style={styles.composerModelText} numberOfLines={1}>
                  {activeProfileObj?.model
                    ? compactModelLabel(activeProfileObj.model, 16)
                    : modelBadge.text}
                  {activeThinkingSpec.mode === 'fixed_on'
                    ? ' · 思考'
                    : activeEffectiveEffort && activeEffectiveEffort !== 'auto'
                      ? ` · ${THINKING_EFFORT_OPTIONS.find((o) => o.value === activeEffectiveEffort)?.label ?? activeEffectiveEffort}`
                      : ''}
                </Text>
                <Text
                  style={[
                    styles.composerModelText,
                    {
                      color: tv.colors.textTertiary,
                      transform: [{ translateY: computeGlyphOpticalOffset('▾').translateY }],
                    },
                  ]}
                  accessible={false}
                >
                  ▾
                </Text>
              </Pressable>
          }
          tools={[
            { title: '附件', icon: '⊕', label: '添加附件', run: () => setAttachSheetOpen(true) },
            { title: '技能', icon: '✦', label: showSlashTray ? '收起快捷技能' : '打开快捷技能', run: () => setSlashTrayOpen(value => !value) },
            ...(supportsTeachRurea ? [{ title: `教 ${displayName}`, icon: '✎', label: `教 ${displayName}`, run: () => setTeachOpen(true) }] : []),
          ]}
          onChangeText={handleDraftChange}
          onAddAttachment={() => setAttachSheetOpen(true)}
          onRemoveAttachment={handleRemoveAttachment}
          onSend={send}
          onVoiceResult={voiceResult}
          onInstallPack={voiceCalls ? () => showDialog('离线语音识别', '可以安装离线语音包继续使用麦克风。', [{text: '稍后', style: 'cancel'}, {text: '安装语音包', onPress: () => nav.push('SpeechSettings')}]) : undefined}
          onVoiceCall={voiceCalls && supportsCall ? openVoiceCall : undefined}
          focusRequest={composerFocus}
          onStop={() => void stop()}
        />
      </View>

      {supportsTeachRurea && <TeachRureaSheet visible={teachOpen && visible} running={running} onClose={() => setTeachOpen(false)}
        onSaved={() => {
          setTeachOpen(false);
          void refreshSkills();
          nav.push('AgentWorkspace', { initialTab: 'skills', manageAllSkills: false });
        }} />}

      <AgentSessionInfoSheet
        visible={sessionInfoOpen}
        session={activeSession}
        running={running}
        configured={configured}
        modelLabel={modelBadge.text}
        threadLength={thread.length}
        estimatedTokens={activeSession?.estimatedTokens ?? snapshot?.estimatedContextTokens ?? null}
        busy={sessionBusy}
        downgradeBlocked={downgradeBlocked}
        onClose={() => setSessionInfoOpen(false)}
        onRename={(nextTitle) => renameActiveSession(nextTitle)}
        onOpenModelSheet={() => {
          setModelSheetError(null);
          setModelSheetOpen(true);
        }}
        onOpenSidebar={() => {
          Keyboard.dismiss();
          void refreshSessions();
          setSidebarOpen(true);
        }}
        onClearThread={clearThread}
        onOpenBuddyPanel={(tab) => {
          setSessionInfoOpen(false);
          setBuddyPanel({session: activeSession, tab});
        }}
        buddyAvatarValue={activeSession?.buddyId ? activeBuddySession?.avatar : undefined}
        buddyDisplayName={activeSession?.buddyId ? activeBuddySession?.title : undefined}
      />

      <AgentFloatingPip
        model={pipModel}
        attention={pending ? 'approval' : handoff ? 'handoff' : null}
        onOpenAttention={() => {
          setPipMode('compact');
          nearBottomRef.current = false;
          scroll.current?.scrollTo({
            y: attentionCardY.current[pending ? 'approval' : 'handoff'],
            animated: !reduceMotion,
          });
        }}
        frame={backgroundFrame}
        busy={backgroundBusy}
        audioSupported={pipAudio.supported}
        audioMuted={pipAudio.muted}
        onToggleAudio={togglePipAudio}
        onOpenSettings={() => nav.push('BackgroundDisplay')}
        onOpenFullscreen={() => {
          setPipMode('compact');
          nav.push('BackgroundDisplay', { initialFullscreen: true });
        }}
        onStop={() => void stopBackground()}
        corner={pipCorner}
        onChangeCorner={changePipCorner}
        rect={pipRect}
        onChangeRect={changePipRect}
        safeInsets={{ top: insets.top, bottom: insets.bottom }}
        viewport={{
          width: rootBounds?.width ?? chatBounds?.width ?? windowDims.width,
          height: rootBounds?.height ?? windowDims.height,
          top: topBarHeight + (floatingAvatar && !showWelcome ? floatingAvatarHeight : 0),
          bottom: composerHeight,
        }}
        onChangeMode={setPipMode}
      />

      {visible && !sidebarGesture.interactive && <ChatDocumentShelf
        viewport={{ width: rootBounds?.width ?? windowDims.width, height: rootBounds?.height ?? windowDims.height,
          top: Math.max(96, topBarHeight), bottom: Math.max(composerHeight, insets.bottom) }}
        avoidRect={pipModel.visible && pipModel.mode !== 'hidden' ? pipRect : null}
      />}
      {buddyPanel && <BuddyPanel key={buddyPanel.session?.id ?? 'new'} session={buddyPanel.session} creating={buddyPanel.creating} initial={buddyPanel.tab}
        onClose={() => { setBuddyPanel(null); if (showWelcome) void loadWelcomeCache(false); }} onDispatch={() => void refreshSessions()} onSessions={state => {showSession(state); void Promise.all([refresh(),refreshThread(),refreshSessions()]);}} />}
      <AgentSidebarDrawer
        onBuddy={item => setBuddyPanel({session:item ?? null, creating:!item, tab:'档案'})}
        open={sidebarOpen}
        controller={sidebarGesture}
        sessions={sessions}
        activeSessionId={sessionsState?.activeSessionId ?? 'default'}
        sessionControlsLocked={sessionControlsLocked}
        sessionBusy={sessionBusy}
        downgradeBlocked={downgradeBlocked}
        renamingSessionId={renamingSessionId}
        renameTitle={renameTitle}
        running={running}
        configured={configured}
        modelLabel={modelBadge.text}
        backgroundConnected={Boolean(background?.connected && (background?.displayId ?? -1) > 0)}
        onClose={() => {
          setSidebarOpen(false);
          setRenamingSessionId(null);
        }}
        onCreate={() => void createNewSession()}
        onChatHit={hit => void selectSession(hit.sessionId, hit.anchor)}
        onSelect={(sessionId) => void selectSession(sessionId)}
        onBeginRename={(session) => {
          setRenamingSessionId(session.id);
          setRenameTitle(session.title);
        }}
        onRenameTitleChange={setRenameTitle}
        onCommitRename={() => void commitRenameSession()}
        onCancelRename={() => setRenamingSessionId(null)}
        onDelete={confirmDeleteSession}
        onOpenMiniApps={() => nav.push('MiniApps')}
        onOpenBrowser={() => nav.push('Browser')}
        onOpenFiles={() => nav.push('AgentWorkspace', { initialTab: 'files', manageAllSkills: false })}
        onOpenReminders={() => nav.push('AgentWorkspace', { initialTab: 'reminders', manageAllSkills: false })}
        onOpenBackgroundScreens={() => nav.push('BackgroundDisplay')}
        onOpenSettings={() => nav.push('AgentSettings')}
      />

      <AgentModelEffortSheet
        visible={modelSheetOpen}
        profilesState={profilesState}
        busy={modelSheetBusy}
        compacting={compacting}
        error={modelSheetError}
        estimatedTokens={activeSession?.estimatedTokens ?? snapshot?.estimatedContextTokens ?? null}
        resumeHint={failoverRunId ? '切换备用模型并从最近断点续跑' : null}
        onSelectProfile={(id) => void switchQuickProfile(id)}
        onSelectProfileModel={(id, modelId) => void switchQuickProfileModel(id, modelId)}
        onSelectEffort={(effort) => void selectQuickEffort(effort)}
        onSelectWebSearchMode={(mode) => void selectQuickWebSearchMode(mode)}
        onCompactSession={() => void compactActiveSession()}
        onOpenSettings={() => {
          setFailoverRunId(null);
          setModelSheetOpen(false);
          nav.push('AgentSettings');
        }}
        onClose={() => {
          setFailoverRunId(null);
          setModelSheetOpen(false);
        }}
      />

      <AgentAttachmentSheet
        visible={attachSheetOpen}
        onClose={() => setAttachSheetOpen(false)}
        onPicked={(items) => void stagePickedItems(items)}
        onError={(msg) => reportError('action', new Error(msg))}
      />
      {previewDeliverable ? (
        <AgentDeliverablePreview
          deliverable={previewDeliverable}
          onClose={() => setPreviewDeliverable(null)}
        />
      ) : null}
    </KeyboardAvoidingView>
  );
}
