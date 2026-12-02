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
  index: number;
  message: AgentThreadMessage;
  styles: AgentButlerStyles;
  onSaveToMemory?: (message: AgentThreadMessage) => void;
  onDeleteMessage?: (index: number, message: AgentThreadMessage) => void;
  onPreviewDeliverable?: (deliverable: AgentDeliverable) => void;
};

export const AgentThreadHistory = React.memo(function AgentThreadHistory({
  thread,
  styles,
  onSaveToMemory,
  onDeleteMessage,
  onPreviewDeliverable,
}: Omit<HistoryRowProps, 'index' | 'message'> & { thread: AgentThreadMessage[] }) {
  return (
    <>
      {thread.map((message, index) => {
        if (message.role === 'voice_marker') return <Text key={`voice-${message.at}-${index}`} style={[styles.bubbleSaveText, {textAlign: 'center', marginVertical: 8}]}>{message.text}</Text>;
        const Bubble = message.role === 'user' ? AgentUserBubble : AgentAssistantBubble;
        return (
          <Bubble
            key={`${message.at}-${index}`}
            index={index}
            message={message}
            styles={styles}
            onSaveToMemory={onSaveToMemory}
            onDeleteMessage={onDeleteMessage}
            onPreviewDeliverable={onPreviewDeliverable}
          />
        );
      })}
    </>
  );
});

export const AgentUserBubble = React.memo(function AgentUserBubble({
  index,
  message,
  styles,
  onSaveToMemory,
  onDeleteMessage,
}: HistoryRowProps) {
  const handleSave = useCallback(() => onSaveToMemory?.(message), [message, onSaveToMemory]);
  const handleDelete = useCallback(() => onDeleteMessage?.(index, message), [index, message, onDeleteMessage]);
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
      {onSaveToMemory || onDeleteMessage ? (
        <View style={styles.userActions}>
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
  );
});

export const AgentAssistantBubble = React.memo(function AgentAssistantBubble({
  index,
  message,
  styles,
  onSaveToMemory,
  onDeleteMessage,
  onPreviewDeliverable,
}: HistoryRowProps) {
  const { text, deliverables } = message;
  const handleSave = useCallback(() => onSaveToMemory?.(message), [message, onSaveToMemory]);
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
    <View style={styles.assistantRow}>
      <View style={styles.assistantEditorial}>
        <View style={styles.assistantHeader}>
          <Image source={RUREA_AVATAR_STATIC} style={styles.historyAvatar} resizeMode="cover" />
          <Text style={styles.assistantLabel}>Rurea</Text>
        </View>
        {hasText ? <MarkdownView text={text} inset={false} /> : null}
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
            {hasText && onSaveToMemory ? (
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
