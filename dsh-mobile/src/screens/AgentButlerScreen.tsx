/**
 * Rurea 主对话与执行可视化中枢（CDS 编辑界面布局）：
 * - 极简顶栏 + MotionModal 底部会话抽屉 / 更多菜单抽屉；
 * - 空白欢迎画布（新手引导卡 / 就绪状态与示例任务）；
 * - 无外框 Markdown 助手正文（支持代码块一键复制、表格、列表）+ 复制/存为记忆轻量行；
 * - 可折叠 TurnStatus 执行步骤时间线 + McpToolDecisionCard 安全审批卡 + 回到底部悬浮按钮。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  Image,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AgentApprovalCard } from '../components/AgentApprovalCard';
import { AgentAttachmentSheet, type PickedAgentAttachmentItem } from '../components/AgentAttachmentSheet';
import { AgentExecutionTimeline } from '../components/AgentExecutionTimeline';
import { AgentFloatingPip } from '../components/AgentFloatingPip';
import { AgentMessageAttachments } from '../components/AgentMessageAttachments';
import { AgentModelEffortSheet } from '../components/AgentModelEffortSheet';
import { AgentRecoveryCard } from '../components/AgentRecoveryCard';
import { AgentScreenOffNotice } from '../components/AgentScreenOffNotice';
import { AgentSlashSkillsTray } from '../components/AgentSlashSkillsTray';
import { AgentStreamingBubble } from '../components/AgentStreamingBubble';
import { AgentThinkingAccordion } from '../components/AgentThinkingAccordion';
import { AgentWelcomeCanvas } from '../components/AgentWelcomeCanvas';
import { copyTextToClipboard } from '../components/clipboard';
import { ChatComposer } from '../components/ChatComposer';
import { JumpToBottomFab } from '../components/JumpToBottomFab';
import { MarkdownView } from '../components/MarkdownView';
import { MotionModal as Modal } from '../components/MotionModal';
import { MotionPressable as Pressable } from '../components/MotionPressable';
import { SlideSegmented } from '../components/SlideSegmented';
import { useNav } from '../nav/NavHost';
import { useTheme } from '../design/theme';
import { type ThemeMode } from '../design/tokens';
import { useReduceMotion } from '../design/useReduceMotion';
import {
  agentClient,
  APPROVAL_BACKGROUND_LOST_TEXT,
  isApprovalAllowBlocked,
  type AgentApproval,
  type AgentAttachment,
  type AgentMemoryKind,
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
  type PhoneCapabilities,
} from '../core/agent';
import { formatTokenUsage, THINKING_EFFORT_OPTIONS } from '../core/agentR4';
import { subscribeLivePhoneCapabilities } from '../core/agentCapabilities';
import { formatCheckpointSummary, shouldOfferFailoverResume } from '../core/agentR5';
import {
  buildMemoryDraftFromMessage,
  formatShortTime,
  formatStorageNotice,
  MEMORY_KIND_LABELS,
  MEMORY_KINDS,
  truncateSessionTitle,
} from '../core/agentPersistence';
import {
  approvalRemainingMs,
  formatApprovalCountdown,
  isApprovalAllowDisabled,
  isApprovalExpired,
} from '../core/agentApproval';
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
  resolveAgentPipViewModel,
  type AgentPipSizeMode,
} from '../core/agentPip';
import { RureaLiveAvatar } from '../components/RureaLiveAvatar';

const SERIF_FONT = Platform.OS === 'ios' ? 'Georgia' : 'serif';
import {
  applySkillToDraft,
  consumePendingSkillDraft,
  parseSlashSkillQuery,
} from '../core/agentSkills';
import {
  advanceRevealedLength,
  applyStreamEvent,
  isActiveAgentPhase,
  isTerminalAgentPhase,
  resolveStreamingBubble,
  safeSlice,
  type StreamingBubbleState,
  TYPEWRITER_TICK_MS,
} from '../core/agentStream';
import {
  agentScreenPollIntervals,
  reconcileAgentThread,
  sameBackgroundStatus,
  startAgentScreenPoll,
} from '../core/agentScreenRefresh';
import { distanceFromBottom, NEAR_BOTTOM_PX } from '../core/scrollFollow';
import {
  acknowledgeSharedMessage,
  listSharedMessages,
  subscribeSharedMessages,
} from '../core/shareIntake';

const CONSENT_KEY = 'agent_consent_v1';
const MAX_DRAFT = 4000;
const MAX_STAGED_ATTACHMENTS = 6;
const RUREA_AVATAR_STATIC = require('../rurea/assets/rurea-avatar.jpg');
const isAppForeground = () => AppState.currentState === 'active';

const QUICK_THEME_OPTIONS: Array<{ value: ThemeMode; label: string }> = [
  { value: 'warm', label: '暖白' },
  { value: 'light', label: '纯白' },
  { value: 'dark', label: '深色' },
];

interface ButlerActionError {
  code: string | null;
  message: string;
  source: 'read' | 'action';
}

export function AgentButlerScreen({ active = true }: { active?: boolean }) {
  const tv = useTheme();
  const nav = useNav();
  const insets = useSafeAreaInsets();
  const reduceMotion = useReduceMotion();
  const windowDims = useWindowDimensions();
  const screenAspectRatio =
    windowDims.width > 0 ? windowDims.height / windowDims.width : undefined;
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const [foreground, setForeground] = useState(isAppForeground);
  const visible = active && foreground;
  const [snapshot, setSnapshot] = useState<AgentSnapshot | null>(null);
  const [settings, setSettings] = useState<AgentModelSettings | null>(null);
  const [profilesState, setProfilesState] = useState<AgentModelProfilesState | null>(null);
  const [modelSheetOpen, setModelSheetOpen] = useState(false);
  const [modelSheetBusy, setModelSheetBusy] = useState(false);
  const [modelSheetError, setModelSheetError] = useState<string | null>(null);
  const [compacting, setCompacting] = useState(false);
  const [failoverRunId, setFailoverRunId] = useState<string | null>(null);
  const [phone, setPhone] = useState<PhoneCapabilities | null>(null);
  const [thread, setThread] = useState<AgentThreadMessage[]>([]);
  const [sessionsState, setSessionsState] = useState<AgentSessionsState | null>(null);
  const [sessionsOpen, setSessionsOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null);
  const [renameTitle, setRenameTitle] = useState('');
  const [sessionBusy, setSessionBusy] = useState(false);
  const [storageStatus, setStorageStatus] = useState<AgentStorageStatus | null>(null);
  const [memoryDraft, setMemoryDraft] = useState<{
    key: string;
    value: string;
    kind: AgentMemoryKind;
    pinned: boolean;
  } | null>(null);
  const [memorySaving, setMemorySaving] = useState(false);
  const [memoryToast, setMemoryToast] = useState<string | null>(null);
  const [skills, setSkills] = useState<AgentSkill[]>([]);
  const [slashTrayOpen, setSlashTrayOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [stagedAttachments, setStagedAttachments] = useState<AgentAttachment[]>([]);
  const [stagingBusy, setStagingBusy] = useState(false);
  const [attachSheetOpen, setAttachSheetOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [consent, setConsent] = useState<boolean | null>(null);
  const [actionError, setActionError] = useState<ButlerActionError | null>(null);
  const [dismissedRunKey, setDismissedRunKey] = useState<string | null>(null);
  const [dismissedBgState, setDismissedBgState] = useState<string | null>(null);
  const [background, setBackground] = useState<BackgroundDisplayStatus | null>(null);
  const [backgroundFrame, setBackgroundFrame] = useState<string | null>(null);
  const [backgroundBusy, setBackgroundBusy] = useState(false);
  const [autoStartEnabled, setAutoStartEnabled] = useState(false);
  const [pipMode, setPipMode] = useState<AgentPipSizeMode>('compact');
  const prevBgConnectedRef = useRef(false);
  const threadReadId = useRef(0);
  const backgroundReadId = useRef(0);
  const [showJumpFab, setShowJumpFab] = useState(false);
  const [hasNewBelow, setHasNewBelow] = useState(false);
  const [composerHeight, setComposerHeight] = useState(112);
  const scroll = useRef<ScrollView>(null);
  const nearBottomRef = useRef(true);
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
    try {
      setSnapshot(await agentClient.snapshot());
      if (errorSource.current === 'read') {
        clearError();
      }
    } catch (failure) {
      reportError('read', failure);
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

  const refreshSessions = useCallback(async () => {
    try {
      setSessionsState(await agentClient.sessions());
    } catch {
      // Session list stays optional when native bridge is unavailable.
    }
  }, []);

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
      setSkills(await agentClient.listSkills());
    } catch {
      // Optional slash skills list when native bridge is unavailable.
    }
  }, []);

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

  useEffect(() => {
    void AsyncStorage.getItem(CONSENT_KEY)
      .then((value) => setConsent(value === '1'))
      .catch(() => setConsent(false));
  }, []);

  useEffect(() => {
    phaseRef.current = snapshot?.phase ?? 'idle';
  }, [snapshot?.phase]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => setForeground(state === 'active'));
    setForeground(isAppForeground());
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (!visible) return;
    let stopped = false;
    const unsubscribeStream = agentClient.subscribeStream((event) => {
      if (stopped || !isAppForeground()) return;
      setSnapshot((prev) => applyStreamEvent(prev, event));
      if (event.threadChanged) {
        void refreshThread();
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
    void refreshSkills();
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
                setStagedAttachments((prev) => [...prev, ...staged].slice(0, MAX_STAGED_ATTACHMENTS));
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
    if (isTerminalAgentPhase(snapshot?.phase ?? 'idle')) {
      void refreshThread();
      void refreshSessions();
      void refreshBackground();
    }
  }, [visible, snapshot?.runId, snapshot?.phase, refreshThread, refreshSessions, refreshBackground]);

  const agreeConsent = useCallback(() => {
    setConsent(true);
    void AsyncStorage.setItem(CONSENT_KEY, '1').catch(() => undefined);
  }, []);

  const slashQuery = useMemo(() => parseSlashSkillQuery(draft), [draft]);
  const showSlashTray = slashTrayOpen || slashQuery !== null;

  const handleDraftChange = useCallback((next: string) => {
    setDraft(next);
    if (!next.startsWith('/')) {
      setSlashTrayOpen(false);
    }
  }, []);

  const handleSelectSkill = useCallback((skill: AgentSkill) => {
    setDraft((prev) => applySkillToDraft(skill, prev));
    setSlashTrayOpen(false);
  }, []);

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
        const staged = await agentClient.stageAttachments(batch);
        setStagedAttachments((prev) => [...prev, ...staged].slice(0, MAX_STAGED_ATTACHMENTS));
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
        reportError('action', new Error('请先阅读并同意数据发送说明'));
        return;
      }
      if (!settings?.hasKey || !settings.model) {
        nav.push('AgentSettings');
        return;
      }
      nearBottomRef.current = true;
      setHasNewBelow(false);
      setShowJumpFab(false);
      setBusy(true);
      clearError();
      void (async () => {
        try {
          const nextSnapshot =
            attachmentsToSend.length > 0
              ? await agentClient.startCloudWithAttachments(text, attachmentsToSend)
              : await agentClient.startCloud(text);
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
      busy,
      clearError,
      consent,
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

  const stop = useCallback(() => {
    if (busy || phaseRef.current === 'stopping') return;
    setBusy(true);
    clearError();
    void (async () => {
      try {
        setSnapshot(await agentClient.stop());
        await refreshThread();
      } catch (failure) {
        reportError('action', failure);
      } finally {
        setBusy(false);
      }
    })();
  }, [busy, clearError, refreshThread, reportError]);

  const decide = useCallback(async (pending: AgentApproval, allow: boolean) => {
    if (deciding.current || (allow && isApprovalAllowDisabled(pending, Date.now()))) return;
    deciding.current = true;
    setBusy(true);
    clearError();
    try {
      setSnapshot(await agentClient.decide(pending.callId, pending.digest, allow));
    } catch (failure) {
      reportError('action', failure);
    } finally {
      deciding.current = false;
      setBusy(false);
    }
  }, [clearError, reportError]);

  const resumeHandoff = useCallback(async () => {
    setBusy(true);
    clearError();
    try {
      setSnapshot(await agentClient.resumeHandoff());
      await refreshThread();
    } catch (failure) {
      reportError('action', failure);
    } finally {
      setBusy(false);
    }
  }, [clearError, refreshThread, reportError]);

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

  const clearThread = useCallback(() => {
    setMenuOpen(false);
    Alert.alert('清空当前对话？', '当前会话消息与后续模型上下文会清空，任务历史与其它会话会保留。', [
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
  }, [clearError, refreshSessions, refreshThread, reportError]);

  const createNewSession = useCallback(async () => {
    if (sessionBusy) return;
    setSessionBusy(true);
    clearError();
    try {
      setSessionsState(await agentClient.createSession());
      setSessionsOpen(false);
      setRenamingSessionId(null);
      await Promise.all([refreshThread(), refreshPhone()]);
    } catch (failure) {
      reportError('action', failure);
    } finally {
      setSessionBusy(false);
    }
  }, [clearError, refreshPhone, refreshThread, reportError, sessionBusy]);

  const selectSession = useCallback(async (sessionId: string) => {
    if (sessionBusy) return;
    setSessionBusy(true);
    clearError();
    try {
      setSessionsState(await agentClient.switchSession(sessionId));
      setSessionsOpen(false);
      setRenamingSessionId(null);
      await Promise.all([refreshThread(), refreshSettings(), refresh()]);
    } catch (failure) {
      reportError('action', failure);
    } finally {
      setSessionBusy(false);
    }
  }, [clearError, refresh, refreshSettings, refreshThread, reportError, sessionBusy]);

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
    Alert.alert('删除这段对话？', `「${session.title}」的上下文将被移除，任务执行历史会保留。`, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            setSessionBusy(true);
            clearError();
            try {
              setSessionsState(await agentClient.deleteSession(session.id));
              if (renamingSessionId === session.id) setRenamingSessionId(null);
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
  }, [clearError, refreshThread, renamingSessionId, reportError]);

  const openSaveToMemory = useCallback((message: AgentThreadMessage) => {
    setMemoryToast(null);
    const normalizedText =
      message.text.trim() ||
      (message.attachments?.length
        ? `附件：${message.attachments
            .map((a) => `${a.name}${a.workspacePath ? ` (${a.workspacePath})` : ''}`)
            .join('、')}`
        : '');
    setMemoryDraft({
      ...buildMemoryDraftFromMessage({ ...message, text: normalizedText }),
      pinned: false,
    });
  }, []);

  const submitMemoryDraft = useCallback(async () => {
    if (!memoryDraft || memorySaving) return;
    const cleanKey = memoryDraft.key.trim();
    const cleanValue = memoryDraft.value.trim();
    if (!cleanKey || !cleanValue) {
      reportError('action', new Error('记忆名称和内容都不能为空'));
      return;
    }
    setMemorySaving(true);
    clearError();
    try {
      await agentClient.saveMemoryEntry(
        null,
        cleanKey,
        cleanValue,
        memoryDraft.kind,
        memoryDraft.pinned,
        true,
      );
      setMemoryDraft(null);
      setMemoryToast(`已保存到管家记忆：${cleanKey}`);
    } catch (failure) {
      reportError('action', failure);
    } finally {
      setMemorySaving(false);
    }
  }, [clearError, memoryDraft, memorySaving, reportError]);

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
        reportError('action', new Error(result.installed ? '未能打开 Shizuku' : '未安装 Shizuku'));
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
  const sessionControlsLocked = running || busy || sessionBusy || downgradeBlocked;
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
        ? '副屏调试端口未开启'
        : !background.shizukuRunning && !background.builtinPaired && !background.builtinAvailable
          ? (background.installed ? 'Shizuku 未运行' : '副屏尚未配置')
          : !background.permissionGranted && background.shizukuRunning
            ? (background.state === 'permission_revoked' ? 'Shizuku 权限已撤销' : '需要 Shizuku 授权')
            : '后台屏不可用';
  const backgroundIssueHint = !background
    ? ''
    : background.state === 'wireless_setup_required'
      ? '请在后台屏设置完成一次免 Shizuku 配对授权，之后 Agent 干活时即可自动唤醒副屏。'
      : background.state === 'wireless_connect_required'
        ? '请开启系统无线调试或本机调试端口后重试。'
        : !background.shizukuRunning && !background.builtinPaired && !background.builtinAvailable
          ? (background.installed
              ? '启动 Shizuku 或在后台屏设置开启免 Shizuku 通道。'
              : '可在后台屏设置启用内置免 Shizuku 通道。')
          : !background.permissionGranted && background.shizukuRunning
            ? (background.state === 'permission_denied'
                ? '上一次授权被拒绝。重新授权后会自动创建后台屏。'
                : 'Shizuku 授权已被撤销。重新授权后会自动恢复，任务不会切回主屏。')
            : (background.error ?? background.state);
  const backgroundIssueAction = !background
    ? '重试'
    : background.state === 'wireless_setup_required'
      ? '去设置'
      : !background.shizukuRunning && !background.builtinPaired && !background.builtinAvailable
        ? (background.installed ? '打开 Shizuku' : '去设置')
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
        if (isAppForeground() && nearBottomRef.current) scroll.current?.scrollToEnd({ animated: true });
      }, 60);
      return () => clearTimeout(timer);
    }
    setHasNewBelow(true);
    return undefined;
  }, [visible, thread, running, pending?.callId, pending?.digest, handoff?.reason, queue.length, runFailurePlan, actionErrorPlan]);

  const jumpToBottom = useCallback(() => {
    nearBottomRef.current = true;
    setHasNewBelow(false);
    setShowJumpFab(false);
    scroll.current?.scrollToEnd({ animated: true });
  }, []);

  const showWelcome =
    thread.length === 0 &&
    consent !== false &&
    !running &&
    !pending &&
    !handoff &&
    events.length === 0;

  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      {/* 1. Rurea 精简顶栏：左侧头像会话胶囊，右侧新建 + 更多 */}
      <View style={[styles.topBar, { paddingTop: insets.top + 8 }]}>
        <Pressable
          onPress={() => setSessionsOpen(true)}
          accessibilityRole="button"
          accessibilityLabel="切换对话"
          style={styles.sessionPill}
        >
          <RureaLiveAvatar
            variant="compact"
            size={26}
            active={running}
            unconfigured={!configured}
            statusDotColor={
              running
                ? tv.colors.gold
                : configured
                  ? tv.colors.success
                  : tv.colors.warning
            }
          />
          <Text style={styles.sessionPillTitle} numberOfLines={1}>
            {truncateSessionTitle(activeSession?.title ?? '默认对话', 14)}
          </Text>
          <Text style={styles.sessionPillMeta}>▾</Text>
        </Pressable>

        <View style={styles.topBarRight}>
          <Pressable
            onPress={() => void createNewSession()}
            disabled={sessionControlsLocked}
            accessibilityRole="button"
            accessibilityLabel="新建对话"
            style={[styles.iconBtn, sessionControlsLocked ? styles.muted : null]}
          >
            <Text style={styles.iconBtnPlus}>＋</Text>
          </Pressable>
          <Pressable
            onPress={() => setMenuOpen(true)}
            accessibilityRole="button"
            accessibilityLabel="打开功能菜单"
            style={styles.iconBtn}
          >
            <Text style={styles.iconBtnMore}>⋯</Text>
            {background?.connected ? <View style={styles.bgHeaderDot} /> : null}
          </Pressable>
        </View>
      </View>

      {/* 2. 主滚动容器 */}
      <View style={styles.bodyWrap}>
        <ScrollView
          ref={scroll}
          style={styles.scroll}
          contentContainerStyle={styles.messages}
          keyboardShouldPersistTaps="handled"
          scrollEventThrottle={64}
          onScroll={(event) => {
            const { contentSize, contentOffset, layoutMeasurement } = event.nativeEvent;
            const dist = distanceFromBottom({
              contentHeight: contentSize.height,
              offsetY: contentOffset.y,
              viewportHeight: layoutMeasurement.height,
            });
            nearBottomRef.current = dist <= NEAR_BOTTOM_PX;
            setShowJumpFab((prev) => (dist > 160 ? true : dist < 96 ? false : prev));
            if (dist < 96) setHasNewBelow(false);
          }}
          onContentSizeChange={() => {
            if (visible && nearBottomRef.current) scroll.current?.scrollToEnd({ animated: false });
          }}
        >
          {storageNotice ? (
            <View style={[styles.systemCard, storageNotice.tone === 'danger' ? styles.errorCard : styles.attentionCard]}>
              <Text style={styles.systemTitle}>{storageNotice.title}</Text>
              <Text style={styles.systemText}>{storageNotice.body}</Text>
            </View>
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

          {consent === false ? (
            <View style={styles.systemCardWrap}>
              <View style={[styles.systemCard, styles.attentionCard, { marginHorizontal: 0 }]}>
                <Text style={styles.systemTitle}>开始前请确认数据发送说明</Text>
                <Text style={styles.systemText}>
                  Rurea 会把任务内容、工作区文件片段、屏幕元素与工具结果发送给你自己配置的云端模型服务商；
                  API Key 只保存在本机 Android Keystore，不会上传到第三方服务器。
                </Text>
                <Text style={styles.systemHint}>请确认你信任所配置的服务商及模型条款后再开始。</Text>
                <View style={styles.actions}>
                  <Pressable
                    onPress={agreeConsent}
                    style={styles.brandBtn}
                    accessibilityRole="button"
                    accessibilityLabel="同意数据发送说明"
                  >
                    <Text style={styles.brandBtnText}>我已了解并继续</Text>
                  </Pressable>
                </View>
              </View>
            </View>
          ) : null}

          {showWelcome ? (
            <AgentWelcomeCanvas
              settings={settings}
              phone={phone}
              configured={configured}
              onOpenSettings={() => nav.push('AgentSettings')}
              onOpenAccessibility={() => void openAccessibility()}
              onSelectPrompt={(goal) => submitGoal(goal, false)}
            />
          ) : null}

          <ThreadHistory
            thread={thread}
            styles={styles}
            onSaveToMemory={downgradeBlocked ? undefined : openSaveToMemory}
          />

          {memoryToast ? (
            <View style={styles.systemCard}>
              <View style={styles.memoryToastRow}>
                <Text style={styles.systemHint}>{memoryToast}</Text>
                <Pressable onPress={() => nav.push('AgentMemory')} hitSlop={6}>
                  <Text style={styles.smallActionText}>去查看</Text>
                </Pressable>
              </View>
            </View>
          ) : null}

          {memoryDraft ? (
            <View style={[styles.systemCard, styles.setupCard]}>
              <Text style={styles.systemTitle}>显式存为本机记忆</Text>
              <Text style={styles.systemHint}>只在你确认保存后写入本机记忆；不会自动提取对话。</Text>
              <View style={styles.draftKindRow}>
                {MEMORY_KINDS.map((option) => {
                  const selected = memoryDraft.kind === option;
                  return (
                    <Pressable
                      key={option}
                      onPress={() => setMemoryDraft((prev) => (prev ? { ...prev, kind: option } : null))}
                      style={[styles.draftChip, selected ? styles.draftChipActive : null]}
                    >
                      <Text style={[styles.draftChipText, selected ? styles.draftChipTextActive : null]}>
                        {MEMORY_KIND_LABELS[option]}
                      </Text>
                    </Pressable>
                  );
                })}
                <Pressable
                  onPress={() => setMemoryDraft((prev) => (prev ? { ...prev, pinned: !prev.pinned } : null))}
                  style={[styles.draftChip, memoryDraft.pinned ? styles.draftChipActive : null]}
                >
                  <Text style={[styles.draftChipText, memoryDraft.pinned ? styles.draftChipTextActive : null]}>
                    {memoryDraft.pinned ? '★ 置顶' : '☆ 置顶'}
                  </Text>
                </Pressable>
              </View>
              <TextInput
                style={styles.draftInput}
                value={memoryDraft.key}
                onChangeText={(nextKey) => setMemoryDraft((prev) => (prev ? { ...prev, key: nextKey } : null))}
                placeholder="记忆名称"
                placeholderTextColor={tv.colors.textFaint}
                maxLength={80}
                accessibilityLabel="快捷存记忆名称"
              />
              <TextInput
                style={[styles.draftInput, styles.draftValueInput]}
                value={memoryDraft.value}
                onChangeText={(nextValue) => setMemoryDraft((prev) => (prev ? { ...prev, value: nextValue } : null))}
                placeholder="记忆内容"
                placeholderTextColor={tv.colors.textFaint}
                maxLength={2000}
                multiline
                accessibilityLabel="快捷存记忆内容"
              />
              <View style={styles.actions}>
                <Pressable
                  onPress={() => void submitMemoryDraft()}
                  disabled={memorySaving}
                  accessibilityRole="button"
                  accessibilityLabel="确认保存到记忆"
                  style={[styles.brandBtn, memorySaving ? styles.muted : null]}
                >
                  <Text style={styles.brandBtnText}>{memorySaving ? '保存中…' : '保存到记忆'}</Text>
                </Pressable>
                <Pressable
                  onPress={() => setMemoryDraft(null)}
                  disabled={memorySaving}
                  accessibilityRole="button"
                  accessibilityLabel="取消存为记忆"
                  style={styles.secondaryBtn}
                >
                  <Text style={styles.secondaryText}>取消</Text>
                </Pressable>
              </View>
            </View>
          ) : null}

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
              {background?.error ? (
                <Text style={styles.systemHint}>{background.error}</Text>
              ) : null}
              <View style={styles.actions}>
                {background && !background.shizukuRunning && background.installed ? (
                  <>
                    <Pressable
                      onPress={() => void openShizuku()}
                      disabled={backgroundBusy}
                      accessibilityRole="button"
                      accessibilityLabel="打开 Shizuku"
                      style={[styles.brandBtn, backgroundBusy ? styles.muted : null]}
                    >
                      <Text style={styles.brandBtnText}>{backgroundBusy ? '处理中…' : '打开 Shizuku'}</Text>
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

          {pending ? (
            <ButlerApprovalCard
              key={`${pending.callId}:${pending.digest}:${pending.expiresAt}`}
              pending={pending}
              active={visible}
              busy={busy}
              backgroundBusy={backgroundBusy}
              onDecide={decide}
              onRetryBackground={retryBackground}
            />
          ) : null}

          {handoff ? (
            <View style={[styles.systemCard, styles.attentionCard]}>
              <Text style={styles.systemTitle}>需要你接管手机</Text>
              <Text style={styles.systemText}>{handoff.reason}</Text>
              <Text style={styles.systemHint}>模型已暂停，不会执行后续手机动作。</Text>
              <View style={styles.actions}>
                <Pressable onPress={() => void resumeHandoff()} disabled={busy} style={styles.brandBtn}>
                  <Text style={styles.brandBtnText}>已接管，继续</Text>
                </Pressable>
                <Pressable onPress={() => void stop()} disabled={busy} style={styles.dangerBtn}>
                  <Text style={styles.dangerText}>停止</Text>
                </Pressable>
              </View>
            </View>
          ) : null}

          {snapshot?.compactionNotice ? (
            <View style={styles.usagePillWrap}>
              <View style={styles.runtimeNoticePill}>
                <Text style={styles.runtimeNoticeText}>{snapshot.compactionNotice}</Text>
              </View>
            </View>
          ) : null}

          {snapshot?.retryNotice ? (
            <View style={styles.usagePillWrap}>
              <View style={styles.runtimeNoticePill}>
                <Text style={styles.runtimeNoticeText}>{snapshot.retryNotice}</Text>
              </View>
            </View>
          ) : null}

          <AgentThinkingAccordion
            thinkingText={snapshot?.thinkingText}
            live={Boolean(snapshot?.thinkingLive)}
            durationMs={snapshot?.thinkingMs}
          />

          {streamingBubble.visible && streamingBubble.mode !== 'hidden' ? (
            <LiveReply
              key={streamScope}
              bubble={streamingBubble}
              latestEventSummary={latestEventSummary}
              active={visible}
              stopDisabled={busy || phase === 'stopping'}
              reduceMotion={reduceMotion}
              onStop={stop}
              onAdvance={handleStreamAdvance}
            />
          ) : null}

          <AgentExecutionTimeline
            events={events}
            running={running}
            onOpenAccessibility={showTimelineA11yNotice || events.length > 0 ? () => void openAccessibility() : undefined}
          />

          {!running && formatTokenUsage(snapshot?.usage) ? (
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

          {queue.length > 0 ? (
            <View style={styles.queueWrap}>
              <View style={styles.queueChip}>
                <Text style={styles.queueTitle}>排队中（{queue.length}）</Text>
                {queue.map((task, index) => (
                  <Text key={task.id} style={styles.queueLine} numberOfLines={1}>
                    {index + 1}. {task.goal}
                  </Text>
                ))}
                <Text style={styles.queueHint}>当前回答结束后按顺序开始；点停止可清空队列。</Text>
              </View>
            </View>
          ) : null}
        </ScrollView>

        <AgentFloatingPip
          model={pipModel}
          frame={backgroundFrame}
          busy={backgroundBusy}
          onChangeMode={setPipMode}
          onOpenSettings={() => nav.push('BackgroundDisplay')}
          onStop={() => void stopBackground()}
        />

        <JumpToBottomFab
          visible={showJumpFab}
          hasNewContent={hasNewBelow}
          bottomOffset={composerHeight}
          onPress={jumpToBottom}
        />
      </View>

      {/* 3. 底部后台屏异常恢复提示 + 输入终端 */}
      <View
        onLayout={(event) => setComposerHeight(event.nativeEvent.layout.height)}
        style={{ paddingBottom: Math.max(insets.bottom, 4) }}
      >
        {backgroundNeedsAttention ? (
          <View style={styles.bgRecovery}>
            <View style={styles.bgRecoveryText}>
              <Text style={styles.bgRecoveryTitle}>{backgroundIssueTitle}</Text>
              <Text style={styles.bgRecoveryHint} numberOfLines={2}>
                {backgroundIssueHint}
              </Text>
            </View>
            <Pressable
              onPress={handleBackgroundIssue}
              disabled={backgroundBusy}
              accessibilityRole="button"
              accessibilityLabel={backgroundIssueAction}
              style={[styles.bgRecoveryAction, backgroundBusy ? styles.muted : null]}
            >
              <Text style={styles.bgRecoveryActionText}>
                {backgroundBusy ? '…' : backgroundIssueAction}
              </Text>
            </Pressable>
            {autoStartEnabled ? (
              <Pressable
                onPress={() => void disableAutoStart()}
                accessibilityRole="button"
                accessibilityLabel="关闭自动启动后台屏"
                style={styles.bgRecoveryAction}
              >
                <Text style={styles.bgRecoveryActionText}>关闭自动</Text>
              </Pressable>
            ) : (
              <Pressable
                onPress={() => setDismissedBgState(background?.state ?? null)}
                accessibilityRole="button"
                accessibilityLabel="忽略后台屏提示"
                style={styles.bgRecoveryAction}
              >
                <Text style={styles.bgRecoveryActionText}>忽略</Text>
              </Pressable>
            )}
          </View>
        ) : null}

        <AgentSlashSkillsTray
          visible={showSlashTray}
          query={slashQuery}
          skills={skills}
          onSelectSkill={handleSelectSkill}
          onOpenManage={() => {
            setSlashTrayOpen(false);
            nav.push('AgentWorkspace', { initialTab: 'skills' });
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
            size: att.sizeBytes,
          }))}
          sending={busy}
          uploading={stagingBusy}
          running={running}
          maxLength={MAX_DRAFT}
          queueOnly
          attachmentsEnabled
          brandSend
          enabled={consent === true}
          placeholder={
            background?.connected
              ? '后台屏已就绪，告诉 Rurea 做什么…'
              : configured
                ? '给 Rurea 安排任务（输入 / 呼出技能）…'
                : '先配置模型，或点下方「◫ 工作台」离线体验'
          }
          footerLeft={
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              style={styles.composerFooterScroll}
              contentContainerStyle={styles.composerFooterLeft}
            >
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
                  {profilesState?.profiles.find((p) => p.id === profilesState.activeProfileId)?.name ||
                    modelBadge.text}
                  {profilesState?.thinkingEffort && profilesState.thinkingEffort !== 'auto'
                    ? ` · ${THINKING_EFFORT_OPTIONS.find((o) => o.value === profilesState.thinkingEffort)?.label ?? profilesState.thinkingEffort}`
                    : ''}
                </Text>
              </Pressable>
              <Pressable
                onPress={() => setSlashTrayOpen((prev) => !prev)}
                accessibilityRole="button"
                accessibilityLabel={showSlashTray ? '收起快捷技能' : '打开快捷技能'}
                style={[
                  styles.composerCapPill,
                  showSlashTray ? styles.composerCapPillActive : null,
                ]}
              >
                <Text
                  style={[
                    styles.composerCapText,
                    showSlashTray ? { color: tv.colors.brand } : null,
                  ]}
                  numberOfLines={1}
                >
                  / 技能
                </Text>
              </Pressable>
              <Pressable
                onPress={() => nav.push('AgentWorkspace')}
                accessibilityRole="button"
                accessibilityLabel="打开手机工作台"
                style={styles.composerCapPill}
              >
                <Text style={styles.composerCapText} numberOfLines={1}>
                  ◫ 工作台
                </Text>
              </Pressable>
              <Pressable
                onPress={() => nav.push('AgentNodes')}
                accessibilityRole="button"
                accessibilityLabel={
                  (snapshot?.remoteMcp?.activeToolCount ?? 0) > 0
                    ? `电脑 MCP 已挂载 ${snapshot?.remoteMcp?.activeToolCount} 个工具，点击管理`
                    : '管理电脑节点与 MCP'
                }
                style={[
                  styles.composerCapPill,
                  { flexDirection: 'row', alignItems: 'center', gap: 5 },
                  (snapshot?.remoteMcp?.activeToolCount ?? 0) > 0
                    ? styles.composerCapPillActive
                    : null,
                ]}
              >
                {(snapshot?.remoteMcp?.activeToolCount ?? 0) > 0 ? (
                  <View style={[styles.dotSmall, { backgroundColor: tv.colors.success }]} />
                ) : null}
                <Text
                  style={[
                    styles.composerCapText,
                    (snapshot?.remoteMcp?.activeToolCount ?? 0) > 0
                      ? { color: tv.colors.brand }
                      : null,
                  ]}
                  numberOfLines={1}
                >
                  {(snapshot?.remoteMcp?.activeToolCount ?? 0) > 0
                    ? `MCP · ${snapshot?.remoteMcp?.activeToolCount}`
                    : '⌁ 节点'}
                </Text>
              </Pressable>
              <View style={styles.composerCapPill}>
                <Text style={styles.composerCapText} numberOfLines={1}>
                  {background?.connected
                    ? '后台屏'
                    : phone?.accessibilityConnected
                      ? '无障碍'
                      : '独立模式'}
                </Text>
              </View>
            </ScrollView>
          }
          onChangeText={handleDraftChange}
          onAddAttachment={() => setAttachSheetOpen(true)}
          onRemoveAttachment={handleRemoveAttachment}
          onSend={() => send()}
          onStop={() => void stop()}
        />

        <AgentScreenOffNotice />
      </View>

      {/* 4. 会话抽屉 Sheet */}
      <Modal
        visible={sessionsOpen}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setSessionsOpen(false)}
      >
        <View style={styles.sheetBackdrop}>
          <Pressable
            feedback="none"
            style={StyleSheet.absoluteFill}
            onPress={() => setSessionsOpen(false)}
            accessible={false}
          />
          <View style={styles.sheetCard}>
            <View style={styles.sheetHandle} />
            <View style={styles.sheetHeader}>
              <View>
                <Text style={styles.sheetTitle}>对话列表</Text>
                <Text style={styles.sheetSub}>共 {sessions.length} 个会话 · 本地持久化保留</Text>
              </View>
              <Pressable
                onPress={() => void createNewSession()}
                disabled={sessionControlsLocked}
                accessibilityRole="button"
                accessibilityLabel="在抽屉中新建对话"
                style={[styles.newSessionPill, sessionControlsLocked ? styles.muted : null]}
              >
                <Text style={styles.newSessionPillText}>＋ 新对话</Text>
              </Pressable>
            </View>

            <ScrollView style={styles.sheetScroll} keyboardShouldPersistTaps="handled">
              {sessions.map((session) => {
                const isActive = session.id === (sessionsState?.activeSessionId ?? 'default');
                const isRenaming = renamingSessionId === session.id;
                return (
                  <View key={session.id} style={[styles.sessionRow, isActive ? styles.sessionRowActive : null]}>
                    {isRenaming ? (
                      <View style={styles.renameRow}>
                        <TextInput
                          style={styles.renameInput}
                          value={renameTitle}
                          onChangeText={setRenameTitle}
                          placeholder="输入会话名称"
                          placeholderTextColor={tv.colors.textFaint}
                          maxLength={40}
                          accessibilityLabel="会话新名称"
                        />
                        <Pressable onPress={() => void commitRenameSession()} style={styles.smallActionInline}>
                          <Text style={styles.smallActionText}>保存</Text>
                        </Pressable>
                        <Pressable onPress={() => setRenamingSessionId(null)} style={styles.smallActionInline}>
                          <Text style={styles.sessionMeta}>取消</Text>
                        </Pressable>
                      </View>
                    ) : (
                      <View style={styles.sessionItemRow}>
                        <Pressable
                          onPress={() => {
                            if (!isActive && !sessionControlsLocked) void selectSession(session.id);
                          }}
                          disabled={sessionControlsLocked}
                          accessibilityRole="button"
                          accessibilityLabel={`切换到会话 ${session.title}`}
                          style={styles.sessionItemMain}
                        >
                          <Text
                            style={[styles.sessionItemTitle, isActive ? styles.sessionItemTitleActive : null]}
                            numberOfLines={1}
                          >
                            {isActive ? '● ' : ''}{session.title}
                          </Text>
                          <Text style={styles.sessionMeta} numberOfLines={1}>
                            {session.messageCount} 条 · {formatShortTime(session.updatedAt) || '新建'}
                            {session.compactedCount ? ` · 已压缩 ${session.compactedCount} 条` : ''}
                            {session.preview ? ` · ${session.preview}` : ''}
                          </Text>
                        </Pressable>
                        <Pressable
                          onPress={() => {
                            setRenamingSessionId(session.id);
                            setRenameTitle(session.title);
                          }}
                          disabled={sessionBusy || downgradeBlocked}
                          accessibilityRole="button"
                          accessibilityLabel={`重命名会话 ${session.title}`}
                          style={styles.smallActionInline}
                        >
                          <Text style={styles.smallActionText}>改名</Text>
                        </Pressable>
                        <Pressable
                          onPress={() => confirmDeleteSession(session)}
                          disabled={sessionControlsLocked}
                          accessibilityRole="button"
                          accessibilityLabel={`删除会话 ${session.title}`}
                          style={[styles.smallActionInline, sessionControlsLocked ? styles.muted : null]}
                        >
                          <Text style={styles.deleteSessionText}>删除</Text>
                        </Pressable>
                      </View>
                    )}
                  </View>
                );
              })}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* 5. 功能菜单 Sheet */}
      <Modal
        visible={menuOpen}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setMenuOpen(false)}
      >
        <View style={styles.sheetBackdrop}>
          <Pressable
            feedback="none"
            style={StyleSheet.absoluteFill}
            onPress={() => setMenuOpen(false)}
            accessible={false}
          />
          <View style={styles.sheetCard}>
            <View style={styles.sheetHandle} />
            <View style={styles.menuBrandHeader}>
              <RureaLiveAvatar variant="compact" size={28} active={running} />
              <View style={styles.menuBrandTextWrap}>
                <Text style={styles.sheetTitle}>Rurea 工作台</Text>
                <Text style={styles.sheetSub}>萤火剑意 · 随身执行与本机管家</Text>
              </View>
            </View>

            <Pressable
              onPress={() => {
                setMenuOpen(false);
                nav.push('AgentSettings');
              }}
              accessibilityRole="button"
              accessibilityLabel="打开模型与凭据设置"
              style={styles.menuRow}
            >
              <View style={styles.menuMain}>
                <Text style={styles.menuLabel}>模型与 API Key 设置</Text>
                <Text style={styles.menuDesc}>{modelBadge.text}</Text>
              </View>
              <View style={[styles.menuTag, configured ? styles.menuTagOk : styles.menuTagWarn]}>
                <Text style={[styles.menuTagText, configured ? styles.menuTagTextOk : styles.menuTagTextWarn]}>
                  {configured ? '已配置' : '待配置'}
                </Text>
              </View>
            </Pressable>

            <Pressable
              onPress={() => {
                setMenuOpen(false);
                nav.push('AgentNodes');
              }}
              accessibilityRole="button"
              accessibilityLabel="打开电脑节点与 MCP 管理"
              style={styles.menuRow}
            >
              <View style={styles.menuMain}>
                <Text style={styles.menuLabel}>电脑节点与 MCP</Text>
                <Text style={styles.menuDesc}>
                  {(snapshot?.remoteMcp?.activeToolCount ?? 0) > 0
                    ? `已启用 ${snapshot?.remoteMcp?.enabledNodes ?? 0} 个节点 · ${snapshot?.remoteMcp?.activeToolCount} 个远端工具`
                    : '按需挂载电脑工作区 / 编程 Agent 工具'}
                </Text>
              </View>
              <Text
                style={[
                  styles.menuArrow,
                  (snapshot?.remoteMcp?.activeToolCount ?? 0) > 0 ? { color: tv.colors.success } : null,
                ]}
              >
                {(snapshot?.remoteMcp?.activeToolCount ?? 0) > 0 ? '●' : '›'}
              </Text>
            </Pressable>

            <Pressable
              onPress={() => {
                setMenuOpen(false);
                nav.push('AgentWorkspace');
              }}
              accessibilityRole="button"
              accessibilityLabel="打开手机工作台"
              style={styles.menuRow}
            >
              <View style={styles.menuMain}>
                <Text style={styles.menuLabel}>手机工作台（文件 · 技能 · 提醒 · 自测）</Text>
                <Text style={styles.menuDesc}>脱离电脑与 API Key 也能浏览笔记、管技能与直测本机工具</Text>
              </View>
              <Text style={styles.menuArrow}>›</Text>
            </Pressable>

            <Pressable
              onPress={() => {
                setMenuOpen(false);
                nav.push('AgentMemory');
              }}
              accessibilityRole="button"
              accessibilityLabel="打开管家记忆"
              style={styles.menuRow}
            >
              <View style={styles.menuMain}>
                <Text style={styles.menuLabel}>管家记忆</Text>
                <Text style={styles.menuDesc}>查看与管理显式偏好、项目背景与事实笔记</Text>
              </View>
              <Text style={styles.menuArrow}>›</Text>
            </Pressable>

            <Pressable
              onPress={() => {
                setMenuOpen(false);
                nav.push('AgentHistory');
              }}
              accessibilityRole="button"
              accessibilityLabel="打开任务历史"
              style={styles.menuRow}
            >
              <View style={styles.menuMain}>
                <Text style={styles.menuLabel}>任务历史与核对</Text>
                <Text style={styles.menuDesc}>查看运行时间线、崩溃恢复与待核对记录</Text>
              </View>
              <Text style={styles.menuArrow}>›</Text>
            </Pressable>

            <Pressable
              onPress={() => {
                setMenuOpen(false);
                nav.push('BackgroundDisplay');
              }}
              accessibilityRole="button"
              accessibilityLabel="打开后台屏实验"
              style={styles.menuRow}
            >
              <View style={styles.menuMain}>
                <Text style={styles.menuLabel}>后台虚拟屏（Shizuku）</Text>
                <Text style={styles.menuDesc}>
                  {background?.connected ? `已连接 #${background.displayId}` : '未连接 · 点击管理或查看画面'}
                </Text>
              </View>
              <Text style={[styles.menuArrow, background?.connected ? { color: tv.colors.success } : null]}>
                {background?.connected ? '●' : '›'}
              </Text>
            </Pressable>

            <View style={styles.menuThemeSection}>
              <Text style={styles.menuThemeTitle}>外观主题</Text>
              <SlideSegmented<ThemeMode>
                compact
                options={QUICK_THEME_OPTIONS}
                value={tv.mode === 'system' ? 'warm' : tv.mode}
                onChange={(next) => tv.setMode(next)}
                accessibilityLabel="快速切换外观主题"
              />
            </View>

            {thread.length > 0 ? (
              <Pressable
                onPress={clearThread}
                accessibilityRole="button"
                accessibilityLabel="清空本机对话"
                style={[styles.menuRow, styles.menuDangerRow]}
              >
                <Text style={styles.menuDangerText}>清空当前对话</Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      </Modal>

      <AgentModelEffortSheet
        visible={modelSheetOpen}
        profilesState={profilesState}
        busy={modelSheetBusy}
        compacting={compacting}
        error={modelSheetError}
        estimatedTokens={activeSession?.estimatedTokens ?? snapshot?.estimatedContextTokens ?? null}
        resumeHint={failoverRunId ? '切换备用模型并从最近断点续跑' : null}
        onSelectProfile={(id) => void switchQuickProfile(id)}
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
    </KeyboardAvoidingView>
  );
}

function LiveReply({
  bubble,
  latestEventSummary,
  active,
  stopDisabled,
  reduceMotion,
  onStop,
  onAdvance,
}: {
  bubble: StreamingBubbleState;
  latestEventSummary: string | null;
  active: boolean;
  stopDisabled: boolean;
  reduceMotion: boolean;
  onStop: () => void;
  onAdvance: () => void;
}) {
  const targetLen = bubble.targetText.length;
  const instantReveal = reduceMotion || bubble.mode === 'settling' || bubble.mode === 'stopping';
  const [revealedLen, setRevealedLen] = useState(() => advanceRevealedLength(0, targetLen, instantReveal));
  const text = instantReveal ? bubble.targetText : safeSlice(bubble.targetText, revealedLen);

  useEffect(() => {
    if (instantReveal || revealedLen > targetLen) {
      setRevealedLen(targetLen);
      return;
    }
    if (!active || revealedLen === targetLen) return;
    const timer = setTimeout(() => {
      if (isAppForeground()) {
        setRevealedLen((current) => advanceRevealedLength(current, targetLen, false));
      }
    }, TYPEWRITER_TICK_MS);
    return () => clearTimeout(timer);
  }, [active, instantReveal, revealedLen, targetLen]);

  useEffect(() => {
    if (active && text.length > 0) onAdvance();
  }, [active, onAdvance, text.length]);

  if (bubble.mode === 'hidden') return null;
  return (
    <AgentStreamingBubble
      mode={bubble.mode}
      statusLabel={latestEventSummary && bubble.mode === 'working'
        ? `${bubble.statusLabel} · ${latestEventSummary}`
        : bubble.statusLabel}
      text={text}
      showCursor={bubble.showCursor}
      canStop={bubble.canStop}
      stopDisabled={stopDisabled}
      reduceMotion={reduceMotion || !active}
      onStop={onStop}
    />
  );
}

function ButlerApprovalCard({
  pending,
  active,
  busy,
  backgroundBusy,
  onDecide,
  onRetryBackground,
}: {
  pending: AgentApproval;
  active: boolean;
  busy: boolean;
  backgroundBusy: boolean;
  onDecide: (approval: AgentApproval, allow: boolean) => Promise<void>;
  onRetryBackground: () => Promise<void>;
}) {
  const [approvalNow, setApprovalNow] = useState(() => Date.now());
  const allowBlocked = isApprovalAllowBlocked(pending);

  useEffect(() => {
    if (!active) return;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      if (!isAppForeground()) return;
      const now = Date.now();
      setApprovalNow(now);
      const remaining = approvalRemainingMs(pending, now);
      if (remaining) timer = setTimeout(tick, ((remaining - 1) % 1000) + 1);
    };
    tick();
    return () => clearTimeout(timer);
  }, [active, pending.expiresAt]);

  return (
    <AgentApprovalCard
      approval={pending}
      busy={busy}
      backgroundBusy={backgroundBusy}
      allowDisabled={isApprovalAllowDisabled(pending, approvalNow)}
      approvalExpired={isApprovalExpired(pending, approvalNow)}
      allowBlocked={allowBlocked}
      countdownText={formatApprovalCountdown(pending, approvalNow)}
      expiredWarningText="审批已超时失效，本次操作不会执行。"
      backgroundBlockedText={`${APPROVAL_BACKGROUND_LOST_TEXT}先重试后台屏，或拒绝这次操作。`}
      onAllow={() => void onDecide(pending, true)}
      onReject={() => void onDecide(pending, false)}
      onRetryBackground={allowBlocked ? () => void onRetryBackground() : undefined}
    />
  );
}

