import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Image, Text, View } from 'react-native';

import { AgentDeliverableList } from './AgentDeliverableCard';
import { AgentMessageAttachments } from './AgentMessageAttachments';
import { MarkdownView } from './MarkdownView';
import { MotionPressable as Pressable } from './MotionPressable';
import { type AgentButlerStyles } from './AgentButlerStyles';
import { copyTextToClipboard } from './clipboard';
import { type AgentDeliverable, type AgentThreadMessage } from '../core/agent';

const RUREA_AVATAR_STATIC = require('../rurea/assets/rurea-avatar.jpg');

type HistoryRowProps = {
  message: AgentThreadMessage;
  styles: AgentButlerStyles;
  onSaveToMemory?: (message: AgentThreadMessage) => void;
  onPreviewDeliverable?: (deliverable: AgentDeliverable) => void;
};

export const AgentThreadHistory = React.memo(function AgentThreadHistory({
  thread,
  styles,
  onSaveToMemory,
  onPreviewDeliverable,
}: Omit<HistoryRowProps, 'message'> & { thread: AgentThreadMessage[] }) {
  return (
    <>
      {thread.map((message, index) => {
        const Bubble = message.role === 'user' ? AgentUserBubble : AgentAssistantBubble;
        return (
          <Bubble
            key={`${message.at}-${index}`}
            message={message}
            styles={styles}
            onSaveToMemory={onSaveToMemory}
            onPreviewDeliverable={onPreviewDeliverable}
          />
        );
      })}
    </>
  );
});

export const AgentUserBubble = React.memo(function AgentUserBubble({
  message,
  styles,
  onSaveToMemory,
}: HistoryRowProps) {
  const handleSave = useCallback(() => onSaveToMemory?.(message), [message, onSaveToMemory]);
  return (
    <View style={styles.userRow}>
      {message.attachments?.length ? <AgentMessageAttachments attachments={message.attachments} /> : null}
      {message.text.trim().length > 0 ? (
        <View style={styles.userBubble}>
          <Text style={styles.userText} selectable>{message.text}</Text>
        </View>
      ) : null}
      {message.steerStatus ? <Text style={styles.bubbleSaveText}>
        {message.steerStatus === 'applied' ? '已加入当前任务' : '当前任务已结束，已排到下一件'}
      </Text> : null}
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

export const AgentAssistantBubble = React.memo(function AgentAssistantBubble({
  message,
  styles,
  onSaveToMemory,
  onPreviewDeliverable,
}: HistoryRowProps) {
  const { text, deliverables } = message;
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
        {text.trim() ? <MarkdownView text={text} inset={false} /> : null}
        {deliverables?.length ? (
          <AgentDeliverableList deliverables={deliverables} onPreview={onPreviewDeliverable} />
        ) : null}
        {text.trim() ? (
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
                accessibilityLabel="将 Rurea 回复存为记忆"
                hitSlop={6}
                style={styles.bubbleSaveBtn}
              >
                <Text style={styles.bubbleSaveText}>存为记忆</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </View>
    </View>
  );
});
