import { useCallback, useRef } from 'react';
import { AppState } from 'react-native';

import type { PickedAgentAttachmentItem } from '../components/AgentAttachmentSheet';
import { dataNotice } from '../components/OnboardingFlow';
import {
  agentClient,
  type AgentApproval,
  type AgentAttachment,
  type AgentModelSettings,
  type AgentQueuedTask,
  type AgentSessionsState,
  type AgentSessionSummary,
  type AgentSkill,
  type AgentSnapshot,
  type AgentStorageStatus,
  type AgentThinkingEffort,
  type AgentThreadMessage,
  type AgentWebSearchMode,
  type BackgroundDisplayStatus,
} from '../core/agent';
import { isApprovalAllowDisabled } from '../core/agentApproval';
import { extractAgentError, type AgentRecoveryActionId } from '../core/agentRecovery';
import { applySkillToDraft, canUseSkillInBuddy } from '../core/agentSkills';
import {
  selectAgentProfile,
  selectAgentProfileModel,
  setAgentThinkingEffort,
  setAgentWebSearchMode,
  setBackgroundFrameLocal,
  setSessionsLocal,
} from '../core/agentStore';
import { mergeCapsuleAttachments } from '../core/capsuleDraft';
import { clearThreadDraft, getThreadDraft, saveThreadDraft } from '../core/draftStore';
import { appendVoiceTranscript } from '../core/voiceHold';
import { haptic } from '../design/haptics';
import { startCall, supportsCall } from '../rurea/voiceCallStore';

const isAppForeground = () => AppState.currentState === 'active';

export function describeBackgroundIssue(background: BackgroundDisplayStatus | null): {
  title: string;
  hint: string;
  action: string;
} {
  if (!background) return { title: '', hint: '', action: '重试' };
  const title =
    background.state === 'wireless_setup_required'
      ? '副屏需要首次配对授权'
      : background.state === 'wireless_connect_required'
        ? '无线调试未开启'
        : !background.shizukuRunning && !background.builtinPaired && !background.builtinAvailable
          ? background.installed
            ? '副屏助手未运行'
            : '副屏尚未配置'
          : !background.permissionGranted && background.shizukuRunning
            ? background.state === 'permission_revoked'
              ? '副屏授权已撤销'
              : '需要授权副屏助手'
            : '后台屏不可用';
  const hint =
    background.state === 'wireless_setup_required'
      ? '在后台副屏设置中完成一次无线配对，Rurea 就能按需打开后台小窗。'
      : background.state === 'wireless_connect_required'
        ? '请在开发者选项里打开无线调试，再重试。'
        : !background.shizukuRunning && !background.builtinPaired && !background.builtinAvailable
          ? background.installed
            ? '打开副屏助手，或者在后台副屏设置中使用配对码。'
            : '请在后台副屏设置中使用配对码。'
          : !background.permissionGranted && background.shizukuRunning
            ? background.state === 'permission_denied'
              ? '上一次授权被拒绝。重新授权后会自动创建后台屏。'
              : '副屏助手的授权已被撤销。重新授权后会自动恢复，任务不会切回主屏。'
            : '可在后台副屏设置中重试或查看诊断。';
  const action =
    background.state === 'wireless_setup_required'
      ? '去设置'
      : !background.shizukuRunning && !background.builtinPaired && !background.builtinAvailable
        ? background.installed
          ? '打开副屏助手'
          : '去设置'
        : !background.permissionGranted && background.shizukuRunning
          ? '重新授权'
          : '重试';
  return { title, hint, action };
}

