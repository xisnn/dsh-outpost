import React from 'react';
import { ScrollView, Text, View, type GestureResponderHandlers, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';

import { AgentApprovalPrompt } from '../components/AgentApprovalPrompt';
import {
  buildAvatarFadeGradient,
  FLOATING_AVATAR_FEATHER_TAIL,
  type makeAgentButlerStyles,
} from '../components/AgentButlerStyles';
import { AgentDeliverableList } from '../components/AgentDeliverableCard';
import { AgentExecutionTimeline } from '../components/AgentExecutionTimeline';
import { AgentMessageAttachments } from '../components/AgentMessageAttachments';
import { AgentRecoveryCard } from '../components/AgentRecoveryCard';
import { AgentStreamingReply } from '../components/AgentStreamingReply';
import { AgentThinkingAccordion } from '../components/AgentThinkingAccordion';
import { AgentThreadHistory, QueuedMessageRow } from '../components/AgentThreadMessageRow';
import { AgentWelcomeCanvas } from '../components/AgentWelcomeCanvas';
import { BatchProgressCard } from '../components/BatchProgressCard';
import { DataBriefCard } from '../components/DataBriefCard';
import { JumpToBottomFab } from '../components/JumpToBottomFab';
import { MotionPressable as Pressable } from '../components/MotionPressable';
import { OnboardingResumeCard } from '../components/OnboardingResumeCard';
import { RureaLiveAvatar } from '../components/RureaLiveAvatar';
import { BrowserTakeoverCard } from './BrowserScreen';
import type {
  AgentApproval,
  AgentDeliverable,
  AgentHandoff,
  AgentModelProfilesState,
  AgentPhase,
  AgentQueuedTask,
  AgentRecovery,
  AgentRunEvent,
  AgentSessionSummary,
  AgentSnapshot,
  AgentThreadMessage,
  BackgroundDisplayStatus,
  WelcomeCachePayload,
} from '../core/agent';
import { formatTokenUsage } from '../core/agentR4';
import { formatCheckpointSummary, shouldOfferFailoverResume } from '../core/agentR5';
import {
  formatCrashRecoveryReason,
  type AgentRecoveryActionId,
  type AgentRecoveryPlan,
} from '../core/agentRecovery';
import type { ChatCompactVisibility } from '../core/chatDisplayPreference';
import { HorizontalGestureYieldProvider } from '../core/horizontalGestureYield';
import { resumeCardStep, type OnboardingState, type OnboardingStep, type Progress } from '../core/onboarding';
import type { StreamingBubbleState } from '../core/agentStream';
import { useTheme } from '../design/theme';

const FLOATING_AVATAR_SIZE = 80;

const HANDOFF_PROBLEM_HINTS: Record<string, string> = {
  MOVE_TO_MAIN_UNSUPPORTED: '此系统不支持跨屏搬运：可「暂停副屏去主屏处理」或「重启后台画面」。',
  MOVE_TO_MAIN_FAILED: '搬到主屏失败：可重试「我来处理」或「重启后台画面」。',
  MOVE_BACK_FAILED: '搬回副屏失败：可重试「处理好了」或点「我自己做完了」。',
  TASK_GONE: '目标任务已不在：可直接继续或重启后台画面。',
};

export interface AgentButlerFeedProps {
  styles: ReturnType<typeof makeAgentButlerStyles>;
  displayName: string;
  visible: boolean;
  configured: boolean;
  running: boolean;
  busy: boolean;
  backgroundBusy: boolean;
  downgradeBlocked: boolean;
  reduceMotion: boolean;
  hasAndroidImeInsets: boolean;
  reading: boolean;
  showWelcome: boolean;
  showFloatingAvatar: boolean;
  floatingAvatarInset: number;
  openPanHandlers: GestureResponderHandlers;
  scrollRef: React.RefObject<ScrollView | null>;
  scrollOffsetRef: React.MutableRefObject<number>;
  attentionCardYRef: React.MutableRefObject<{ approval: number; handoff: number }>;
  chatBoundsHeight: number;
  activeSession: AgentSessionSummary | null;
  activeBuddySession: AgentSessionSummary | null;
  sessions: AgentSessionSummary[];
  welcomeCache: WelcomeCachePayload | null;
  thread: AgentThreadMessage[];
  searchWindow: { anchor: string; rows: AgentThreadMessage[] } | null;
  snapshot: AgentSnapshot | null;
  phase: AgentPhase;
  events: AgentRunEvent[];
  queue: AgentQueuedTask[];
  pending: AgentApproval | null;
  handoff: AgentHandoff | null;
  recovery: AgentRecovery | null;
  background: BackgroundDisplayStatus | null;
  backgroundPermissionMissing: boolean;
  profilesState: AgentModelProfilesState | null;
  progress: Progress;
  onboardingState: OnboardingState | null;
  storageNotice: { tone: 'danger' | 'warning'; title: string; body: string } | null;
  compactVisibility: ChatCompactVisibility;
  streamingBubble: StreamingBubbleState;
  streamScope: string;
  latestEventSummary: string | null;
  liveDeliverableCount: number;
  showTimelineA11yNotice: boolean;
  runFailurePlan: AgentRecoveryPlan | null;
  actionErrorPlan: AgentRecoveryPlan | null;
  draftTrimmed: string;
  showJumpFab: boolean;
  hasNewBelow: boolean;
  jumpFabYield: { extraBottom: number; rightOffset: number };
  markHorizontalChildTouch: () => void;
  onChatBoundsChange: (width: number, height: number) => void;
  onFloatingAvatarHeightChange: (height: number) => void;
  onViewportLayout: (height: number) => void;
  onScrollBeginDrag: () => void;
  onScrollEndDrag: () => void;
  onMomentumScrollBegin: () => void;
  onMomentumScrollEnd: () => void;
  onScroll: (event: NativeSyntheticEvent<NativeScrollEvent>) => void;
  onContentSizeChange: (w: number, h: number) => void;
  onOpenSessionInfo: () => void;
  onContinueOnboarding: (step: OnboardingStep) => void;
  onDismissOnboardingCard: () => void;
  onResumeFromCheckpoint: (runId: string) => Promise<void>;
  onFillDraftFromRecovery: (goal: string) => void;
  onDismissRecovery: () => Promise<void>;
  onSelectPrompt: (prompt: string) => void;
  onSendSuggestion: (prompt: string) => void;
  onJumpToBottom: () => void;
  onSelectSession: (sessionId: string) => Promise<void>;
  onScrollToHighlight: (y: number) => void;
  onDeleteMessage: (index: number, message: AgentThreadMessage) => void;
  onPreviewDeliverable: (deliverable: AgentDeliverable) => void;
  onOpenMiniApp: (app: { id: string; name: string }) => void;
  onSnapshotChange: React.Dispatch<React.SetStateAction<AgentSnapshot | null>>;
  onWithdrawSteer: (threadId: string, messageId: string) => void;
  onOpenShizuku: () => Promise<void>;
  onRetryBackground: () => Promise<void>;
  onOpenBackgroundDisplay: () => void;
  onStop: () => void;
  onStreamAdvance: () => void;
  onOpenAccessibility: () => Promise<void>;
  onDecideApproval: (pending: AgentApproval, allow: boolean) => Promise<void>;
  onOpenBrowser: (threadId?: string) => void;
  onHandoffAction: (
    action: 'takeOver' | 'handBack' | 'finishedMyself' | 'skip' | 'resetDisplay' | 'pauseToMain',
  ) => Promise<void>;
  onResumeHandoff: () => Promise<void>;
  onRecoveryAction: (
    actionId: AgentRecoveryActionId,
    targetGoal: string | null,
    kind: 'run' | 'action',
  ) => Promise<void>;
  onOpenFailoverSheet: (runId: string) => void;
  onQueueAction: (threadId: string, task: AgentQueuedTask, action: 'edit' | 'steer') => void;
}

export function AgentButlerFeed({
  styles,
  displayName,
  visible,
  configured,
  running,
  busy,
  backgroundBusy,
  downgradeBlocked,
  reduceMotion,
  hasAndroidImeInsets,
  reading,
  showWelcome,
  showFloatingAvatar,
  floatingAvatarInset,
  openPanHandlers,
  scrollRef,
  scrollOffsetRef,
  attentionCardYRef,
  chatBoundsHeight,
  activeSession,
  activeBuddySession,
  sessions,
  welcomeCache,
  thread,
  searchWindow,
  snapshot,
  phase,
  events,
  queue,
  pending,
  handoff,
  recovery,
  background,
  backgroundPermissionMissing,
  profilesState,
  progress,
  onboardingState,
  storageNotice,
  compactVisibility,
  streamingBubble,
  streamScope,
  latestEventSummary,
  liveDeliverableCount,
  showTimelineA11yNotice,
  runFailurePlan,
  actionErrorPlan,
  draftTrimmed,
  showJumpFab,
  hasNewBelow,
  jumpFabYield,
  markHorizontalChildTouch,
  onChatBoundsChange,
  onFloatingAvatarHeightChange,
  onViewportLayout,
  onScrollBeginDrag,
  onScrollEndDrag,
  onMomentumScrollBegin,
  onMomentumScrollEnd,
  onScroll,
  onContentSizeChange,
  onOpenSessionInfo,
  onContinueOnboarding,
  onDismissOnboardingCard,
  onResumeFromCheckpoint,
  onFillDraftFromRecovery,
  onDismissRecovery,
  onSelectPrompt,
  onSendSuggestion,
  onJumpToBottom,
  onSelectSession,
  onScrollToHighlight,
  onDeleteMessage,
  onPreviewDeliverable,
  onOpenMiniApp,
  onSnapshotChange,
  onWithdrawSteer,
  onOpenShizuku,
  onRetryBackground,
  onOpenBackgroundDisplay,
  onStop,
  onStreamAdvance,
  onOpenAccessibility,
  onDecideApproval,
  onOpenBrowser,
  onHandoffAction,
  onResumeHandoff,
  onRecoveryAction,
  onOpenFailoverSheet,
  onQueueAction,
}: AgentButlerFeedProps) {
  const tv = useTheme();
  const showResume = progress === 'done' && onboardingState && !onboardingState.cardDismissed && resumeCardStep(onboardingState);
  const handoffBackground = handoff?.background === true;
  const handoffHandedOver = handoffBackground && handoff?.stage === 'handed_over';
  const handoffProblem = handoff?.problem ?? null;

  return (
    <View
      style={styles.bodyWrap}
      {...openPanHandlers}
      onLayout={({
        nativeEvent: {
          layout: { width, height },
        },
      }) => {
        onChatBoundsChange(width, height);
      }}
    >
      <HorizontalGestureYieldProvider value={markHorizontalChildTouch}>
        <ScrollView
          ref={scrollRef}
          nativeID="rurea-history"
          maintainVisibleContentPosition={
            !hasAndroidImeInsets && reading && !searchWindow ? { minIndexForVisible: 0 } : undefined
          }
          style={styles.scroll}
          contentContainerStyle={[
            styles.messages,
            showFloatingAvatar ? { paddingTop: tv.space.sm + floatingAvatarInset } : null,
            showWelcome ? styles.messagesWelcome : null,
          ]}
          keyboardShouldPersistTaps="handled"
          scrollEventThrottle={32}
          onLayout={(event) => {
            onViewportLayout(event.nativeEvent.layout.height);
          }}
          onScrollBeginDrag={onScrollBeginDrag}
          onScrollEndDrag={onScrollEndDrag}
          onMomentumScrollBegin={onMomentumScrollBegin}
          onMomentumScrollEnd={onMomentumScrollEnd}
          onScroll={onScroll}
          onContentSizeChange={onContentSizeChange}
        >
          {storageNotice ? (
            <View
              style={[
                styles.systemCard,
                storageNotice.tone === 'danger' ? styles.errorCard : styles.attentionCard,
              ]}
            >
              <Text style={styles.systemTitle}>{storageNotice.title}</Text>
              <Text style={styles.systemText}>{storageNotice.body}</Text>
            </View>
          ) : null}

          {showResume && onboardingState ? (
            <OnboardingResumeCard
              state={onboardingState}
              onContinue={onContinueOnboarding}
              onDismiss={onDismissOnboardingCard}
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
                旧审批已失效，不会自动复活或重放。
                {recovery.requiresReconciliation
                  ? ' 崩溃时可能正在执行有副作用的工具，结果未知。'
                  : ' 这次没有未知副作用记录。'}
              </Text>
              <View style={styles.actions}>
                {recovery.resumable && !recovery.requiresReconciliation ? (
                  <Pressable
                    onPress={() => void onResumeFromCheckpoint(recovery.runId)}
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
                      onFillDraftFromRecovery(recovery.goal!);
                      void onDismissRecovery();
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
                  onPress={() => void onDismissRecovery()}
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
              viewportHeight={chatBoundsHeight}
              hasTopCard={Boolean(showResume || recovery || storageNotice)}
              sessionKey={activeSession?.id ?? ''}
              scrollOffsetRef={scrollOffsetRef}
              onSelectPrompt={onSelectPrompt}
              onSendSuggestion={onSendSuggestion}
            />
          ) : null}

          {searchWindow ? (
            <Pressable
              accessibilityRole="button"
              onPress={onJumpToBottom}
              style={styles.secondaryBtn}
            >
              <Text style={styles.secondaryText}>返回最新消息</Text>
            </Pressable>
          ) : null}

          <AgentThreadHistory
            onChild={onSelectSession}
            buddy={
              activeSession?.buddyId
                ? sessions.find((item) => item.id === activeSession.buddyId)
                : undefined
            }
            thread={searchWindow?.rows ?? thread}
            highlight={searchWindow?.anchor}
            onHighlightLayout={searchWindow ? onScrollToHighlight : undefined}
            styles={styles}
            onDeleteMessage={
              searchWindow || downgradeBlocked || running ? undefined : onDeleteMessage
            }
            onPreviewDeliverable={onPreviewDeliverable}
            onOpenMiniApp={onOpenMiniApp}
            onBuddyAvatar={activeSession?.buddyId ? onOpenSessionInfo : undefined}
          />

          {snapshot?.dataBrief && snapshot.threadId ? (
            <DataBriefCard
              key={snapshot.dataBrief.taskId}
              card={snapshot.dataBrief}
              styles={styles}
              threadId={snapshot.threadId}
              onDecision={onSnapshotChange}
            />
          ) : null}

          {snapshot?.pendingSteers?.map((message) => (
            <View key={message.id} style={styles.userRow}>
              {message.attachments?.length ? (
                <AgentMessageAttachments attachments={message.attachments} />
              ) : null}
              <Pressable
                accessibilityLabel="长按撤回插话"
                onLongPress={() => {
                  if (!snapshot.threadId) return;
                  onWithdrawSteer(snapshot.threadId, message.id);
                }}
                style={styles.userBubble}
              >
                <Text style={styles.userText}>{message.text}</Text>
              </Pressable>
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
              {background?.error ? (
                <Text style={styles.systemHint}>可在后台副屏的高级诊断中查看详情。</Text>
              ) : null}
              <View style={styles.actions}>
                {background && !background.shizukuRunning && background.installed ? (
                  <>
                    <Pressable
                      onPress={() => void onOpenShizuku()}
                      disabled={backgroundBusy}
                      accessibilityRole="button"
                      accessibilityLabel="打开副屏助手"
                      style={[styles.brandBtn, backgroundBusy ? styles.muted : null]}
                    >
                      <Text style={styles.brandBtnText}>
                        {backgroundBusy ? '处理中…' : '打开副屏助手'}
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={() => void onRetryBackground()}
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
                    onPress={() => void onRetryBackground()}
                    disabled={backgroundBusy}
                    accessibilityRole="button"
                    accessibilityLabel={
                      backgroundPermissionMissing
                        ? '重新授权后台屏并继续任务'
                        : '重试后台屏并继续任务'
                    }
                    style={[styles.brandBtn, backgroundBusy ? styles.muted : null]}
                  >
                    <Text style={styles.brandBtnText}>
                      {backgroundBusy
                        ? '处理中…'
                        : backgroundPermissionMissing
                          ? '重新授权'
                          : '重试后台屏'}
                    </Text>
                  </Pressable>
                )}
                <Pressable
                  onPress={onOpenBackgroundDisplay}
                  accessibilityRole="button"
                  accessibilityLabel="打开后台屏设置"
                  style={styles.secondaryBtn}
                >
                  <Text style={styles.secondaryText}>后台屏设置</Text>
                </Pressable>
                <Pressable
                  onPress={onStop}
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
              latestEventSummary={
                compactVisibility.showStreamingEventDetail ? latestEventSummary : null
              }
              active={visible}
              stopDisabled={busy || phase === 'stopping'}
              reduceMotion={reduceMotion}
              avatarValue={activeSession?.buddyId ? activeBuddySession?.avatar : undefined}
              settledLabel={
                activeSession?.buddyId ? activeBuddySession?.title ?? displayName : displayName
              }
              onStop={onStop}
              onAdvance={onStreamAdvance}
            />
          ) : null}

          {liveDeliverableCount > 0 ? (
            <View style={{ paddingHorizontal: tv.layout.screenPadding + tv.layout.assistantInset }}>
              <AgentDeliverableList
                key={snapshot?.runId}
                deliverables={streamingBubble.deliverables}
                onPreview={onPreviewDeliverable}
              />
            </View>
          ) : null}

          {compactVisibility.showBatchProgress ? (
            <BatchProgressCard events={events} running={running} stop={onStop} />
          ) : null}

          {compactVisibility.showExecutionTimeline ? (
            <AgentExecutionTimeline
              events={events.filter((event) => event.type !== 'batch_progress')}
              running={running}
              onOpenAccessibility={
                showTimelineA11yNotice || events.length > 0
                  ? () => void onOpenAccessibility()
                  : undefined
              }
            />
          ) : null}

          {pending ? (
            <View
              onLayout={(e) => {
                attentionCardYRef.current.approval = e.nativeEvent.layout.y;
              }}
            >
              <AgentApprovalPrompt
                key={`${pending.callId}:${pending.digest}:${pending.expiresAt}`}
                pending={pending}
                active={visible}
                busy={busy}
                backgroundBusy={backgroundBusy}
                onDecide={onDecideApproval}
                onRetryBackground={onRetryBackground}
              />
            </View>
          ) : null}

          {handoff?.browserTabId ? (
            <View
              onLayout={(e) => {
                attentionCardYRef.current.handoff = e.nativeEvent.layout.y;
              }}
            >
              <BrowserTakeoverCard
                active={visible}
                threadId={snapshot?.threadId}
                onOpen={() => onOpenBrowser(snapshot?.threadId)}
              />
            </View>
          ) : null}

          {handoff && !handoff.browserTabId ? (
            <View
              onLayout={(e) => {
                attentionCardYRef.current.handoff = e.nativeEvent.layout.y;
              }}
              style={[styles.systemCard, styles.attentionCard]}
            >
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
                      onPress={() => void onHandoffAction('handBack')}
                      disabled={busy}
                      accessibilityRole="button"
                      accessibilityLabel="处理好了，搬回副屏续跑"
                      style={styles.brandBtn}
                    >
                      <Text style={styles.brandBtnText}>处理好了</Text>
                    </Pressable>
                    <Pressable
                      onPress={() => void onHandoffAction('finishedMyself')}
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
                      onPress={() => void onHandoffAction('takeOver')}
                      disabled={busy}
                      accessibilityRole="button"
                      accessibilityLabel="我来处理，搬到主屏"
                      style={styles.brandBtn}
                    >
                      <Text style={styles.brandBtnText}>我来处理</Text>
                    </Pressable>
                    <Pressable
                      onPress={() => void onHandoffAction('skip')}
                      disabled={busy}
                      accessibilityRole="button"
                      accessibilityLabel="跳过本次接管"
                      style={styles.secondaryBtn}
                    >
                      <Text style={styles.secondaryText}>跳过</Text>
                    </Pressable>
                    <Pressable
                      onPress={() => void onHandoffAction('resetDisplay')}
                      disabled={busy}
                      accessibilityRole="button"
                      accessibilityLabel="重启后台画面"
                      style={styles.secondaryBtn}
                    >
                      <Text style={styles.secondaryText}>重启后台画面</Text>
                    </Pressable>
                    {handoff.moveSupported === false ||
                    handoffProblem === 'MOVE_TO_MAIN_UNSUPPORTED' ? (
                      <Pressable
                        onPress={() => void onHandoffAction('pauseToMain')}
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
                  <Pressable
                    onPress={() => void onResumeHandoff()}
                    disabled={busy}
                    style={styles.brandBtn}
                  >
                    <Text style={styles.brandBtnText}>已接管，继续</Text>
                  </Pressable>
                )}
                <Pressable onPress={onStop} disabled={busy} style={styles.dangerBtn}>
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
                onAction={(actionId) =>
                  void onRecoveryAction(actionId, snapshot?.goal ?? null, 'run')
                }
              />
              {snapshot?.runId &&
              shouldOfferFailoverResume({
                phase,
                error: snapshot.error ?? null,
                resumable: Boolean(
                  (events.length > 0 || snapshot.step > 0) &&
                    (!recovery ||
                      recovery.runId !== snapshot.runId ||
                      !recovery.requiresReconciliation),
                ),
                profileCount: profilesState?.profiles.length ?? 0,
              }) ? (
                <Pressable
                  onPress={() => onOpenFailoverSheet(snapshot.runId!)}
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
              onAction={(actionId) =>
                void onRecoveryAction(actionId, draftTrimmed || snapshot?.goal || null, 'action')
              }
            />
          ) : null}

          {queue.map((task) => (
            <QueuedMessageRow
              key={task.id}
              task={task}
              styles={styles}
              onAction={(action) => {
                if (snapshot?.threadId) onQueueAction(snapshot.threadId, task, action);
              }}
            />
          ))}
        </ScrollView>
      </HorizontalGestureYieldProvider>

      {showFloatingAvatar || showWelcome ? (
          <View
            testID={showFloatingAvatar ? "floating-avatar-fade-mask" : "welcome-fade-mask"}
            pointerEvents="none"
            accessible={false}
            importantForAccessibility="no-hide-descendants"
            style={[
              styles.floatingAvatarFadeMask,
              {
                height: showFloatingAvatar ? floatingAvatarInset + FLOATING_AVATAR_FEATHER_TAIL : 22,
                experimental_backgroundImage: buildAvatarFadeGradient(tv.colors.bg),
              },
            ]}
          />
      ) : null}
      {showFloatingAvatar ? (
          <View
            style={styles.floatingAvatarOverlay}
            pointerEvents="box-none"
            onLayout={(event) => {
              const h = Math.round(event.nativeEvent.layout.height);
              if (h > 0) onFloatingAvatarHeightChange(h);
            }}
          >
            <RureaLiveAvatar
              variant="hero"
              size={FLOATING_AVATAR_SIZE}
              active={running}
              visible={visible}
              unconfigured={!configured}
              avatarValue={activeSession?.buddyId ? activeBuddySession?.avatar : undefined}
              onTap={onOpenSessionInfo}
              accessibilityLabel={`${activeSession?.buddyId ? activeBuddySession?.title ?? displayName : displayName}，查看当前对话信息`}
              accessibilityHint="轻触查看当前对话信息"
              imageAccessibilityLabel={`${activeSession?.buddyId ? activeBuddySession?.title ?? displayName : displayName} 头像`}
            />
          </View>
      ) : null}

      <JumpToBottomFab
        visible={showJumpFab}
        hasNewContent={hasNewBelow}
        bottomOffset={jumpFabYield.extraBottom}
        rightOffset={jumpFabYield.rightOffset}
        onPress={onJumpToBottom}
      />
    </View>
  );
}
