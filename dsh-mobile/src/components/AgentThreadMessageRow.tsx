import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Image, Text, View } from 'react-native';

import type {MiniAppSummary} from '../core/miniApps';
import { DataBriefCard } from './DataBriefCard';
import { AgentDeliverableList } from './AgentDeliverableCard';
import { AgentMessageAttachments } from './AgentMessageAttachments';
import { MotionCollapse } from './MotionCollapse';
import { MarkdownView } from './MarkdownView';
import { MotionPressable as Pressable } from './MotionPressable';
import { type AgentButlerStyles } from './AgentButlerStyles';
import { copyTextToClipboard } from './clipboard';
import { type AgentDeliverable, type AgentQueuedTask, type AgentThreadMessage } from '../core/agent';

import { useBrandAvatar, useDisplayName } from '../core/useBrand';

import {BuddyAvatar} from './BuddyAvatar';

type HistoryRowProps = {
  buddy?: {title: string; avatar?: string};
  onChild?: (id: string) => void;
  index: number;
  message: AgentThreadMessage;
  styles: AgentButlerStyles;
  onSaveToMemory?: (message: AgentThreadMessage) => void;
  onDeleteMessage?: (index: number, message: AgentThreadMessage) => void;
  onOpenMiniApp?: (app: MiniAppSummary) => void;
  onPreviewDeliverable?: (deliverable: AgentDeliverable) => void;
  onBuddyAvatar?: () => void;
};

export const AgentThreadHistory = React.memo(function AgentThreadHistory({
  thread, buddy, onChild,
  highlight,
  onHighlightLayout,
  styles,
  onSaveToMemory,
  onDeleteMessage,
  onPreviewDeliverable,
  onOpenMiniApp,
  onBuddyAvatar,
}: Omit<HistoryRowProps, 'index' | 'message'> & { thread: AgentThreadMessage[]; highlight?: string; onHighlightLayout?: (y: number) => void }) {
  const latest = useRef(thread);
  latest.current = thread;
  const remove = useCallback((index: number, message: AgentThreadMessage) => {
    const position = message.anchor ? latest.current.findIndex(row => row.anchor === message.anchor) : index;
    if (position >= 0) onDeleteMessage?.(position, message);
  }, [onDeleteMessage]);
  return (
    <>
      {thread.map((message, index) => {
        const key = message.anchor || [message.role, message.at, index].join('-');
        if (message.role === 'voice_marker') return <View key={key} nativeID={'rurea-row-' + key} style={styles.voiceMarkerWrap}>
          <View style={styles.voiceMarkerPill}><Text style={styles.voiceMarkerText}>{message.text}</Text></View>
        </View>;
        const Bubble = message.role === 'user' ? AgentUserBubble : AgentAssistantBubble;
        const selected = !!highlight && highlight === message.anchor;
        const bubble = (
          <Bubble
            key={key}
            index={message.anchor ? -1 : index}
            buddy={buddy} onChild={onChild}
            message={message}
            styles={styles}
            onSaveToMemory={onSaveToMemory}
            onDeleteMessage={onDeleteMessage ? remove : undefined}
            onOpenMiniApp={onOpenMiniApp}
            onPreviewDeliverable={onPreviewDeliverable}
            onBuddyAvatar={onBuddyAvatar}
          />
        );
        return selected ? <View key={message.anchor} onLayout={e => onHighlightLayout?.(e.nativeEvent.layout.y)} style={styles.attentionCard}>
          <Text style={styles.systemHint}>搜索命中 · 原消息</Text>{bubble}
        </View> : bubble;
      })}
    </>
  );
});

