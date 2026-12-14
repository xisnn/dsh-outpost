/**
 * 第三层：聊天屏。
 *
 * 视觉：
 * - 顶部：标题 + 一个精简状态行（轮次 / 上下文 / 模型）
 * - 内容：用户气泡右对齐、助手文本左对齐、工具卡与思考面板作为中间层
 * - 底部：浮动输入条 + 发送/打断
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AppState, FlatList, KeyboardAvoidingView, Platform, StyleSheet, Text, View } from 'react-native';
import { MotionModal as Modal, SheetPanel, SheetScrim } from '../components/MotionModal';
import { MotionPressable as Pressable } from '../components/MotionPressable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { useApp } from '../App';
import { useNav } from '../nav/NavHost';
import { Header } from '../components/Header';
import { ChatComposer } from '../components/ChatComposer';
import {ReferenceSuggestions, type ReferenceChoice} from '../components/ReferenceSuggestions';
import {HostQueuePanel} from '../components/HostQueuePanel';
import {withdrawalRecovery, withdrawalScope, mergeWithdrawnDraft, type WithdrawalCopy} from '../core/withdrawalRecovery';
import {mentionAt, insertReference, type ComposerSelection} from '../core/mentionDraft';
import { useSharedComposer } from '../components/useSharedComposer';
import { normalizeBaseUrl } from '../core/pairing';
import { useTheme } from '../design/theme';
import { layout, radius, space, type, weight } from '../design/tokens';
import { AssistantText, UserBubble } from '../components/Message';
import { MessageActionSheet } from '../components/MessageActionSheet';
import { JumpToBottomFab } from '../components/JumpToBottomFab';
import { useChatScroll } from '../components/useChatScroll';
import { useChatMetaPolling } from '../components/useChatMetaPolling';
import { buildAssistantCopyText } from '../core/copyText';
import { draftStore, MAX_DRAFT_CHARS } from '../core/draftStore';
import { buildWorkGroupMap, type WorkGroupView } from '../core/workGroup';
import { WorkGroupCard } from '../components/WorkGroupCard';
import { AssistantRichText } from '../components/AssistantRichText';
import { TeamBar } from '../components/TeamBar';
import { TeamStrip } from '../components/TeamStrip';
import { TeamSheet } from '../components/TeamSheet';
import { SlideSegmented } from '../components/SlideSegmented';
import { TeammateNote } from '../components/TeammateNote';
import { CompletionNotice } from '../components/CompletionNotice';
import { ButlerThinking } from '../components/ButlerThinking';
import { ApprovalBanner } from '../components/ApprovalBanner';
import { isForbiddenRejection } from '../core/rpc-error';
import { PendingSendBubble } from '../components/PendingSendBubble';
import { ConfirmSheet } from '../components/ConfirmSheet';
import { ButlerWorkspacePicker } from '../components/ButlerWorkspacePicker';
import { FileCard } from '../components/FileCard';
import { isImagePath } from '../core/filerefs';
import type { ButlerMode } from '../core/butler';
import { useButlerApprovalSessions } from '../components/useButlerApprovalSessions';
import { ThinkingAccordion, ThinkingDots } from '../components/Thinking';
import { ToolCard } from '../components/ToolCard';
import { ModelSwitcher } from '../components/ModelSwitcher';
import { pickAttachments, type PickMode } from '../core/picker';
import { guessImageMime } from '../core/rpc/upload';
import type { PendingSendRecord } from '../core/pendingSend/types';
import {
  PendingSendFailurePersistError,
  PendingSendPostAcceptError,
} from '../core/pendingSend/errors';
import { PendingSendIdentityError } from '../core/pendingSend/serviceBinding';
import { PendingSendStoreError } from '../core/pendingSend/store';
import { modeSwitchMessage } from '../core/butler';
import type { Block, ChatItem } from '../core/fold';
import type { SessionAddress } from '../core/types';

/** 管家模式（闲聊/计划）的持久化 key */
const BUTLER_PLAN_KEY = '@dsh/butlerPlan';

/** 待发送的本地附件 */
interface Draft {
  id: string;
  kind: 'image' | 'file';
  uri: string;
  name: string;
  size?: number;
  mime?: string;
}

interface ChatItemRowProps {
  item: ChatItem;
  group?: WorkGroupView;
  turnRunning: boolean;
  doneTaskCount: number;
  sessionId: string;
  uploadApi: ReturnType<typeof useApp>['store']['upload'];
  allowReveal?: boolean;
  openMessageActions: (text: string, reply?: {turn: number; step: number}) => void;
  renderBlocks: (
    blocks: Block[],
    keyPrefix: string,
    opts?: { onLongPressText?: () => void; turnRunning?: boolean },
  ) => React.ReactNode;
  dividerStyle: object;
  dividerLineStyle: object;
  dividerTextStyle: object;
}

export function areChatItemRowPropsEqual(prev: ChatItemRowProps, next: ChatItemRowProps): boolean {
  return (
    prev.item === next.item &&
    prev.group === next.group &&
    prev.turnRunning === next.turnRunning &&
    prev.doneTaskCount === next.doneTaskCount &&
    prev.sessionId === next.sessionId &&
    prev.uploadApi === next.uploadApi &&
    prev.allowReveal === next.allowReveal &&
    prev.openMessageActions === next.openMessageActions &&
    prev.renderBlocks === next.renderBlocks &&
    prev.dividerStyle === next.dividerStyle &&
    prev.dividerLineStyle === next.dividerLineStyle &&
    prev.dividerTextStyle === next.dividerTextStyle
  );
}

/**
 * F-03 聊天列表项组件（React.memo）：
 * 当已完成的历史轮次保持相同 ChatItem 与 WorkGroupView 引用时，跳过整行重渲染。
 */
const ChatItemRow = React.memo(function ChatItemRow({
  item,
  group,
  turnRunning,
  doneTaskCount,
  sessionId,
  uploadApi,
  allowReveal,
  openMessageActions,
  renderBlocks,
  dividerStyle,
  dividerLineStyle,
  dividerTextStyle,
}: ChatItemRowProps) {
  if (item.kind === 'user') {
    return (
      <UserBubble
        text={item.text}
        time={item.time}
        parts={item.parts}
        sessionId={sessionId}
        api={uploadApi}
        onLongPress={openMessageActions}
        displayScope={JSON.stringify([sessionId, item.key])}
        allowReveal={allowReveal}
      />
    );
  }
  if (item.kind === 'divider') {
    return (
      <View style={dividerStyle}>
        <View style={dividerLineStyle} />
        <Text style={dividerTextStyle}>
          {item.reason === 'aborted' ? '已打断' : item.reason ?? '中断'}
        </Text>
        <View style={dividerLineStyle} />
      </View>
    );
  }
  if (item.kind === 'teammate') {
    return <TeammateNote from={item.from} text={item.text} notice={item.notice} />;
  }
  if (group) {
    const finalText = buildAssistantCopyText(group.finalBlocks);
    return (
      <View>
        <WorkGroupCard group={group} sessionId={sessionId} />
        {group.finalBlocks.length > 0 ? (
          <View>
            {renderBlocks(group.finalBlocks, `${item.key}-final`, {
              onLongPressText: finalText ? () => openMessageActions(finalText, group.finalStep === undefined ? undefined : {turn: item.turn, step: group.finalStep}) : undefined,
              turnRunning,
            })}
          </View>
        ) : null}
      </View>
    );
  }
  // 只有收到明确完成通知的管家汇总正文才折叠；派过活不等于已完成。
  const bodyText = buildAssistantCopyText(item.blocks);
  if (doneTaskCount > 0 && !turnRunning) {
    return (
      <CompletionNotice taskCount={doneTaskCount}>
        {renderBlocks(item.blocks, item.key, {
          onLongPressText: bodyText ? () => openMessageActions(bodyText, {turn: item.turn, step: item.step}) : undefined,
          turnRunning,
        })}
      </CompletionNotice>
    );
  }
  return (
    <View>
      {renderBlocks(item.blocks, item.key, {
        onLongPressText: bodyText ? () => openMessageActions(bodyText, {turn: item.turn, step: item.step}) : undefined,
        turnRunning,
      })}
    </View>
  );
}, areChatItemRowPropsEqual);