export function useAgentButlerActions(params: {
  voiceCalls: boolean;
  maxDraft: number;
  maxStagedAttachments: number;
  draft: string;
  setDraft: React.Dispatch<React.SetStateAction<string>>;
  stagedAttachments: AgentAttachment[];
  setStagedAttachments: React.Dispatch<React.SetStateAction<AgentAttachment[]>>;
  liveComposerRef: React.MutableRefObject<{ text: string; files: AgentAttachment[] }>;
  currentHistoryRef: React.MutableRefObject<AgentThreadMessage[]>;
  selectedThreadRef: React.MutableRefObject<string | null>;
  snapshotReadIdRef: React.MutableRefObject<number>;
  backgroundReadIdRef: React.MutableRefObject<number>;
  phaseRef: React.MutableRefObject<AgentSnapshot['phase']>;
  snapshot: AgentSnapshot | null;
  setSnapshot: (update: React.SetStateAction<AgentSnapshot | null>) => void;
  setThread: React.Dispatch<React.SetStateAction<AgentThreadMessage[]>>;
  setSearchWindow: React.Dispatch<
    React.SetStateAction<{ anchor: string; rows: AgentThreadMessage[] } | null>
  >;
  sessionsState: AgentSessionsState | null;
  setSessionsState: React.Dispatch<React.SetStateAction<AgentSessionsState | null>>;
  settings: AgentModelSettings | null;
  background: BackgroundDisplayStatus | null;
  storageStatus: AgentStorageStatus | null;
  consentRef: React.MutableRefObject<boolean | null>;
  running: boolean;
  downgradeBlocked: boolean;
  busy: boolean;
  stagingBusy: boolean;
  sessionBusy: boolean;
  compacting: boolean;
  failoverRunId: string | null;
  runFailureKey: string | null;
  patchUi: (patch: Record<string, unknown>) => void;
  bumpComposerFocus: () => void;
  setModelSheet: React.Dispatch<
    React.SetStateAction<{ open: boolean; busy: boolean; error: string | null; failoverRunId: string | null }>
  >;
  dismissRunErrorKey: (key: string) => void;
  clearDismissedBgState: () => void;
  setFollowing: (follow: boolean) => void;
  markFollowingStartOfSend: () => void;
  persistCurrentDraft: (text: string, files: AgentAttachment[]) => void;
  acceptStaged: (origin: string | null, items: AgentAttachment[]) => void;
  showSession: (next: AgentSessionsState) => void;
  updateBackground: (next: BackgroundDisplayStatus) => void;
  reportError: (source: 'read' | 'action', failure: unknown) => void;
  clearError: () => void;
  agreeConsent: () => void;
  refresh: () => Promise<void>;
  refreshSettings: () => Promise<void>;
  refreshThread: () => Promise<void>;
  refreshSessions: () => Promise<void>;
  refreshPhone: () => Promise<void>;
  refreshBackground: () => Promise<void>;
  refreshSkills: () => Promise<void>;
  showDialog: (
    title: string,
    message: string,
    buttons?: Array<{ text: string; style?: 'cancel' | 'destructive' | 'default'; onPress?: () => void }>,
  ) => void;
  nav: { push: (screen: string, params?: Record<string, unknown>) => void };
}) {
  const {
    voiceCalls,
    maxDraft,
    maxStagedAttachments,
    draft,
    setDraft,
    stagedAttachments,
    setStagedAttachments,
    liveComposerRef,
    currentHistoryRef,
    selectedThreadRef,
    snapshotReadIdRef,
    backgroundReadIdRef,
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
    busy,
    stagingBusy,
    sessionBusy,
    compacting,
    failoverRunId,
    runFailureKey,
    patchUi,
    bumpComposerFocus,
    setModelSheet,
    dismissRunErrorKey,
    clearDismissedBgState,
    setFollowing,
    markFollowingStartOfSend,
    persistCurrentDraft,
    acceptStaged,
    showSession,
    updateBackground,
    reportError,
    clearError,
    agreeConsent,
    refresh,
    refreshSettings,
    refreshThread,
    refreshSessions,
    refreshPhone,
    refreshBackground,
    refreshSkills,
    showDialog,
    nav,
  } = params;

  const decidingRef = useRef(false);
  const queueActionBusyRef = useRef(false);

  // Quick model / effort / web search actions via agentStore
  const selectQuickEffort = useCallback(
    async (effort: AgentThinkingEffort) => {
      setModelSheet((prev) => ({ ...prev, busy: true, error: null }));
      try {
        await setAgentThinkingEffort(effort);
      } catch (failure) {
        setModelSheet((prev) => ({ ...prev, error: String((failure as Error)?.message ?? failure) }));
      } finally {
        setModelSheet((prev) => ({ ...prev, busy: false }));
      }
    },
    [setModelSheet],
  );

  const selectQuickWebSearchMode = useCallback(
    async (mode: AgentWebSearchMode) => {
      setModelSheet((prev) => ({ ...prev, busy: true, error: null }));
      try {
        await setAgentWebSearchMode(mode);
      } catch (failure) {
        setModelSheet((prev) => ({ ...prev, error: String((failure as Error)?.message ?? failure) }));
      } finally {
        setModelSheet((prev) => ({ ...prev, busy: false }));
      }
    },
    [setModelSheet],
  );

  const switchQuickProfileModel = useCallback(
    async (profileId: string, modelId: string) => {
      setModelSheet((prev) => ({ ...prev, busy: true, error: null }));
      try {
        await selectAgentProfileModel(profileId, modelId);
        await refreshSessions();
        if (failoverRunId) {
          setModelSheet((prev) => ({ ...prev, failoverRunId: null, open: false }));
          setSnapshot(await agentClient.resumeRun(failoverRunId));
          await Promise.all([refreshThread(), refreshSessions()]);
        }
      } catch (failure) {
        setModelSheet((prev) => ({ ...prev, error: String((failure as Error)?.message ?? failure) }));
      } finally {
        setModelSheet((prev) => ({ ...prev, busy: false }));
      }
    },
    [failoverRunId, refreshSessions, refreshThread, setModelSheet, setSnapshot],
  );

  const switchQuickProfile = useCallback(
    async (profileId: string) => {
      setModelSheet((prev) => ({ ...prev, busy: true, error: null }));
      try {
        await selectAgentProfile(profileId);
        await refreshSessions();
        if (failoverRunId) {
          setModelSheet((prev) => ({ ...prev, failoverRunId: null, open: false }));
          setSnapshot(await agentClient.resumeRun(failoverRunId));
          await Promise.all([refreshThread(), refreshSessions()]);
        }
      } catch (failure) {
        setModelSheet((prev) => ({ ...prev, error: String((failure as Error)?.message ?? failure) }));
      } finally {
        setModelSheet((prev) => ({ ...prev, busy: false }));
      }
    },
    [failoverRunId, refreshSessions, refreshThread, setModelSheet, setSnapshot],
  );

  // Composer / skill / attachments
  const handleDraftChange = useCallback(
    (next: string) => {
      setDraft(next);
      persistCurrentDraft(next, liveComposerRef.current.files);
      if (!next.startsWith('/')) patchUi({ slashTrayOpen: false });
    },
    [liveComposerRef, patchUi, persistCurrentDraft, setDraft],
  );

  const handleSelectSkill = useCallback(
    async (skill: AgentSkill) => {
      const threadId = selectedThreadRef.current;
      if (!threadId) {
        await refreshSessions();
        void refreshSkills();
        return;
      }
      try {
        const state = await agentClient.sessions();
        if (state.activeSessionId !== threadId || selectedThreadRef.current !== threadId) {
          void refreshSkills();
          return;
        }
        const activeItem = state.sessions.find((session) => session.id === state.activeSessionId);
        const buddyId = activeItem?.buddyId ?? null;
        const visibleSkills = await agentClient.listSkillsForBuddy(buddyId);
        if (state.activeSessionId !== threadId || selectedThreadRef.current !== threadId) {
          void refreshSkills();
          return;
        }
        const currentSkill = visibleSkills.find((row) => row.id === skill.id);
        if (!currentSkill || !canUseSkillInBuddy(currentSkill, buddyId)) {
          void refreshSkills();
          reportError('action', new Error('此技能未启用，或当前对话不可见'));
          return;
        }
        const nextDraft = applySkillToDraft(currentSkill, liveComposerRef.current.text);
        persistCurrentDraft(nextDraft, liveComposerRef.current.files);
        setDraft(nextDraft);
        patchUi({ slashTrayOpen: false });
      } catch (failure) {
        reportError('action', failure);
      }
    },
    [liveComposerRef, patchUi, persistCurrentDraft, refreshSessions, refreshSkills, reportError, selectedThreadRef, setDraft],
  );

  const stagePickedItems = useCallback(
    async (items: PickedAgentAttachmentItem[]) => {
      if (items.length === 0) return;
      const room = maxStagedAttachments - stagedAttachments.length;
      if (room <= 0) {
        reportError('action', new Error(`单条消息最多添加 ${maxStagedAttachments} 个附件`));
        return;
      }
      const batch = items.slice(0, room);
      if (items.length > room) {
        reportError('action', new Error(`已截取前 ${room} 个附件（单次上限 ${maxStagedAttachments} 个）`));
      } else {
        clearError();
      }
      patchUi({ stagingBusy: true });
      try {
        const origin = selectedThreadRef.current;
        const staged = await agentClient.stageAttachments(batch);
        acceptStaged(origin, staged);
      } catch (failure) {
        reportError('action', failure);
      } finally {
        patchUi({ stagingBusy: false });
      }
    },
    [acceptStaged, clearError, maxStagedAttachments, patchUi, reportError, selectedThreadRef, stagedAttachments.length],
  );

  const handleRemoveAttachment = useCallback(
    (id: string) => {
      setStagedAttachments((prev) => {
        const next = prev.filter((item) => item.id !== id);
        persistCurrentDraft(liveComposerRef.current.text, next);
        return next;
      });
      void agentClient.removeStagedAttachment(id).catch(() => undefined);
    },
    [liveComposerRef, persistCurrentDraft, setStagedAttachments],
  );

  // Send / queue / voice
  const submitGoal = useCallback(
    (rawGoal: string, clearMatchingDraft: boolean, attachmentsToSend: readonly AgentAttachment[] = []) => {
      const text = rawGoal.trim();
      if ((!text && attachmentsToSend.length === 0) || busy || stagingBusy) return;
      if (storageStatus?.downgradeBlocked) {
        reportError('action', new Error('STORAGE_DOWNGRADE_BLOCKED'));
        return;
      }
      if (!consentRef.current) {
        showDialog('发送前，请确认数据说明', dataNotice, [
          { text: '稍后', style: 'cancel' },
          { text: '同意', onPress: agreeConsent },
        ]);
        return;
      }
      if (!settings?.hasKey || !settings.model) {
        nav.push('AgentSettings', { page: 'model' });
        return;
      }
      markFollowingStartOfSend();
      patchUi({ busy: true });
      clearError();
      void (async () => {
        try {
          const origin = selectedThreadRef.current;
          const nextSnapshot = origin
            ? await agentClient.startInThread(origin, text, attachmentsToSend)
            : attachmentsToSend.length > 0
              ? await agentClient.startCloudWithAttachments(text, attachmentsToSend)
              : await agentClient.startCloud(text);
          if (nextSnapshot.threadId && selectedThreadRef.current !== nextSnapshot.threadId) return;
          setSnapshot(nextSnapshot);
          if (clearMatchingDraft) {
            let remainingText = liveComposerRef.current.text;
            let remainingFiles = liveComposerRef.current.files;
            if (remainingText.trim() === text) {
              remainingText = '';
              setDraft('');
            }
            if (attachmentsToSend.length > 0) {
              const sentIds = new Set(attachmentsToSend.map((a) => a.id));
              remainingFiles = remainingFiles.filter((a) => !sentIds.has(a.id));
              setStagedAttachments(remainingFiles);
            }
            liveComposerRef.current = { text: remainingText, files: remainingFiles };
            const targetThread = origin ?? nextSnapshot.threadId ?? null;
            if (targetThread) {
              if (!remainingText && remainingFiles.length === 0) {
                void clearThreadDraft(targetThread);
              } else {
                void saveThreadDraft(targetThread, remainingText, remainingFiles);
              }
            }
          }
          await refreshThread();
          await refreshSessions();
        } catch (failure) {
          reportError('action', failure);
        } finally {
          patchUi({ busy: false });
        }
      })();
    },
    [
      agreeConsent,
      busy,
      clearError,
      consentRef,
      liveComposerRef,
      markFollowingStartOfSend,
      nav,
      patchUi,
      refreshSessions,
      refreshThread,
      reportError,
      selectedThreadRef,
      setDraft,
      setSnapshot,
      setStagedAttachments,
      settings?.hasKey,
      settings?.model,
      showDialog,
      stagingBusy,
      storageStatus?.downgradeBlocked,
    ],
  );

  const send = useCallback(() => {
    patchUi({ slashTrayOpen: false });
    submitGoal(draft, true, stagedAttachments);
  }, [draft, patchUi, stagedAttachments, submitGoal]);

  const actOnQueue = useCallback(
    async (origin: string, task: AgentQueuedTask, action: 'edit' | 'steer') => {
      if (queueActionBusyRef.current || selectedThreadRef.current !== origin) return;
      const current = liveComposerRef.current;
      if (
        action === 'edit' &&
        ([current.text, task.goal].filter(Boolean).join('\n').length > maxDraft ||
          mergeCapsuleAttachments(current.files, task.attachments ?? []).length > maxStagedAttachments)
      ) {
        showDialog('草稿空间不足', '请先发送或缩短当前草稿，再修改这条排队消息。');
        return;
      }
      queueActionBusyRef.current = true;
      try {
        const next =
          action === 'edit'
            ? await agentClient.editQueuedMessage(origin, task.id)
            : await agentClient.promoteQueuedToSteer(origin, task.id);
        if (selectedThreadRef.current === origin) {
          ++snapshotReadIdRef.current;
          setSnapshot(next);
        }
        if (next.withdrawn) {
          const visibleHere = selectedThreadRef.current === origin;
          const prior = visibleHere ? liveComposerRef.current : getThreadDraft(origin);
          const restored = {
            text: [prior.text, next.withdrawn.goal].filter(Boolean).join('\n'),
            files: mergeCapsuleAttachments(prior.files, next.withdrawn.attachments ?? []),
          };
          void saveThreadDraft(origin, restored.text, restored.files);
          if (visibleHere) {
            liveComposerRef.current = restored;
            setDraft(restored.text);
            setStagedAttachments(restored.files);
            bumpComposerFocus();
          }
        }
      } catch (failure) {
        if (selectedThreadRef.current !== origin) return;
        const code = extractAgentError(failure).code;
        if (code === 'QUEUE_ALREADY_CONSUMED') {
          showDialog(
            action === 'edit' ? '已开始处理，无法修改' : '已开始处理，无法插话',
            '这条消息已由当前对话接手。',
          );
        } else if (code === 'STEER_UNAVAILABLE') {
          showDialog('当前轮无法接收插话', '这条消息会按原顺序处理。');
        } else {
          reportError('action', failure);
        }
        void refresh();
      } finally {
        queueActionBusyRef.current = false;
      }
    },
    [
      bumpComposerFocus,
      liveComposerRef,
      maxDraft,
      maxStagedAttachments,
      refresh,
      reportError,
      selectedThreadRef,
      setDraft,
      setSnapshot,
      setStagedAttachments,
      showDialog,
      snapshotReadIdRef,
    ],
  );

  const voiceResult = useCallback(
    (text: string, sendNow: boolean) => {
      if (!isAppForeground()) return;
      const merged = appendVoiceTranscript(draft, text, maxDraft);
      if (merged === draft) {
        reportError('action', new Error('草稿字数已满，请删减后再试'));
        return;
      }
      handleDraftChange(merged);
      if (sendNow) submitGoal(merged, true, stagedAttachments);
    },
    [draft, handleDraftChange, maxDraft, reportError, stagedAttachments, submitGoal],
  );

  const openVoiceCall = useCallback(() => {
    if (!voiceCalls || !supportsCall) {
      reportError('action', new Error('当前版本不支持语音对讲'));
      return;
    }
    const open = () => {
      nav.push('VoiceCall');
      void startCall();
    };
    if (consentRef.current) open();
    else {
      showDialog('语音通话数据说明', dataNotice, [
        { text: '稍后', style: 'cancel' },
        {
          text: '同意',
          onPress: () => {
            agreeConsent();
            open();
          },
        },
      ]);
    }
  }, [agreeConsent, consentRef, nav, reportError, showDialog, voiceCalls]);

  // Run control actions
  const stop = useCallback(() => {
    if (busy || phaseRef.current === 'stopping') return;
    patchUi({ busy: true });
    clearError();
    void (async () => {
      try {
        setSnapshot(await agentClient.stop(snapshot));
        await refreshThread();
      } catch (failure) {
        reportError('action', failure);
      } finally {
        patchUi({ busy: false });
      }
    })();
  }, [busy, clearError, patchUi, phaseRef, refreshThread, reportError, setSnapshot, snapshot]);

  const decide = useCallback(
    async (pending: AgentApproval, allow: boolean) => {
      if (decidingRef.current || (allow && isApprovalAllowDisabled(pending, Date.now()))) return;
      decidingRef.current = true;
      patchUi({ busy: true });
      clearError();
      try {
        setSnapshot(await agentClient.decide(pending.callId, pending.digest, allow, snapshot));
      } catch (failure) {
        reportError('action', failure);
      } finally {
        decidingRef.current = false;
        patchUi({ busy: false });
      }
    },
    [clearError, patchUi, reportError, setSnapshot, snapshot],
  );

  const resumeHandoff = useCallback(async () => {
    patchUi({ busy: true });
    clearError();
    try {
      setSnapshot(await agentClient.resumeHandoff(snapshot));
      await refreshThread();
    } catch (failure) {
      reportError('action', failure);
    } finally {
      patchUi({ busy: false });
    }
  }, [clearError, patchUi, refreshThread, reportError, setSnapshot, snapshot]);

  const handoffAction = useCallback(
    async (action: 'takeOver' | 'handBack' | 'finishedMyself' | 'skip' | 'resetDisplay' | 'pauseToMain') => {
      patchUi({ busy: true });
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
        patchUi({ busy: false });
      }
    },
    [clearError, patchUi, refreshThread, reportError, setSnapshot, snapshot],
  );

  const dismissRecovery = useCallback(async () => {
    patchUi({ busy: true });
    clearError();
    try {
      setSnapshot(await agentClient.dismissRecovery());
    } catch (failure) {
      reportError('action', failure);
    } finally {
      patchUi({ busy: false });
    }
  }, [clearError, patchUi, reportError, setSnapshot]);

  const resumeFromCheckpoint = useCallback(
    async (runId: string) => {
      patchUi({ busy: true });
      clearError();
      try {
        setSnapshot(await agentClient.resumeRun(runId));
        await Promise.all([refreshThread(), refreshSessions()]);
      } catch (failure) {
        reportError('action', failure);
      } finally {
        patchUi({ busy: false });
      }
    },
    [clearError, patchUi, refreshSessions, refreshThread, reportError, setSnapshot],
  );

  // Thread & session management
  const confirmDeleteMessage = useCallback(
    (index: number, message: AgentThreadMessage) => {
      const origin = selectedThreadRef.current;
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
                  if (selectedThreadRef.current !== origin) return;
                  const position = message.anchor
                    ? currentHistoryRef.current.findIndex((row) => row.anchor === message.anchor)
                    : index;
                  if (position < 0) return;
                  const next = await agentClient.deleteThreadMessage(position, message.role, message.at, origin);
                  if (selectedThreadRef.current === origin) setThread(next);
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
    [clearError, currentHistoryRef, refresh, refreshSessions, reportError, selectedThreadRef, setThread, showDialog],
  );

  const clearThread = useCallback(() => {
    patchUi({ sessionInfoOpen: false, sidebarOpen: false });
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
  }, [clearError, patchUi, refreshSessions, refreshThread, reportError, setSnapshot, showDialog]);

  const createNewSession = useCallback(async () => {
    if (sessionBusy) return;
    patchUi({ sessionBusy: true });
    clearError();
    try {
      showSession(await agentClient.createSession());
      patchUi({ sidebarOpen: false, sessionInfoOpen: false });
      await refresh();
      await Promise.all([refreshThread(), refreshPhone()]);
    } catch (failure) {
      reportError('action', failure);
    } finally {
      patchUi({ sessionBusy: false });
    }
  }, [clearError, patchUi, refresh, refreshPhone, refreshThread, reportError, sessionBusy, showSession]);

  const selectSession = useCallback(
    async (sessionId: string, anchor?: string) => {
      if (sessionBusy) return;
      patchUi({ sessionBusy: true });
      clearError();
      try {
        showSession(await agentClient.switchSession(sessionId));
        const rows = anchor ? await agentClient.chatAnchor(sessionId, anchor) : null;
        if (selectedThreadRef.current !== sessionId) return;
        setSearchWindow(anchor && rows ? { anchor, rows } : null);
        if (anchor) setFollowing(false);
        patchUi({ sidebarOpen: false, sessionInfoOpen: false });
        await refresh();
        await Promise.all([refreshThread(), refreshSettings()]);
      } catch (failure) {
        reportError('action', failure);
      } finally {
        patchUi({ sessionBusy: false });
      }
    },
    [
      clearError,
      patchUi,
      refresh,
      refreshSettings,
      refreshThread,
      reportError,
      selectedThreadRef,
      sessionBusy,
      setFollowing,
      setSearchWindow,
      showSession,
    ],
  );

  const renameSessionById = useCallback(
    async (sessionId: string, nextTitle: string) => {
      const clean = nextTitle.trim();
      if (!sessionId || !clean || sessionBusy) return;
      patchUi({ sessionBusy: true });
      clearError();
      try {
        const res = await agentClient.renameSession(sessionId, clean);
        setSessionsState(res);
        setSessionsLocal(res.sessions);
      } catch (failure) {
        reportError('action', failure);
      } finally {
        patchUi({ sessionBusy: false });
      }
    },
    [clearError, patchUi, reportError, sessionBusy, setSessionsState],
  );

  const renameActiveSession = useCallback(
    async (nextTitle: string) => {
      const targetId = sessionsState?.activeSessionId;
      if (targetId) await renameSessionById(targetId, nextTitle);
    },
    [renameSessionById, sessionsState?.activeSessionId],
  );

  const confirmDeleteSession = useCallback(
    (session: AgentSessionSummary) => {
      showDialog('删除这段对话？', `「${session.title}」的上下文将被移除，任务执行历史会保留。`, [
        { text: '取消', style: 'cancel' },
        {
          text: '删除',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              patchUi({ sessionBusy: true });
              clearError();
              try {
                void clearThreadDraft(session.id);
                showSession(await agentClient.deleteSession(session.id));
                await refresh();
                await refreshThread();
              } catch (failure) {
                reportError('action', failure);
              } finally {
                patchUi({ sessionBusy: false });
              }
            })();
          },
        },
      ]);
    },
    [clearError, patchUi, refresh, refreshThread, reportError, showDialog, showSession],
  );

  const compactActiveSession = useCallback(async () => {
    if (compacting || running || sessionBusy || downgradeBlocked) return;
    patchUi({ compacting: true });
    setModelSheet((prev) => ({ ...prev, error: null }));
    clearError();
    try {
      const res = await agentClient.compactSession();
      setSessionsState(res.sessions);
      setSessionsLocal(res.sessions.sessions);
      await Promise.all([refreshThread(), refresh()]);
    } catch (failure) {
      setModelSheet((prev) => ({ ...prev, error: String((failure as Error)?.message ?? failure) }));
      reportError('action', failure);
    } finally {
      patchUi({ compacting: false });
    }
  }, [
    clearError,
    compacting,
    downgradeBlocked,
    patchUi,
    refresh,
    refreshThread,
    reportError,
    running,
    sessionBusy,
    setModelSheet,
    setSessionsState,
  ]);

  // Background display actions
  const retryBackground = useCallback(async () => {
    patchUi({ backgroundBusy: true });
    clearError();
    clearDismissedBgState();
    try {
      const next = await agentClient.backgroundRetry();
      ++backgroundReadIdRef.current;
      updateBackground(next);
    } catch (failure) {
      reportError('action', failure);
    } finally {
      patchUi({ backgroundBusy: false });
    }
  }, [backgroundReadIdRef, clearDismissedBgState, clearError, patchUi, reportError, updateBackground]);

  const openShizuku = useCallback(async () => {
    patchUi({ backgroundBusy: true });
    clearError();
    try {
      const result = await agentClient.backgroundOpenShizuku();
      if (!result.opened) {
        reportError('action', new Error(result.installed ? '未能打开副屏助手' : '未安装副屏助手'));
      }
    } catch (failure) {
      reportError('action', failure);
    } finally {
      patchUi({ backgroundBusy: false });
    }
  }, [clearError, patchUi, reportError]);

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
      patchUi({ autoStartEnabled: false });
    } catch (failure) {
      reportError('action', failure);
    }
  }, [clearError, patchUi, reportError]);

  const stopBackground = useCallback(async () => {
    patchUi({ backgroundBusy: true });
    clearError();
    try {
      const next = await agentClient.backgroundStop();
      ++backgroundReadIdRef.current;
      updateBackground(next);
      setBackgroundFrameLocal(null, null);
    } catch (failure) {
      reportError('action', failure);
    } finally {
      patchUi({ backgroundBusy: false });
    }
  }, [backgroundReadIdRef, clearError, patchUi, reportError, updateBackground]);

  const handleBackgroundIssue = useCallback(() => {
    if (!background) return;
    if (
      background.state === 'wireless_setup_required' ||
      (!background.shizukuRunning &&
        !background.installed &&
        !background.builtinPaired &&
        !background.builtinAvailable)
    ) {
      nav.push('BackgroundDisplay');
    } else if (
      !background.shizukuRunning &&
      background.installed &&
      !background.builtinPaired &&
      !background.builtinAvailable
    ) {
      void openShizuku();
    } else {
      void retryBackground();
    }
  }, [background, nav, openShizuku, retryBackground]);

  const handleRecoveryAction = useCallback(
    async (actionId: AgentRecoveryActionId, targetGoal: string | null, kind: 'run' | 'action') => {
      const clearSource = () => {
        if (kind === 'run' && runFailureKey) dismissRunErrorKey(runFailureKey);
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
          if (targetGoal) handleDraftChange(targetGoal);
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
      dismissRunErrorKey,
      handleDraftChange,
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

  return {
    selectQuickEffort,
    selectQuickWebSearchMode,
    switchQuickProfileModel,
    switchQuickProfile,
    handleDraftChange,
    handleSelectSkill,
    stagePickedItems,
    handleRemoveAttachment,
    submitGoal,
    send,
    actOnQueue,
    voiceResult,
    openVoiceCall,
    stop,
    decide,
    resumeHandoff,
    handoffAction,
    dismissRecovery,
    resumeFromCheckpoint,
    confirmDeleteMessage,
    clearThread,
    createNewSession,
    selectSession,
    renameSessionById,
    renameActiveSession,
    confirmDeleteSession,
    compactActiveSession,
    retryBackground,
    openShizuku,
    openAccessibility,
    disableAutoStart,
    stopBackground,
    handleBackgroundIssue,
    handleRecoveryAction,
  };
}