type HistoryRowProps = {
  message: AgentThreadMessage;
  styles: ReturnType<typeof makeStyles>;
  onSaveToMemory?: (message: AgentThreadMessage) => void;
};

const ThreadHistory = React.memo(function ThreadHistory({
  thread,
  styles,
  onSaveToMemory,
}: Omit<HistoryRowProps, 'message'> & { thread: AgentThreadMessage[] }) {
  return (
    <>
      {thread.map((message, index) => {
        const Bubble = message.role === 'user' ? UserBubble : AssistantBubble;
        return (
          <Bubble
            key={`${message.at}-${index}`}
            message={message}
            styles={styles}
            onSaveToMemory={onSaveToMemory}
          />
        );
      })}
    </>
  );
});

const UserBubble = React.memo(function UserBubble({ message, styles, onSaveToMemory }: HistoryRowProps) {
  const handleSave = useCallback(() => onSaveToMemory?.(message), [message, onSaveToMemory]);
  return (
    <View style={styles.userRow}>
      {message.attachments?.length ? <AgentMessageAttachments attachments={message.attachments} /> : null}
      {message.text.trim().length > 0 ? (
        <View style={styles.userBubble}>
          <Text style={styles.userText} selectable>{message.text}</Text>
        </View>
      ) : null}
      {onSaveToMemory ? (
        <Pressable
          onPress={handleSave}
          accessibilityRole="button"
          accessibilityLabel="将我的消息存为记忆"
          hitSlop={6}
          style={styles.bubbleSaveBtn}
        >
          <Text style={styles.bubbleSaveText}>存为记忆</Text>
        </Pressable>
      ) : null}
    </View>
  );
});