export function returnToForkSource(nav: Pick<ReturnType<typeof useNav>, 'stack' | 'pop' | 'push'>, source: {sessionId: string; title?: string}): void {
  const below = nav.stack[nav.stack.length - 2];
  if (below?.name === 'Chat' && below.params?.sessionId === source.sessionId) nav.pop();
  else nav.push('Chat', {sessionId: source.sessionId, title: source.title});
}

export function ChatScreen({
  sessionId,
  title,
  butler = false,
  embedded = false,
  address,
  readOnly = false,
  active = true,
  forkSource,
}: {
  sessionId: string;
  title?: string;
  /** 管家模式：空态文案 + 团队状态条 */
  butler?: boolean;
  /** 嵌在首页 tab 里（下面还有 tab 栏），底部安全区不用再留一次 */
  embedded?: boolean;
  /** 子 agent 会话要用的地址（队员事件流） */
  address?: SessionAddress;
  /** 只读（队员事件流不允许发消息） */
  readOnly?: boolean;
  /** Owning navigation entry and Home tab are both visible. */
  active?: boolean;
  forkSource?: {sessionId: string; title?: string};
}) {
  const { store, baseUrl, butlerWorkspace, pickButlerWorkspace, butlerNeedWorkspace } = useApp();
  const nav = useNav();
  const insets = useSafeAreaInsets();
  const tv = useTheme();
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const [, force] = useState(0);
  const [draft, setDraft] = useState('');
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [draftReady, setDraftReady] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [teamOpen, setTeamOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [attaching, setAttaching] = useState(false);
  const [sendError, setSendError] = useState<string | undefined>(undefined);
  /** P0-1：文本/图片/文件的持久化待发送记录。 */
  const [pendingSends, setPendingSends] = useState<PendingSendRecord[]>([]);
  const [retryingPendingId, setRetryingPendingId] = useState<string | undefined>(undefined);
  const [removingPendingId, setRemovingPendingId] = useState<string | undefined>(undefined);
  const [pendingRemove, setPendingRemove] = useState<PendingSendRecord | null>(null);
  // 管家模式：chat=闲聊（默认，直接回答）/ plan=计划（先对齐需求再派活）
  const [butlerMode, setButlerMode] = useState<ButlerMode>('chat');
  // 管家页顶部的「切换项目」弹层
  const [switchWs, setSwitchWs] = useState(false);
  /** 输入区高度：回到底部按钮浮在它上方。 */
  const [composerHeight, setComposerHeight] = useState(0);
  const [selection, setSelection] = useState<ComposerSelection>({start: 0, end: 0});
  const [selectionRequest, setSelectionRequest] = useState<ComposerSelection | undefined>();
  const [referenceManual, setReferenceManual] = useState(false);
  const [referenceDismissed, setReferenceDismissed] = useState<{text: string; caret: number} | null>(null);
  const [focusRequest, setFocusRequest] = useState<number | undefined>();
  const [foreground, setForeground] = useState(AppState.currentState !== 'background' && AppState.currentState !== 'inactive');

  // 地址是对象，不能直接进依赖：用字符串 key 固定住
  const addressKey = address
    ? `${address.kind}:${address.kind === 'subagent' ? `${address.parentSessionId}/${address.childSessionId}` : address.sessionId}`
    : '';

  useEffect(() => {
    const unsub = store.subscribe(() => force((n) => n + 1));
    void store.openChat(sessionId, address);
    return () => {
      unsub();
      store.closeChat(sessionId);
    };
    // address 用 addressKey 代表，避免对象字面量导致每次重开
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store, sessionId, addressKey]);

  const chat = store.getChat(sessionId);
  const sendScope = useMemo(() => ({}), [store, sessionId, addressKey, baseUrl, active, readOnly, foreground, store.connection, store.fileCookie, store.gatewayStatus, store.authInvalidated]);
  const referenceScope = useMemo(() => ({}), [sendScope, draft, selection.start, selection.end]);
  const recoveryKey = useMemo(() => withdrawalScope(store.fileBaseUrl, store.fileCookie), [store.fileBaseUrl, store.fileCookie]);
  const conversationLive = useRef({scope: sendScope, active: active && foreground, blocked: sending || attaching});
  conversationLive.current = {scope: sendScope, active: active && foreground, blocked: sending || attaching};
  useEffect(() => () => {conversationLive.current.active = false; composerLive.current.active = false;}, []);
  const restoreWithdrawn = (copy: WithdrawalCopy) => {
    const live = conversationLive.current;
    if (live.scope !== sendScope || !live.active || live.blocked || copy.scope !== recoveryKey ||
        copy.sessionId !== sessionId || AppState.currentState === 'background' || AppState.currentState === 'inactive') return;
    const text = mergeWithdrawnDraft(draftStore.get(sessionId), copy, MAX_DRAFT_CHARS);
    draftStore.set(sessionId, text); setDraft(text);
    setSelection({start: text.length, end: text.length}); setSelectionRequest({start: text.length, end: text.length});
    setFocusRequest(n => (n ?? 0) + 1);
    // Keep the exact confirmed copy until explicitly cleared, even if draft persistence fails.
    void withdrawalRecovery.markRestored(copy).catch(() => setSendError('草稿已恢复，撤回副本状态未保存'));
  };
  const hasTeam = !!chat.agentTeam;
  const composerLive = useRef({scope: referenceScope, draft, selection, active});
  composerLive.current = {scope: referenceScope, draft, selection, active: active && foreground};
  const mentionRange = mentionAt(draft, selection);
  const referenceVisible = active && foreground && !readOnly && !sending && !attaching && draftReady === sessionId &&
    store.connection === 'connected' && !store.authInvalidated &&
    (referenceManual || (!!mentionRange && !(referenceDismissed?.text === draft && referenceDismissed.caret === selection.end)));
  useEffect(() => {setReferenceManual(false); setSelectionRequest(undefined); setReferenceDismissed(null);}, [sendScope]);
  const pickReference = (choice: ReferenceChoice) => {
    const live = composerLive.current;
    if (live.scope !== referenceScope || !live.active || live.draft !== draft ||
        live.selection.start !== selection.start || live.selection.end !== selection.end ||
        AppState.currentState === 'background' || AppState.currentState === 'inactive' ||
        readOnly || store.authInvalidated || store.connection !== 'connected') return;
    try {
      const next = insertReference(draft, selection, choice.mention, mentionRange, MAX_DRAFT_CHARS, choice.directory);
      setDraft(next.text); draftStore.set(sessionId, next.text);
      setSelection(next.selection); setSelectionRequest(next.selection);
      setReferenceManual(false); setReferenceDismissed(null); setFocusRequest(n => (n ?? 0) + 1);
    } catch (error) {setSendError(error instanceof Error ? error.message : '插入引用失败');}
  };
  const hostApprovalSessions = useButlerApprovalSessions(
    store, sessionId, butlerWorkspace ?? '', butler && active && !readOnly,
    store.pendingApprovals ?? [],
  );
  const relatedApprovalSessions = useMemo(() => new Set([
    ...hostApprovalSessions,
    ...(butler ? (chat.agentTeam?.members ?? []).filter(m => m.role === 'teammate').map(m => m.id) : []),
  ]), [hostApprovalSessions, butler, chat.agentTeam?.members]);
  const {
    scrollRef, awayFromBottom, hasNewContent, anchorReady, kbHeight, jumpToBottom,
    applyScrollMetrics, beginDrag, endDrag, beginMomentum, endMomentum, contentSizeChanged, viewportChanged,
  } = useChatScroll(chat.items, sessionId + ':' + addressKey, active);
  const onListScroll = useCallback((event: {
    nativeEvent: { layoutMeasurement: { height: number }; contentOffset: { y: number }; contentSize: { height: number } };
  }) => {
    const { layoutMeasurement, contentOffset, contentSize } = event.nativeEvent;
    applyScrollMetrics({ contentHeight: contentSize.height, offsetY: contentOffset.y, viewportHeight: layoutMeasurement.height });
  }, [applyScrollMetrics]);
  const metaBusy = chat.running || !!chat.agentTeam?.tasks.some(task => task.status === 'pending' || task.status === 'in_progress') ||
    store.pendingApprovals.some(approval => approval.sessionId === sessionId);
  useChatMetaPolling(store, sessionId, active, (butler || hasTeam) && !readOnly && !store.authInvalidated, metaBusy);

  // F-04：进入会话时恢复该 sessionId 的草稿；离开页面时把防抖中的草稿立即落盘。
  useEffect(() => {
    let alive = true;
    void draftStore.ensureHydrated().then(() => {
      if (!alive) return;
      // 切换会话时必须换成该会话自己的草稿，不能沿用上一会话输入框内容
      setDraft(draftStore.get(sessionId));
      setDraftReady(sessionId);
    });
    return () => {
      alive = false;
    };
  }, [sessionId]);

  useSharedComposer({
    source: store, sessionId, presentation: butler ? 'butler' : 'chat', ready: draftReady === sessionId,
    enabled: active && !readOnly && !sending && !attaching && !store.authInvalidated &&
      store.connection === 'connected' &&
      normalizeBaseUrl(store.fileBaseUrl) === normalizeBaseUrl(baseUrl),
    text: draft, files: drafts,
    apply: value => {
      setDraft(value.text); setDrafts(value.files); draftStore.set(sessionId, value.text);
      setSendError(value.textAsFile ? '分享文字已作为 TXT 附件加入草稿，原有文字已保留' : undefined);
    },
    onError: setSendError,
  });

  useEffect(() => {
    return () => {
      void draftStore.flush();
    };
  }, []);

  // 切后台 / 锁屏前立即落盘，缩小「强制停止丢最后几个字」的窗口
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      setForeground(state === 'active');
      if (state !== 'active') {setReferenceManual(false); void draftStore.flush();}
    });
    return () => sub.remove();
  }, []);

  // P0-1：待发送记录独立于 chat fold，页面卸载/切换会话后仍从 store 恢复。
  useEffect(() => {
    let alive = true;
    const reloadGeneration = { current: 0 };
    const reload = () => {
      const generation = ++reloadGeneration.current;
      void store.pendingSends
        .ensureHydrated()
        .then(() => store.pendingSends.prune())
        .then((pruned) => {
          if (__DEV__) {
            for (const p of pruned) {
              if (p.state === 'confirmed') {
                console.log(`[p0-verify] pruned-from-keychain requestId=${p.requestId}`);
              }
            }
          }
          return store.pendingSends.list(sessionId);
        })
        .then((records) => {
          // 发送过程中会连续 emit（queued/preparing/ready/sending/accepted）。
          // 每次 reload 的结果必须只让最新一代落地，否则旧的 queued 列表
          // 晚到会覆盖新状态，短暂显示“继续发送/移除”，误导用户重复操作。
          if (!alive || generation !== reloadGeneration.current) return;
          if (__DEV__) {
            for (const r of records) {
              if (r.state === 'unknown') {
                console.log(`[p0-verify] hydrated-unknown requestId=${r.requestId}`);
              }
            }
          }
          setPendingSends(
            records.filter((r) => r.state !== 'confirmed' && r.state !== 'abandoned'),
          );
        })
        .catch(() => {
          // 存储不可用时由发送路径给出明确阻断，不在这里静默伪造状态。
        });
    };
    void reload();
    const unsub = store.pendingSends.subscribe(reload);
    return () => {
      alive = false;
      unsub();
    };
  }, [store, sessionId]);

  // 恢复上次选的管家模式（全局一个，不按会话记）
  useEffect(() => {
    if (!butler) return;
    void (async () => {
      try {
        const saved = await AsyncStorage.getItem(BUTLER_PLAN_KEY);
        if (saved === 'plan') setButlerMode('plan');
      } catch {
        // 读不到就用默认（闲聊）
      }
    })();
  }, [butler]);

  /**
   * 切换闲聊/计划。
   *
   * 策略：**只在真正切换时补一条系统消息**，日常消息不带任何标记。
   *
   * 早先的做法是给每条用户消息尾部拼 `〔模式:闲聊〕`。问题是：
   *   · 100 轮对话就是 100 个标记，全都进上下文、进 token 计费
   *   · 模型每次都要重读一遍「现在是闲聊」，纯冗余
   *
   * 现在切换时发一条 `〔模式切换〕xxx`（fold 会滤掉，用户看不到），
   * 之后的消息就是纯用户输入。
   */
  const switchButlerMode = useCallback(
    (mode: ButlerMode) => {
      setButlerMode((prev) => {
        if (prev === mode) return prev;
        // 只在真的变了的时候发指令
        void store
          .send(sessionId, modeSwitchMessage(mode), [], 'queue')
          .catch(() => {
            // 发不出去不影响本地状态：靠下一条消息时的模式标记兜底
          });
        return mode;
      });
      void AsyncStorage.setItem(BUTLER_PLAN_KEY, mode);
    },
    [sessionId, store],
  );

  // 任务完成提示：显示第一条，5 秒后自动消
  const notice = store.teamNotices[0];
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => store.dismissNotice(notice.id), 5000);
    return () => clearTimeout(timer);
  }, [notice, store]);

  const addPicked = useCallback(async (mode: PickMode) => {
    setPickerOpen(false);
    setSendError(undefined);
    try {
      const picked = await pickAttachments(mode);
      if (picked.length === 0) return;
      const next: Draft[] = picked.map((p) => {
        const mime = p.mime ?? guessImageMime(p.name);
        return {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          // 只有确实是图片格式的才当图片发（Host 只认 4 种图片 MIME）
          kind: mime && mime.startsWith('image/') ? 'image' : 'file',
          uri: p.uri,
          name: p.name,
          size: p.size,
          mime,
        };
      });
      setDrafts((cur) => [...cur, ...next]);
    } catch (e) {
      setSendError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  const send = useCallback(async (mode: 'queue' | 'steer' = 'queue') => {
    const text = draft.trim();
    if ((!text && drafts.length === 0) || sending || !active || readOnly) return;
    const pendingAttachments = drafts;
    const startedAt = Date.now();

    // 文本、图片、文件、混合消息统一进入 PendingSendStore。
    // 附件在 Store 内先复制到私有暂存区并计算字节 SHA-256，再持久化记录。
    setSending(true);
    setSendError(undefined);
    setAttaching(pendingAttachments.length > 0);
    setDraft('');
    setDrafts([]);
    try {
      await store.sendPending(sessionId, text, pendingAttachments, mode);
      // 已成功进入 PendingSend 队列：草稿清除
      await draftStore.clear(sessionId);
      jumpToBottom();
    } catch (e) {
      // 区分「入队失败」和「入队成功但发送失败」：
      //   · 入队失败（staging/create 抛错）→ 文本必须还给用户；
      //   · 入队成功但 runPendingSend 抛错 → PendingSend 里已有记录（气泡会显示重试），
      //     草稿不能留，否则用户会重复发一条。
      let queued = false;
      try {
        await store.pendingSends.ensureHydrated();
        const records = await store.pendingSends.list(sessionId);
        queued = records.some(
          (r) =>
            r.createdAt >= startedAt - 2000 &&
            r.text === text &&
            r.state !== 'abandoned',
        );
      } catch {
        queued = false;
      }
      if (queued) {
        await draftStore.clear(sessionId);
      } else {
        setDraft(text);
        setDrafts(pendingAttachments);
        draftStore.set(sessionId, text);
      }
      setSendError(describeSendError(e));
    } finally {
      setSending(false);
      setAttaching(false);
    }
  }, [draft, drafts, sending, sessionId, store, jumpToBottom, active, readOnly]);

  const retryPendingSend = useCallback(
    async (record: PendingSendRecord) => {
      if (retryingPendingId) return;
      setRetryingPendingId(record.requestId);
      setSendError(undefined);
      try {
        await store.retryPending(sessionId, record.requestId);
        jumpToBottom();
      } catch (e) {
        setSendError(describeSendError(e));
      } finally {
        setRetryingPendingId(undefined);
      }
    },
    [retryingPendingId, sessionId, store, jumpToBottom],
  );

  const confirmRemovePending = useCallback(async () => {
    if (!pendingRemove || removingPendingId) return;
    const requestId = pendingRemove.requestId;
    setRemovingPendingId(requestId);
    setSendError(undefined);
    try {
      await store.abandonPending(sessionId, requestId);
      setPendingRemove(null);
    } catch (e) {
      if (e instanceof PendingSendStoreError && e.code === 'cleanup-failed') {
        // abandoned 已落盘，不能让用户以为仍可发送；明确报告附件待补清。
        setPendingRemove(null);
        setSendError(e.message);
      } else {
        setSendError(e instanceof Error ? `移除失败：${e.message}` : '移除失败，请稍后重试');
      }
    } finally {
      setRemovingPendingId(undefined);
    }
  }, [pendingRemove, removingPendingId, sessionId, store]);

  const renderBlocks = useCallback(
    (
      blocks: Block[],
      keyPrefix: string,
      opts?: { onLongPressText?: () => void; turnRunning?: boolean },
    ) => {
      const isTurnLive = opts?.turnRunning ?? false;
      const nodes = blocks.map((b, i) => {
        // 管家页只显示「人话」：工具调用留给队员事件流。
        // 但思考过程要留 —— 它在生成时可见，能明显减轻「干等着」的焦虑；
        // 跑完就自动收起成一行，不占地方。
        if (butler) {
          if (b.kind === 'text') {
            return (
              <AssistantText
                key={`${keyPrefix}-t${i}`}
                text={b.text}
                sessionId={sessionId}
                onLongPress={opts?.onLongPressText}
              />
            );
          }
          if (b.kind === 'reasoning') {
            const isLive = i === blocks.length - 1 && isTurnLive;
            return (
              <ButlerThinking key={`${keyPrefix}-r${i}`} text={b.text} live={isLive} />
            );
          }
          // 交付物：管家 present 出来的图片/文件，渲染成可点开的卡片
          if (b.kind === 'file') {
            return (
              <View key={`${keyPrefix}-f${i}`} style={styles.fileBlockWrap}>
                <FileCard
                  path={b.path}
                  alt={b.description}
                  image={isImagePath(b.path)}
                  sessionId={sessionId}
                />
              </View>
            );
          }
          return null;
        }
        if (b.kind === 'text') {
          return (
            <AssistantText
              key={`${keyPrefix}-t${i}`}
              text={b.text}
              sessionId={sessionId}
              onLongPress={opts?.onLongPressText}
            />
          );
        }
        if (b.kind === 'reasoning') {
          const isLive = i === blocks.length - 1 && isTurnLive;
          return <ThinkingAccordion key={`${keyPrefix}-r${i}`} text={b.text} done={!isLive} />;
        }
        if (b.kind === 'file') {
          return (
            <View key={`${keyPrefix}-f${i}`} style={styles.fileBlockWrap}>
              <FileCard
                path={b.path}
                alt={b.description}
                image={isImagePath(b.path)}
                sessionId={sessionId}
              />
            </View>
          );
        }
        return <ToolCard key={`${keyPrefix}-c${i}`} block={b} />;
      });

      return nodes;
    },
    [butler, sessionId, styles.fileBlockWrap],
  );

  // 空会话 = 还没有任何轮次、也没有内容；这种会话连不上属于正常（follow 流可能还没就绪）
  const isBlankChat = chat.turns.length === 0 && chat.items.length === 0;

  // 顶部显示的项目名（取路径最后一段）
  const butlerWsName = useMemo(() => {
    if (!butlerWorkspace) return null;
    const seg = butlerWorkspace.split(/[\\\\/]/).filter(Boolean).pop();
    return seg ?? butlerWorkspace;
  }, [butlerWorkspace]);

  // 最近一轮里还挂着的审批请求（已决的会被 fold 过滤掉）
  const pendingApprovals = useMemo(() => {
    const last = chat.turns.at(-1);
    return last?.approvals ?? [];
  }, [chat.turns]);

  /**
   * 长按消息打开的操作面板（复制全文 / 选择文本）。
   *
   * 正文在聊天流里不做 selectable（长按要留给面板）；需要按词/按段选择时，
   * 进面板里的「选择文本」模式（同一个 Modal 内切换，避免两个 Modal 打架）。
   */
  const [messageAction, setMessageAction] = useState<{text: string; reply?: {turn: number; step: number}; scope: object} | null>(null);
  const [forkTarget, setForkTarget] = useState<{turn: number; step: number; scope: object} | null>(null);
  const [forking, setForking] = useState(false);
  const [forkNotice, setForkNotice] = useState('');
  const forkLock = useRef(false);
  const openMessageActions = useCallback((text: string, reply?: {turn: number; step: number}) => {
    setMessageAction({text, reply, scope: conversationLive.current.scope});
  }, []);
  const canFork = !!messageAction?.reply && messageAction.scope === sendScope && active && foreground &&
    !butler && !readOnly && !sending && !store.authInvalidated && store.connection === 'connected' &&
    store.canPrepareForkReply(sessionId, messageAction.reply);
  const confirmFork = async () => {
    if (!forkTarget || forkLock.current || forkTarget.scope !== conversationLive.current.scope ||
        !conversationLive.current.active || butler || readOnly) return;
    forkLock.current = true; setForking(true); setForkNotice('');
    try {
      const created = await store.forkReply(sessionId, forkTarget);
      void store.loadSessions();
      if (conversationLive.current.scope === forkTarget.scope && conversationLive.current.active) {
        setForkTarget(null);
        nav.push('Chat', {sessionId: created.sessionId, title: '分叉会话', forkSourceSessionId: sessionId, forkSourceTitle: title});
      }
    } catch (error) {
      if (conversationLive.current.scope === forkTarget.scope && conversationLive.current.active) {
        setForkTarget(null);
        const createdId = error && typeof error === 'object' && 'forkSessionId' in error ? String(error.forkSessionId) : '';
        setForkNotice(createdId
          ? `新分支已创建（${createdId}），但未确认可以安全打开。请在电脑端核对其排队消息；不会重复创建。`
          : '未确认分叉结果。请先核对电脑端会话列表；不会自动重试创建。');
      }
    } finally {
      forkLock.current = false;
      setForking(false);
    }
  };

  /**
   * F-02 执行过程组：每轮一个组，只在该轮第一个 assistant item 上渲染；
   * 同轮后续 step 的 item 直接跳过（内容已经在组里）。
   */
  const workGroups = useMemo(() => buildWorkGroupMap(chat.turns), [chat.turns]);
  const firstAssistantKey = useMemo(() => {
    const map = new Map<number, string>();
    for (const i of chat.items) {
      if (i.kind === 'assistant' && !map.has(i.turn)) map.set(i.turn, i.key);
    }
    return map;
  }, [chat.items]);
  const lastTurnNo = chat.turns.length > 0 ? chat.turns[chat.turns.length - 1]!.turn : -1;
  const approvalCard = readOnly ? null : (
    <ApprovalBanner
      // 与同一输入区里的 ChatComposer 是兄弟节点，key 不能都等于 sessionId
      key={`approval:${sessionId}`}
      inline={butler}
      sessionId={sessionId}
      relatedSessionIds={butler ? relatedApprovalSessions : undefined}
      approvals={(store.pendingApprovals ?? []).map(a => ({ ...a, id: a.rpcId }))}
      readonlyApprovals={pendingApprovals}
      gatewayOnline={store.gatewayStatus === 'online'}
      authInvalidated={store.authInvalidated ? isForbiddenRejection(store.connectionError) ? 'forbidden' : true : false}
      serverResolvedIds={store.resolvedApprovalIds}
      authoritativePendingAt={store.authoritativeApprovalAt}
      sessions={store.sessions}
      onAnswer={(a, outcome) => {
        const hit = (store.pendingApprovals ?? []).find(p => p.rpcId === a.id && p.sessionId === a.sessionId);
        if (!hit) return false;
        return store.answerApproval(hit, outcome);
      }}
      onOpenSession={(targetSessionId, targetTitle) => nav.push('Chat', { sessionId: targetSessionId, title: targetTitle })}
    />
  );

  // 审批网关的连/断已经上移到 App 级（见 App.tsx 的 GlobalNotices）。
  //
  // 原来在这里 connect + 卸载时 disconnect，问题有两个：
  //   1. 离开聊天页就收不到审批了（在列表页看审批时按钮点不了）
  //   2. 每次进会话都重新申请配对码，链路更长、更容易失败
  // 网关是旁路连接，常驻更稳。

  const statusLabel = chat.loading
    ? '加载中'
    : chat.running
      ? butler
        ? '管家在安排 · 你可以继续说'
        : '进行中'
      : chat.turns.length > 0
        ? `${chat.turns.length} 轮`
        : '空会话';

  return (
    <View style={styles.root} testID={`chat-screen:${sessionId}`} collapsable={false}
      accessibilityElementsHidden={!active} importantForAccessibility={active ? 'auto' : 'no-hide-descendants'}>
      <Header
        title={title ?? '对话'}
        subtitle={readOnly ? '只读 · 执行记录' : undefined}
        compact
        metadata={!butler ? <View style={styles.headerMeta}>
          {!chat.running && !chat.loading ? <Text style={styles.statusText}>{statusLabel}</Text> : null}
          <ModelSwitcher compact sessionId={sessionId} currentProvider={chat.provider} currentModel={chat.model}
            currentReasoningEffort={chat.reasoningEffort} contextUsed={chat.contextUsed} contextWindow={chat.contextWindow}
            tokenUsage={chat.tokenUsage} onChanged={() => void store.refreshChatMeta(sessionId)} />
        </View> : undefined}
        right={
          butler ? (
            <View style={styles.headerRight}>
              <Pressable
                onPress={() => nav.push('ButlerTasks', { cwd: butlerWorkspace ?? '' })}
                hitSlop={10}
                style={({ pressed }: { pressed: boolean }) => [
                  styles.taskBtn,
                  pressed ? { opacity: 0.6 } : null,
                ]}
                accessibilityRole="button"
                accessibilityLabel="管家任务"
              >
                <Text style={styles.taskBtnText}>任务</Text>
              </Pressable>
              <Pressable
                onPress={() => setSwitchWs(true)}
                hitSlop={10}
                style={({ pressed }: { pressed: boolean }) => [
                  styles.wsBtn,
                  pressed ? { opacity: 0.6 } : null,
                ]}
                accessibilityRole="button"
                accessibilityLabel="切换项目"
              >
                <Text style={styles.wsBtnText} numberOfLines={1}>
                  {butlerWsName ?? '选项目'}
                </Text>
                <Text style={styles.wsBtnChevron}>⌄</Text>
              </Pressable>
            </View>
          ) : null
        }
      />

      {forkSource ? <View style={[styles.statusRow, {maxWidth: tv.layout.chatMaxWidth, width: '100%', alignSelf: 'center'}]}>
        <Text style={[styles.statusText, {flex: 1}]}>对话分支 · 项目文件保持当前状态</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="返回原会话" style={{minHeight: 44, justifyContent: 'center'}}
          onPress={() => returnToForkSource(nav, forkSource)}>
          <Text style={{color: tv.colors.accent, fontSize: tv.type.sm}}>返回原会话</Text>
        </Pressable>
      </View> : null}
      {forkNotice ? <View style={styles.errorBar}><Text style={styles.errorText}>{forkNotice}</Text></View> : null}
      {/* 管家页顶部：团队头像条（点开看谁在干什么） */}
      {butler ? <TeamStrip team={chat.agentTeam} onOpen={() => setTeamOpen(true)} /> : null}

      {/* 任务完成提示 */}
      {notice ? (
        <Pressable
          onPress={() => store.dismissNotice(notice.id)}
          style={styles.noticeBar}
          accessibilityRole="button"
          accessibilityLabel="关闭提示"
        >
          <View style={styles.noticeDot} />
          <Text style={styles.noticeText} numberOfLines={2}>
            {notice.text}
          </Text>
        </Pressable>
      ) : null}

      {/* Idle metadata lives with the title; active work keeps a clear status. */}
      {butler || chat.running || chat.loading ? <View style={styles.statusRow}>
        <View style={styles.statusLeft}>
          {chat.running ? <ThinkingDots color={tv.colors.accent} /> : null}
          <Text
            style={[styles.statusText, chat.running && { color: tv.colors.accentBright }]}
          >
            {statusLabel}
          </Text>
        </View>
        {butler ? <ModelSwitcher
          sessionId={sessionId}
          currentProvider={chat.provider}
          currentModel={chat.model}
          currentReasoningEffort={chat.reasoningEffort}
          contextUsed={chat.contextUsed}
          contextWindow={chat.contextWindow}
          tokenUsage={chat.tokenUsage}
          onChanged={() => void store.refreshChatMeta(sessionId)}
        /> : null}
      </View> : null}

      {/* 管家模式：闲聊 / 计划（居中，仅管家页出现） */}
      {butler ? <SlideSegmented
          compact
          options={[
            { value: 'chat' as const, label: '闲聊' },
            { value: 'plan' as const, label: '计划' },
          ]}
          value={butlerMode}
          onChange={switchButlerMode}
        /> : null}

      {/* 加载失败必须让用户知道。
          之前这里加了「空会话且没内容就不显示」的条件，理由是「静默重试即可」——
          结果后端明明有 46 条记录、App 却只显示「空调话」，用户完全不知道为什么。
          错误信息宁可打扰，也好过让人对着空白猜。 */}
      {chat.error ? (
        <View style={styles.errorBar}>
          <Text style={styles.errorText} numberOfLines={3}>
            {chat.error}
          </Text>
        </View>
      ) : null}

      {/* Edge-to-edge Android windows may keep their full height above the IME.
          Measure overlap on both platforms to keep the composer and jump button reachable. */}
      <KeyboardAvoidingView
        style={styles.flex}
        behavior="padding"
        keyboardVerticalOffset={0}
      >
        {/* Anchor absolute controls inside the area remaining above the keyboard padding. */}
        <View style={styles.flex}>
        {/*
          ⚠️ 用 FlatList 而不是 ScrollView + map：长会话（100 轮以上）
          一次性渲染所有消息会明显卡顿。FlatList 只渲染可视区域附近的项。

          几个容易踩的点：
          1. `onContentSizeChange` 在 FlatList 里也会触发，行为一致；
          2. 自动滚到底用 `scrollToEnd`，但只在「本来就在底部」时才滚，
             否则用户往上翻历史时会被强行拽回底部；
          3. 「加载更早」按钮放在 ListHeaderComponent —— 它在列表最上方，
             和原来的视觉位置一致。
        */}
        <FlatList
          ref={scrollRef}
          style={styles.scroll}
          contentContainerStyle={styles.scrollContent}
          data={chat.items}
          keyExtractor={(item: ChatItem) => item.key}
          // 长会话性能：控制首屏和每批渲染量
          initialNumToRender={14}
          maxToRenderPerBatch={12}
          windowSize={9}
          removeClippedSubviews={false}
          /*
            「加载更早」把旧消息插到头部时，让 RN 自己维持当前可见位置，
            否则用户正在读的那一行会被顶下去（一次翻页能跳半屏）。
            只在头部插入时生效；正常追加（新消息）不受影响。
          */
          maintainVisibleContentPosition={anchorReady ? { minIndexForVisible: 0 } : undefined}
          onScroll={onListScroll}
          onScrollBeginDrag={beginDrag}
          onScrollEndDrag={event => { onListScroll(event); endDrag(); }}
          onMomentumScrollBegin={beginMomentum}
          onMomentumScrollEnd={event => { onListScroll(event); endMomentum(); }}
          onLayout={viewportChanged}
          scrollEventThrottle={100}
          onContentSizeChange={contentSizeChanged}
          ListHeaderComponent={
            chat.hasOlder ? (
              <Pressable
                style={({ pressed }: { pressed: boolean }) => [
                  styles.loadOlder,
                  pressed ? { opacity: 0.6 } : null,
                ]}
                onPress={() => void store.loadOlder(sessionId)}
                disabled={chat.loadingOlder}
              >
                {chat.loadingOlder ? (
                  <ActivityIndicator size="small" color={tv.colors.textTertiary} />
                ) : (
                  <Text style={styles.loadOlderText}>↑ 加载更早的消息</Text>
                )}
              </Pressable>
            ) : null
          }
          ListEmptyComponent={
            chat.loading ? (
              <View style={styles.loadingBox}>
                <ActivityIndicator color={tv.colors.accent} />
                <Text style={styles.loadingText}>正在读取会话…</Text>
              </View>
            ) : (
              <View style={styles.emptyBox}>
                <Text style={styles.emptyMark}>{butler ? '◈' : '◇'}</Text>
                <Text style={styles.emptyTitle}>{butler ? '管家' : title ?? '新会话'}</Text>
                <Text style={styles.emptyText}>
                  {butler
                    ? '告诉管家你要做什么\n它会拆解任务、派给队员，再汇总给你'
                    : `在下面输入第一条消息\n指令会在电脑上执行`}
                </Text>
              </View>
            )
          }
          ListFooterComponent={
            <>
              {butler ? approvalCard : null}
              {pendingSends.map((record) => (
                <PendingSendBubble
                  key={record.requestId}
                  record={record}
                  busy={retryingPendingId === record.requestId || removingPendingId === record.requestId}
                  onRetry={retryPendingSend}
                  onRemove={setPendingRemove}
                />
              ))}
              {chat.running ? (
                <View style={styles.liveRow}>
                  <ThinkingDots color={tv.colors.accent} size="large" />
                  <Text style={styles.liveText}>{butler ? '管家在思考…' : '继续中…'}</Text>
                </View>
              ) : null}
              <View style={{ height: space.lg }} />
            </>
          }
          renderItem={({ item }: { item: ChatItem }) => {
            // F-02：执行过程组（思考 + 工具）默认折叠；最终回答单独渲染在组外。
            // 管家模式（butler）不启用：它本来就把工具藏在队员事件流里。
            const group = item.kind === 'assistant' && !butler ? workGroups.get(item.turn) : undefined;
            if (group && firstAssistantKey.get(item.turn) !== item.key) return null;
            return (
              <ChatItemRow
                item={item}
                group={group}
                turnRunning={chat.running && item.turn === lastTurnNo}
                doneTaskCount={butler && item.kind === 'assistant' ? item.completionTaskCount ?? 0 : 0}
                sessionId={sessionId}
                uploadApi={store.upload}
                allowReveal={active}
                openMessageActions={openMessageActions}
                renderBlocks={renderBlocks}
                dividerStyle={styles.divider}
                dividerLineStyle={styles.dividerLine}
                dividerTextStyle={styles.dividerText}
              />
            );
          }}
        />

        {/* 输入区（队员事件流是只读的，不显示） */}
        {readOnly ? null : (
        <>
        <View
          style={[
            styles.composerWrap,
            {
              paddingBottom:
                kbHeight > 0 ? space.sm : embedded ? space.sm : Math.max(insets.bottom, space.sm),
            },
          ]}
          onLayout={(e: { nativeEvent: { layout: { height: number } } }) => {
            const h = Math.round(e.nativeEvent.layout.height);
            // 输入区高度变化（草稿栏 / 打断按钮 / 报错行）→ 回到底部按钮跟着让位
            setComposerHeight((prev) => (prev === h ? prev : h));
          }}
        >
          {!butler ? approvalCard : null}

          {/* 普通聊天用底部团队条；管家模式用顶部头像条，别重复 */}
          {butler ? null : <TeamBar team={chat.agentTeam} />}

          {sendError ? (
            <View style={styles.errRow}>
              <Text style={styles.errText} numberOfLines={2}>
                {sendError}
              </Text>
              <Pressable onPress={() => setSendError(undefined)} hitSlop={10}>
                <Text style={styles.errClose}>✕</Text>
              </Pressable>
            </View>
          ) : null}

          <HostQueuePanel key={`${recoveryKey}:${sessionId}`} source={store} sessionId={sessionId} scope={sendScope}
            recoveryScope={recoveryKey} busy={chat.running}
            enabled={active && foreground && !readOnly && !sending && !attaching && draftReady === sessionId && store.connection === 'connected' && !store.authInvalidated}
            onRestore={copy => {try {restoreWithdrawn(copy);} catch (error) {setSendError(error instanceof Error ? error.message : '恢复草稿失败');}}}/>
          {referenceVisible ? <ReferenceSuggestions source={store} sessionId={sessionId} query={mentionRange?.query ?? ''}
            scope={referenceScope} manual={referenceManual} onPick={pickReference}
            onClose={() => {setReferenceManual(false); setReferenceDismissed({text: draft, caret: selection.end});}}/> : null}
          <ChatComposer
            key={sessionId}
            value={draft}
            attachments={drafts}
            sending={sending}
            uploading={attaching}
            running={chat.running}
            sendScope={sendScope}
            enabled={active && !readOnly && !store.authInvalidated}
            maxLength={MAX_DRAFT_CHARS}
            selection={selectionRequest}
            focusRequest={focusRequest}
            onSelectionChange={next => {setSelection(next); setSelectionRequest(undefined);}}
            onChangeText={(text) => {
              setDraft(text); setSelectionRequest(undefined);
              // 立即写入内存 + 300ms 防抖落盘；切换会话后回来能恢复
              draftStore.set(sessionId, text);
            }}
            onAddAttachment={() => setPickerOpen(true)}
            onRemoveAttachment={(id) => setDrafts((cur) => cur.filter((item) => item.id !== id))}
            onSend={(mode) => void send(mode)}
            onStop={() => void store.cancel(sessionId)}
          />
        </View>

        {/* 选附件：相册 / 文件 */}
        <Modal
          visible={pickerOpen}
          sheet transparent
          animationType="fade"
          statusBarTranslucent
          onRequestClose={() => setPickerOpen(false)}
        >
          <View style={[styles.sheetBackdrop, { backgroundColor: 'transparent' }]}>
        <SheetScrim color={styles.sheetBackdrop?.backgroundColor} />
            <Pressable feedback="none" style={StyleSheet.absoluteFill} onPress={() => setPickerOpen(false)} />
            <SheetPanel
              style={[
                styles.sheet,
                { paddingBottom: Math.max(insets.bottom, space.lg) },
              ]}
            >
              <View style={styles.sheetHandle} />
              <Pressable style={styles.sheetItem} accessibilityRole="button" accessibilityLabel="引用文件或会话"
                onPress={() => {setPickerOpen(false); setReferenceManual(true); setReferenceDismissed(null);}}>
                <Text style={styles.sheetIcon}>@</Text><Text style={styles.sheetLabel}>引用</Text>
                <Text style={styles.sheetHint}>项目文件或已有会话</Text>
              </Pressable>
              <Pressable
                style={({ pressed }: { pressed: boolean }) => [
                  styles.sheetItem,
                  pressed ? { backgroundColor: tv.colors.bgRaised } : null,
                ]}
                onPress={() => void addPicked('images')}
              >
                <Text style={styles.sheetIcon}>◫</Text>
                <Text style={styles.sheetLabel}>图片</Text>
                <Text style={styles.sheetHint}>从相册选（png / jpg / gif / webp）</Text>
              </Pressable>
              <Pressable
                style={({ pressed }: { pressed: boolean }) => [
                  styles.sheetItem,
                  pressed ? { backgroundColor: tv.colors.bgRaised } : null,
                ]}
                onPress={() => void addPicked('files')}
              >
                <Text style={styles.sheetIcon}>▤</Text>
                <Text style={styles.sheetLabel}>文件</Text>
                <Text style={styles.sheetHint}>任意类型的文件</Text>
              </Pressable>
              <Pressable
                style={({ pressed }: { pressed: boolean }) => [
                  styles.sheetCancel,
                  pressed ? { opacity: 0.7 } : null,
                ]}
                onPress={() => setPickerOpen(false)}
              >
                <Text style={styles.sheetCancelText}>取消</Text>
              </Pressable>
            </SheetPanel>
          </View>
        </Modal>
        </>
        )}

        {/* 回到底部：只在「用户往上翻了」时出现，浮在输入区正上方 */}
        <JumpToBottomFab
          visible={awayFromBottom}
          hasNewContent={hasNewContent}
          onPress={jumpToBottom}
          bottomOffset={readOnly ? 0 : composerHeight}
        />
        </View>
      </KeyboardAvoidingView>

      {/* 团队浮层：头像条点开，再点某个队员才进他的事件流 */}
      <TeamSheet
        visible={teamOpen}
        team={chat.agentTeam}
        onClose={() => setTeamOpen(false)}
        onOpenTasks={() => {
          setTeamOpen(false);
          nav.push('TaskBoard', { sessionId });
        }}
        onSelect={(member) => {
          setTeamOpen(false);
          nav.push('Subagent', {
            parentSessionId: sessionId,
            childSessionId: member.id,
            title: member.name,
          });
        }}
      />

      {/* 切换管家项目：换项目 = 换会话 = 换一套队员，上下文不会串 */}
      <ButlerWorkspacePicker
        visible={switchWs}
        workspaces={store.workspaces}
        allowCancel
        onCancel={() => setSwitchWs(false)}
        onPick={(path) => {
          setSwitchWs(false);
          pickButlerWorkspace(path);
        }}
      />

      {/* 长按消息 → 复制全文 / 选择文本（不常驻按钮） */}
      <MessageActionSheet
        visible={messageAction !== null && messageAction.scope === sendScope && active && foreground}
        text={messageAction?.text ?? ''}
        onClose={() => setMessageAction(null)}
        onFork={canFork ? () => {
          if (!messageAction?.reply || messageAction.scope !== conversationLive.current.scope) return;
          setForkTarget({...messageAction.reply, scope: sendScope}); setMessageAction(null);
        } : undefined}
      />
      <ConfirmSheet visible={!!forkTarget && forkTarget.scope === sendScope && active && foreground}
        title="从此回答分叉继续？"
        message="新会话会保留到这轮回答结束时的对话。原会话和草稿会保留，项目文件不会回滚。创建后不会自动发送消息。"
        confirmText={forking ? '正在创建…' : '创建分支'} cancelText="取消"
        onCancel={() => {if (!forkLock.current) setForkTarget(null);}} onConfirm={() => void confirmFork()}/>


      {/* F-05：移除待发送记录前的明确确认（不会撤回已发送消息） */}
      <ConfirmSheet
        visible={pendingRemove !== null}
        title="移除待发送消息？"
        message="移除后将隐藏这条本机待发送记录，并清理不再使用的暂存附件；不会发送消息，也不会撤回电脑端任务。"
        confirmText="移除"
        cancelText="取消"
        destructive
        onCancel={() => {
          if (!removingPendingId) setPendingRemove(null);
        }}
        onConfirm={() => void confirmRemovePending()}
      />
    </View>
  );
}

/**
 * 把发送失败的原因翻译成用户能判断的话。
 *
 * ## 为什么要区分「未知」和「失败」
 *
 * 这两件事对用户的含义完全不同：
 *
 *   · **明确没送达**（连接被拒、DNS 失败）→ 任务肯定没跑，放心重试
 *   · **结果未知**（请求发出后超时、读到一半断网）→ 任务**可能已经在
 *     电脑上跑起来了**，只是回执没回来
 *
 * 对第二种情况，绝不能简单说「发送失败」然后让用户以为没发出去 ——
 * 他可能会去电脑上手动再跑一遍，那就真的重复了。
 *
 * 好在我们的重试是**幂等**的（复用同一个 requestId，服务端会去重），
 * 所以可以明确告诉用户「直接点发送重试即可，不会重复」。
 */
function describeSendError(e: unknown): string {
  // 网络不通：消息没发出去；先保留原始分类，供下方返回可操作文案。
  const raw = e instanceof Error ? e.message : String(e);
  const kind = e && typeof e === 'object' && 'kind' in e ? String((e as { kind?: unknown }).kind) : '';
  const code = e && typeof e === 'object' && 'code' in e ? String((e as { code?: unknown }).code) : '';
  const isTimeout = /请求超时|AbortError|timeout/i.test(raw);
  const isNetworkDown = /Network request failed|ENOTFOUND|ECONNREFUSED|Network is unreachable/i.test(raw);

  if (e instanceof PendingSendPostAcceptError) {
    return (
      '服务端已受理这条消息，但本地“已受理”状态保存失败。\n' +
      '请勿把它当作没发出去：requestId 已保留，App 重启后会按“结果未知”恢复；' +
      '到时点“重试（安全）”会复用同一 ID，不会重复执行。'
    );
  }
  if (e instanceof PendingSendFailurePersistError) {
    return (
      '发送结果未知，且本地状态保存失败。\n' +
      '请先不要重复发送；App 重启后会按“结果未知”恢复，确认后再安全重试同一 requestId。'
    );
  }
  if (e instanceof PendingSendIdentityError) {
    if (e.code === 'address-changed') {
      return (
        '连接地址已变化，但还没有重新验证服务器身份，已阻止发送。\n' +
        '请重新配对确认这台服务器后，再发送消息。'
      );
    }
    return `无法确认服务器身份，已阻止发送（${e.code}）。\n请重新配对后再试。`;
  }
  if (e instanceof PendingSendStoreError) {
    if (e.code === 'limit-exceeded' || e.code === 'document-too-large') {
      return `待发送记录存储已满：${raw}\n请先处理已有待发送消息。`;
    }
    if (e.code === 'corrupt-document') {
      return '待发送缓存已损坏，已阻止发送。\n请到「我的」清除待发送缓存后重试。';
    }
    return (
      '无法安全保存待发送状态，已阻止发送（存储不可用）。\n' +
      '请检查设备存储/锁屏状态后重试。'
    );
  }
  if (code.startsWith('keychain-')) {
    return (
      '无法安全保存待发送状态，已阻止发送（安全存储不可用）。\n' +
      '请检查设备存储/锁屏状态后重试。'
    );
  }

  if (isTimeout) {
    // 最需要小心的一类：请求可能已经到达
    return (
      '发送结果未知：请求已发出但没收到回执，电脑上可能已经开始执行了。\n' +
      '请在待发送卡片上点“重试（安全）”—— 会复用同一个消息 ID，服务端自动去重，不会重复执行。'
    );
  }
  if (isNetworkDown) {
    return (
      '消息没发出去（网络不通）。\n' +
      '检查网络后在待发送卡片上点“继续发送”即可。'
    );
  }
  if (kind === 'auth') {
    return '登录凭据失效了，请回到「我的」重新连接后再发送。';
  }
  return `发送失败：${raw}\n请在待发送卡片上重试；同一请求不会重复执行。`;
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: C.bg },
    flex: { flex: 1 },

    statusRow: {
      width: '100%',
      maxWidth: layout.chatMaxWidth,
      alignSelf: 'center',
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      minHeight: 40,
      paddingHorizontal: layout.screenPadding,
      paddingVertical: 6,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: C.border,
    },
    headerMeta: {flexDirection: 'row', alignItems: 'center', maxWidth: '100%', gap: space.xs},
    statusLeft: { flexDirection: 'row', alignItems: 'center' },
    statusText: { color: C.textSecondary, fontSize: type.xs, marginLeft: 2 },

    noticeBar: {
      flexDirection: 'row',
      alignItems: 'center',
      marginHorizontal: layout.screenPadding,
      marginTop: 6,
      paddingHorizontal: space.md,
      paddingVertical: space.sm,
      borderRadius: radius.md,
      backgroundColor: C.successWash,
    },
    noticeDot: {
      width: 6,
      height: 6,
      borderRadius: 3,
      backgroundColor: C.success,
      marginRight: space.sm,
    },
    noticeText: { flex: 1, color: C.success, fontSize: type.xs },
    errorBar: {
      backgroundColor: C.dangerWash,
      paddingHorizontal: layout.screenPadding,
      paddingVertical: space.sm,
    },
    errorText: { color: C.danger, fontSize: type.xs },

    scroll: { flex: 1 },
    scrollContent: { paddingTop: space.md, paddingBottom: space.md, width: '100%', maxWidth: layout.chatMaxWidth, alignSelf: 'center' },
    loadOlder: { alignItems: 'center', paddingVertical: space.md },
    loadOlderText: { color: C.textSecondary, fontSize: type.xs },

    loadingBox: { alignItems: 'center', paddingVertical: space.xxxl },
    loadingText: { color: C.textTertiary, fontSize: type.sm, marginTop: space.md },
    emptyBox: { alignItems: 'center', paddingTop: 120, paddingHorizontal: space.xxl },
    emptyMark: { color: C.textFaint, fontSize: 40, marginBottom: space.lg },
    emptyTitle: {
      color: C.text,
      fontSize: type.xl,
      fontWeight: weight.semibold,
      marginBottom: space.sm,
      textAlign: 'center',
      letterSpacing: -0.3,
    },
    emptyText: {
      color: C.textTertiary,
      fontSize: type.sm,
      textAlign: 'center',
      lineHeight: type.sm * 1.6,
    },

    divider: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: layout.screenPadding * 2,
      marginVertical: space.lg,
    },
    dividerLine: { flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: C.border },
    dividerText: { color: C.textFaint, fontSize: type.micro, marginHorizontal: space.sm },

    liveRow: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: layout.screenPadding + 2,
      paddingVertical: space.sm,
    },
    liveText: { color: C.textSecondary, fontSize: type.xs, marginLeft: 6 },

    // 顶栏「切换项目」
    headerRight: { flexDirection: 'row', alignItems: 'center', maxWidth: '100%', gap: 6 },
    taskBtn: {
      paddingHorizontal: 9,
      paddingVertical: 5,
      borderRadius: radius.pill ?? 14,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    taskBtnText: { color: C.accent, fontSize: type.xs },
    wsBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      maxWidth: 130,
      flexShrink: 1,
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: radius.pill ?? 14,
      backgroundColor: C.bgCard,
    },
    wsBtnText: { color: C.textSecondary, fontSize: type.xs, flexShrink: 1 },
    wsBtnChevron: { color: C.textFaint, fontSize: type.micro, marginLeft: 3 },

    // 交付物卡片（assistant present 出来的文件）
    fileBlockWrap: { paddingHorizontal: layout.screenPadding },

    composerWrap: {
      width: '100%',
      maxWidth: layout.chatMaxWidth,
      alignSelf: 'center',
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: C.border,
      paddingTop: space.sm,
      backgroundColor: C.bg,
    },
    errRow: {
      flexDirection: 'row',
      alignItems: 'center',
      marginHorizontal: layout.screenPadding,
      marginBottom: space.sm,
      paddingHorizontal: space.md,
      paddingVertical: space.sm,
      borderRadius: radius.md,
      backgroundColor: C.dangerWash,
    },
    errText: { flex: 1, color: C.danger, fontSize: type.xs },
    errClose: { color: C.danger, fontSize: type.sm, marginLeft: space.sm },

    // ── 附件选择弹层 ──────────────────────────────────────────────
    sheetBackdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: C.scrim },
    sheet: {
      backgroundColor: C.bg,
      borderTopLeftRadius: radius.xl,
      borderTopRightRadius: radius.xl,
      paddingTop: space.sm,
    },
    sheetHandle: {
      alignSelf: 'center',
      width: 36,
      height: 4,
      borderRadius: 2,
      backgroundColor: C.borderStrong,
      marginBottom: space.md,
    },
    sheetItem: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: layout.screenPadding,
      paddingVertical: space.lg,
    },
    sheetIcon: {
      width: 34,
      color: C.accentBright,
      fontSize: 20,
      textAlign: 'center',
    },
    sheetLabel: { color: C.text, fontSize: type.base, fontWeight: weight.medium, width: 56 },
    sheetHint: { color: C.textFaint, fontSize: type.xs, flex: 1 },
    sheetCancel: {
      marginTop: space.sm,
      marginHorizontal: layout.screenPadding,
      paddingVertical: space.md,
      borderRadius: radius.md,
      backgroundColor: C.bgRaised,
      alignItems: 'center',
    },
    sheetCancelText: { color: C.textSecondary, fontSize: type.base },
  });
}