export const AgentUserBubble = React.memo(function AgentUserBubble({
  index,
  message,
  styles,
  onDeleteMessage,
}: HistoryRowProps) {
  const handleDelete = useCallback(() => onDeleteMessage?.(index, message), [index, message, onDeleteMessage]);
  return (
    <View nativeID={message.anchor && 'rurea-row-' + message.anchor} style={styles.userRow}>
      {message.attachments?.length ? <AgentMessageAttachments attachments={message.attachments} /> : null}
      {message.text.trim().length > 0 ? (
        <View style={styles.userBubble}>
          <Text style={styles.userText} selectable>{message.text}</Text>
        </View>
      ) : null}
      {message.steerStatus ? <Text style={styles.bubbleSaveText}>
        {message.steerStatus === 'applied' ? '已加入当前任务' : '当前任务已结束，已排到下一件'}
      </Text> : null}
      {onDeleteMessage ? (
        <View style={styles.userActions}>
          <Pressable
            onPress={handleDelete}
            accessibilityRole="button"
            accessibilityLabel="删除这条消息"
            hitSlop={6}
            style={styles.bubbleSaveBtn}
          >
            <Text style={styles.bubbleDeleteText}>删除</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
});

export function QueuedMessageRow({task, styles, onAction}: {
  task: AgentQueuedTask;
  styles: AgentButlerStyles;
  onAction: (action: 'edit' | 'steer') => void;
}) {
  const [open, setOpen] = useState(false);
  const act = (action: 'edit' | 'steer') => {
    setOpen(false);
    onAction(action);
  };
  return <View style={styles.userRow}>
    {task.attachments?.length ? <AgentMessageAttachments attachments={task.attachments} /> : null}
    {task.goal ? <View style={styles.userBubble}><Text selectable style={styles.userText}>{task.goal}</Text></View> : null}
    {task.scheduled ? <View style={styles.queuePill}><Text style={styles.queueStatus}>定时任务 · 已排队</Text></View> : <>
      <Pressable accessibilityRole="button" accessibilityLabel="排队消息操作" accessibilityState={{expanded: open}}
        feedback="button" haptic="tick" onPress={() => setOpen(previous => !previous)} style={styles.queuePill}>
        <Text style={styles.queueStatus}>已排队 · 下一轮 {open ? '▴' : '▾'}</Text>
      </Pressable>
      <View style={styles.queueMenu}>
        <MotionCollapse open={open}>
          <View style={[styles.userActions, {justifyContent: 'flex-end', gap: 8}]}>
            <Pressable accessibilityRole="button" accessibilityLabel="修改排队消息" feedback="button" onPress={() => act('edit')} style={styles.queueTarget}>
              <Text style={styles.secondaryText}>修改</Text>
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel="将排队消息插话到当前轮" feedback="button" onPress={() => act('steer')} style={[styles.queueTarget, styles.queueSteerTarget]}>
              <Text style={styles.smallActionText}>插话</Text>
            </Pressable>
          </View>
        </MotionCollapse>
      </View>
    </>}
  </View>;
}

export const AgentAssistantBubble = React.memo(function AgentAssistantBubble({
  index, buddy, onChild,
  message,
  styles,
  onDeleteMessage,
  onPreviewDeliverable,
  onOpenMiniApp,
  onBuddyAvatar,
}: HistoryRowProps) {
  const { text, deliverables } = message;
  const avatar = useBrandAvatar();
  const brandName = useDisplayName();
  const displayName = buddy?.title ?? brandName;
  const handleDelete = useCallback(() => onDeleteMessage?.(index, message), [index, message, onDeleteMessage]);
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

  const hasText = text.trim().length > 0;
  return (
    <View nativeID={message.anchor && 'rurea-row-' + message.anchor} style={styles.assistantRow}>
      <View style={styles.assistantEditorial}>
        <View style={styles.assistantHeader}>
          {buddy ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${displayName}头像，查看伙伴面板`}
              onPress={onBuddyAvatar}
              disabled={!onBuddyAvatar}
            >
              <BuddyAvatar value={buddy.avatar} size={28}/>
            </Pressable>
          ) : <Image source={avatar.source} style={styles.historyAvatar} resizeMode="cover" />}
          <Text style={styles.assistantLabel}>{displayName}</Text>
        </View>
        {hasText ? <MarkdownView text={text} inset={false} reply /> : null}
        {message.childId && <Pressable accessibilityRole="button" accessibilityLabel="查看后台任务详情" onPress={() => onChild?.(message.childId!)} style={styles.bubbleSaveBtn}><Text style={styles.smallActionText}>查看任务详情 ›</Text></Pressable>}
        {message.dataBrief && <DataBriefCard card={message.dataBrief} styles={styles} />}
        {message.miniApps?.map(app => <View key={app.id} style={styles.miniAppCard}>
          <View style={styles.miniAppHead}>
            <View style={styles.miniAppIconBox}>
              <Text style={styles.miniAppIcon}>{app.icon}</Text>
            </View>
            <View style={styles.miniAppMeta}>
              <Text style={styles.menuLabel} numberOfLines={1}>{app.name}</Text>
              {app.description ? <Text style={styles.menuDesc} numberOfLines={2}>{app.description}</Text> : null}
            </View>
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel="打开小工具" feedback="button" onPress={() => onOpenMiniApp?.(app)}
            style={styles.miniAppOpenBtn}><Text style={styles.miniAppOpenText}>打开小工具</Text></Pressable>
        </View>)}
        {deliverables?.length ? (
          <AgentDeliverableList deliverables={deliverables} onPreview={onPreviewDeliverable} />
        ) : null}
        {hasText || onDeleteMessage ? (
          <View style={styles.assistantActions}>
            {hasText ? (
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
            ) : null}
            {onDeleteMessage ? (
              <Pressable
                onPress={handleDelete}
                accessibilityRole="button"
                accessibilityLabel="删除这条消息"
                hitSlop={6}
                style={styles.bubbleSaveBtn}
              >
                <Text style={styles.bubbleDeleteText}>删除</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </View>
    </View>
  );
});