const AssistantBubble = React.memo(function AssistantBubble({ message, styles, onSaveToMemory }: HistoryRowProps) {
  const { text } = message;
  const handleSave = useCallback(() => onSaveToMemory?.(message), [message, onSaveToMemory]);
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    },
    [],
  );

  const handleCopy = useCallback(() => {
    if (!copyTextToClipboard(text)) return;
    setCopied(true);
    if (copyTimer.current) clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopied(false), 1500);
  }, [text]);

  return (
    <View style={styles.assistantRow}>
      <View style={styles.assistantEditorial}>
        <View style={styles.assistantHeader}>
          <Image source={RUREA_AVATAR_STATIC} style={styles.historyAvatar} resizeMode="cover" />
          <Text style={styles.assistantLabel}>Rurea</Text>
        </View>
        <MarkdownView text={text} inset={false} />
        <View style={styles.assistantActions}>
          <Pressable
            onPress={handleCopy}
            accessibilityRole="button"
            accessibilityLabel="复制回复全文"
            hitSlop={6}
            style={styles.bubbleSaveBtn}
          >
            <Text style={[styles.bubbleSaveText, copied ? styles.bubbleCopiedText : null]}>
              {copied ? '✓ 已复制' : '复制'}
            </Text>
          </Pressable>
          {onSaveToMemory ? (
            <Pressable
              onPress={handleSave}
              accessibilityRole="button"
              accessibilityLabel="将管家回复存为记忆"
              hitSlop={6}
              style={styles.bubbleSaveBtn}
            >
              <Text style={styles.bubbleSaveText}>存为记忆</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    </View>
  );
});

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: C.bg },
    topBar: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: tv.layout.screenPadding,
      paddingBottom: 10,
      backgroundColor: C.bg,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: C.border,
      gap: 10,
    },
    sessionPill: {
      flexShrink: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
      minHeight: 36,
      paddingLeft: 5,
      paddingRight: 11,
      borderRadius: tv.radius.pill,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    sessionPillTitle: { color: C.text, fontSize: tv.type.sm, fontWeight: '600', maxWidth: 190 },
    sessionPillMeta: { color: C.textTertiary, fontSize: 11 },
    topBarRight: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    iconBtn: {
      width: 36,
      height: 36,
      borderRadius: 18,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    iconBtnPlus: { color: C.text, fontSize: 17, fontWeight: '500' },
    iconBtnMore: { color: C.text, fontSize: 16, fontWeight: '700' },
    bgHeaderDot: {
      position: 'absolute',
      top: 6,
      right: 6,
      width: 6,
      height: 6,
      borderRadius: 3,
      backgroundColor: C.success,
    },
    bodyWrap: { flex: 1, position: 'relative' },
    scroll: { flex: 1 },
    messages: { paddingTop: tv.space.xs, paddingBottom: tv.space.xl },
    systemCardWrap: { paddingHorizontal: tv.layout.screenPadding, marginTop: tv.space.md },
    bubbleSaveBtn: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: tv.radius.xs },
    bubbleSaveText: { color: C.textTertiary, fontSize: tv.type.micro + 0.5, fontWeight: '500' },
    bubbleCopiedText: { color: C.brand },
    memoryToastRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
    draftKindRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: tv.space.sm },
    draftChip: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: tv.radius.pill,
      backgroundColor: C.fillControl,
    },
    draftChipActive: { backgroundColor: C.brandWash },
    draftChipText: { color: C.textSecondary, fontSize: tv.type.micro + 0.5 },
    draftChipTextActive: { color: C.brand, fontWeight: '600' },
    draftInput: {
      backgroundColor: C.bg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      borderRadius: tv.radius.sm,
      color: C.text,
      fontSize: tv.type.xs,
      paddingHorizontal: tv.space.sm,
      paddingVertical: 8,
      marginTop: tv.space.sm,
    },
    draftValueInput: { minHeight: 68, textAlignVertical: 'top' },
    userRow: { paddingHorizontal: tv.layout.screenPadding, marginTop: tv.space.lg, alignItems: 'flex-end' },
    userBubble: {
      maxWidth: '84%',
      paddingHorizontal: tv.space.lg,
      paddingVertical: tv.space.sm + 2,
      borderRadius: tv.radius.bubble,
      backgroundColor: C.bubbleUser,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.bubbleUserBorder,
    },
    userText: { color: C.text, fontSize: tv.type.base, lineHeight: tv.type.base * 1.48 },
    assistantRow: { paddingHorizontal: tv.layout.screenPadding, marginTop: tv.space.lg, alignItems: 'flex-start' },
    assistantEditorial: { width: '100%', paddingHorizontal: tv.layout.assistantInset },
    assistantHeader: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 },
    historyAvatar: { width: 18, height: 18, borderRadius: 9, backgroundColor: C.brandWash },
    assistantLabel: {
      color: C.textSecondary,
      fontFamily: SERIF_FONT,
      fontSize: tv.type.xs,
      fontWeight: '600',
      letterSpacing: 0.4,
    },
    assistantActions: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4, marginLeft: -8 },
    systemCard: {
      marginHorizontal: tv.layout.screenPadding,
      marginTop: tv.space.md,
      padding: tv.space.lg,
      borderRadius: tv.radius.lg,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    attentionCard: { borderColor: C.warning },
    setupCard: { borderColor: C.accent },
    errorCard: { borderColor: C.danger },
    systemTitle: { color: C.text, fontSize: tv.type.sm, fontWeight: '600' },
    systemText: { color: C.text, fontSize: tv.type.sm, lineHeight: tv.type.sm * 1.5, marginTop: tv.space.xs },
    systemHint: { color: C.textTertiary, fontSize: tv.type.xs, lineHeight: tv.type.xs * 1.5, marginTop: tv.space.xs },
    smallAction: { alignSelf: 'flex-start', paddingVertical: 8, paddingHorizontal: 10 },
    smallActionText: { color: C.accentBright, fontSize: tv.type.sm, fontWeight: '600' },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: tv.space.md },
    brandBtn: {
      alignSelf: 'flex-start',
      minHeight: 42,
      paddingHorizontal: 16,
      borderRadius: tv.radius.md,
      backgroundColor: C.brand,
      alignItems: 'center',
      justifyContent: 'center',
    },
    brandBtnText: { color: C.onBrand, fontSize: tv.type.sm, fontWeight: '600' },
    secondaryBtn: {
      alignSelf: 'flex-start',
      minHeight: 42,
      paddingHorizontal: 14,
      borderRadius: tv.radius.md,
      backgroundColor: C.fillControl,
      alignItems: 'center',
      justifyContent: 'center',
    },
    secondaryText: { color: C.text, fontSize: tv.type.sm, fontWeight: '500' },
    dangerBtn: {
      alignSelf: 'flex-start',
      minHeight: 42,
      paddingHorizontal: 14,
      borderRadius: tv.radius.md,
      backgroundColor: C.dangerWash,
      alignItems: 'center',
      justifyContent: 'center',
    },
    dangerText: { color: C.danger, fontSize: tv.type.sm, fontWeight: '500' },
    queueWrap: { paddingHorizontal: tv.layout.screenPadding, marginTop: tv.space.md },
    queueChip: {
      paddingHorizontal: tv.space.md,
      paddingVertical: tv.space.sm + 2,
      borderRadius: tv.radius.md,
      backgroundColor: C.accentWash,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.accentDim,
    },
    queueTitle: { color: C.accentBright, fontSize: tv.type.xs, fontWeight: '600' },
    queueLine: { color: C.text, fontSize: tv.type.xs, lineHeight: tv.type.xs * 1.5, marginTop: 2 },
    queueHint: { color: C.textTertiary, fontSize: tv.type.micro, marginTop: 4 },
    bgRecovery: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      marginHorizontal: tv.layout.screenPadding,
      marginBottom: tv.space.xs + 2,
      padding: tv.space.sm,
      borderRadius: tv.radius.md,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.warning,
    },
    bgRecoveryText: { flex: 1 },
    bgRecoveryTitle: { color: C.warning, fontSize: tv.type.xs, fontWeight: '600' },
    bgRecoveryHint: { color: C.textSecondary, fontSize: tv.type.micro, lineHeight: tv.type.micro * 1.4, marginTop: 2 },
    bgRecoveryAction: {
      minHeight: 32,
      paddingHorizontal: 10,
      borderRadius: tv.radius.sm,
      backgroundColor: C.fillControl,
      alignItems: 'center',
      justifyContent: 'center',
    },
    bgRecoveryActionText: { color: C.text, fontSize: tv.type.micro + 0.5, fontWeight: '500' },
    bgPipWrap: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      marginHorizontal: tv.layout.screenPadding,
      marginBottom: tv.space.xs + 2,
      padding: 8,
      borderRadius: tv.radius.md,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    bgPip: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10 },
    bgPipThumb: { width: 34, height: 60, borderRadius: tv.radius.xs + 2, backgroundColor: '#000' },
    bgPipThumbEmpty: { alignItems: 'center', justifyContent: 'center' },
    bgPipText: { flex: 1 },
    bgPipTitle: { color: C.text, fontSize: tv.type.xs, fontWeight: '600' },
    bgPipHint: { color: C.textTertiary, fontSize: tv.type.micro, lineHeight: tv.type.micro * 1.4, marginTop: 2 },
    bgPipStop: {
      minHeight: 32,
      paddingHorizontal: 10,
      borderRadius: tv.radius.sm,
      backgroundColor: C.fillControl,
      alignItems: 'center',
      justifyContent: 'center',
    },
    bgPipStopText: { color: C.textSecondary, fontSize: tv.type.xs, fontWeight: '500' },
    composerFooterScroll: { flexShrink: 1, flexGrow: 0 },
    composerFooterLeft: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 4, paddingRight: 6 },
    composerModelPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      minHeight: 30,
      maxWidth: 185,
      paddingHorizontal: 10,
      borderRadius: tv.radius.pill,
      backgroundColor: C.bgRaised,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    dotSmall: { width: 6, height: 6, borderRadius: 3 },
    composerModelText: { color: C.text, fontSize: tv.type.xs, fontWeight: '500', flexShrink: 1 },
    composerCapPill: {
      minHeight: 30,
      paddingHorizontal: 9,
      borderRadius: tv.radius.pill,
      backgroundColor: C.bgRaised,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      justifyContent: 'center',
    },
    composerCapPillActive: {
      backgroundColor: C.brandWash,
      borderColor: C.accentDim,
    },
    composerCapText: { color: C.textTertiary, fontSize: tv.type.micro + 0.5, fontWeight: '500' },
    sheetBackdrop: {
      flex: 1,
      justifyContent: 'flex-end',
      backgroundColor: C.scrim,
      padding: tv.space.md,
      paddingBottom: tv.space.xl,
    },
    sheetCard: {
      backgroundColor: C.surfaceElevated,
      borderRadius: tv.radius.xl,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      paddingBottom: tv.space.md,
      maxHeight: '78%',
      overflow: 'hidden',
    },
    sheetHandle: {
      alignSelf: 'center',
      width: 36,
      height: 4,
      borderRadius: 2,
      backgroundColor: C.borderStrong,
      marginTop: tv.space.sm,
    },
    sheetHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: tv.space.lg,
      paddingTop: tv.space.md,
      paddingBottom: tv.space.sm,
    },
    sheetTitle: { color: C.text, fontFamily: SERIF_FONT, fontSize: tv.type.base, fontWeight: '700', letterSpacing: 0.3 },
    sheetSub: { color: C.textTertiary, fontSize: tv.type.micro + 0.5, marginTop: 2 },
    newSessionPill: {
      minHeight: 34,
      paddingHorizontal: 12,
      borderRadius: tv.radius.pill,
      backgroundColor: C.brand,
      alignItems: 'center',
      justifyContent: 'center',
    },
    newSessionPillText: { color: C.onBrand, fontSize: tv.type.xs, fontWeight: '600' },
    sheetScroll: { paddingHorizontal: tv.space.md, paddingTop: tv.space.xs },
    sessionRow: {
      paddingHorizontal: 12,
      paddingVertical: 10,
      borderRadius: tv.radius.md,
      backgroundColor: C.bgRaised,
      marginBottom: 8,
    },
    sessionRowActive: { backgroundColor: C.brandWash },
    sessionItemRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    sessionItemMain: { flex: 1 },
    sessionItemTitle: { color: C.text, fontSize: tv.type.sm, fontWeight: '600' },
    sessionItemTitleActive: { color: C.brand },
    sessionMeta: { color: C.textTertiary, fontSize: tv.type.micro, marginTop: 2 },
    smallActionInline: { paddingHorizontal: 8, paddingVertical: 5, borderRadius: tv.radius.xs },
    deleteSessionText: { color: C.danger, fontSize: tv.type.xs },
    renameRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    renameInput: {
      flex: 1,
      backgroundColor: C.bg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      borderRadius: tv.radius.xs,
      color: C.text,
      fontSize: tv.type.xs,
      paddingHorizontal: 8,
      paddingVertical: 6,
    },
    menuBrandHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingHorizontal: tv.space.lg,
      paddingTop: tv.space.md,
      paddingBottom: tv.space.sm,
    },
    menuBrandTextWrap: { flex: 1 },
    menuRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: tv.space.lg,
      paddingVertical: 13,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: C.border,
      gap: 10,
    },
    menuMain: { flex: 1 },
    menuLabel: { color: C.text, fontSize: tv.type.sm + 0.5, fontWeight: '600' },
    menuDesc: { color: C.textTertiary, fontSize: tv.type.xs, marginTop: 2 },
    menuArrow: { color: C.textTertiary, fontSize: 18, fontWeight: '600' },
    menuTag: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: tv.radius.pill },
    menuTagOk: { backgroundColor: C.successWash },
    menuTagWarn: { backgroundColor: C.warningWash },
    menuTagText: { fontSize: tv.type.micro, fontWeight: '600' },
    menuTagTextOk: { color: C.success },
    menuTagTextWarn: { color: C.warning },
    menuThemeSection: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: C.border,
      paddingHorizontal: tv.space.lg,
      paddingTop: tv.space.md,
      paddingBottom: tv.space.sm,
      gap: 8,
    },
    menuThemeTitle: { color: C.textTertiary, fontSize: tv.type.xs, fontWeight: '600' },
    menuDangerRow: { justifyContent: 'center' },
    menuDangerText: { color: C.danger, fontSize: tv.type.sm, fontWeight: '600' },
    usagePillWrap: {
      flexDirection: 'row',
      justifyContent: 'flex-start',
      marginBottom: tv.space.xs,
    },
    usagePill: {
      paddingHorizontal: 9,
      paddingVertical: 3,
      borderRadius: tv.radius.pill,
      backgroundColor: C.fillControl,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    usagePillText: {
      color: C.textTertiary,
      fontSize: tv.type.micro,
      fontFamily: 'monospace',
    },
    runtimeNoticePill: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: tv.radius.pill,
      backgroundColor: C.fillControl,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    runtimeNoticeText: {
      color: C.textSecondary,
      fontSize: tv.type.micro,
    },
    failoverBtn: {
      alignSelf: 'flex-start',
      marginLeft: tv.layout.screenPadding,
      marginTop: 6,
      marginBottom: tv.space.xs,
      paddingHorizontal: 12,
      paddingVertical: 7,
      borderRadius: tv.radius.sm,
      backgroundColor: C.brandWash,
    },
    failoverBtnText: {
      color: C.brand,
      fontSize: tv.type.xs,
      fontWeight: '600',
    },
    muted: { opacity: 0.5 },
  });
}
