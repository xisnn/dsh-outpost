import { ThemedTextInput as TextInput } from './ThemedTextInput';
import React from 'react';
import { Text, View, StyleSheet } from 'react-native';

import { MotionModal as Modal, SheetPanel, SheetContentScrollView, SheetScrim } from './MotionModal';
import { MotionPressable as Pressable } from './MotionPressable';
import { type AgentSessionSummary, type AgentSnapshot } from '../core/agent';
import { formatShortTime } from '../core/agentPersistence';
import { type AgentButlerStyles } from './AgentButlerStyles';

export function AgentSessionsSheet({
  visible,
  styles,
  sessions,
  textFaint,
  activeSessionId,
  sessionControlsLocked,
  sessionBusy,
  downgradeBlocked,
  renamingSessionId,
  renameTitle,
  onClose,
  onCreate,
  onSelect,
  onBeginRename,
  onRenameTitleChange,
  onCommitRename,
  onCancelRename,
  onDelete,
}: {
  visible: boolean;
  styles: AgentButlerStyles;
  sessions: AgentSessionSummary[];
  textFaint: string;
  activeSessionId: string;
  sessionControlsLocked: boolean;
  sessionBusy: boolean;
  downgradeBlocked: boolean;
  renamingSessionId: string | null;
  renameTitle: string;
  onClose: () => void;
  onCreate: () => void;
  onSelect: (sessionId: string) => void;
  onBeginRename: (session: AgentSessionSummary) => void;
  onRenameTitleChange: (title: string) => void;
  onCommitRename: () => void;
  onCancelRename: () => void;
  onDelete: (session: AgentSessionSummary) => void;
}) {
  return (
    <Modal
      visible={visible}
      sheet transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View style={[styles.sheetBackdrop, { backgroundColor: 'transparent' }]}>
        <SheetScrim color={styles.sheetBackdrop?.backgroundColor} />
        <Pressable
          feedback="none"
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessible={false}
        />
        <SheetPanel style={styles.sheetCard}>
          <View style={styles.sheetHandle} />
          <View style={styles.sheetHeader}>
            <View>
              <Text style={styles.sheetTitle}>对话列表</Text>
              <Text style={styles.sheetSub}>共 {sessions.length} 个会话 · 本地持久化保留</Text>
            </View>
            <Pressable
              onPress={onCreate}
              disabled={sessionControlsLocked}
              accessibilityRole="button"
              accessibilityLabel="在抽屉中新建对话"
              style={[styles.newSessionPill, sessionControlsLocked ? styles.muted : null]}
            >
              <Text style={styles.newSessionPillText}>＋ 新对话</Text>
            </Pressable>
          </View>

          <SheetContentScrollView style={styles.sheetScroll} keyboardShouldPersistTaps="handled">
            {sessions.map((session) => {
              const isActive = session.id === activeSessionId;
              const phase = session.runPhase;
              const status = phase === 'waiting_user' ? '等待确认' : phase === 'waiting_phone_seat' ? '等待手机座位'
                : phase === 'running' || phase === 'stopping' ? '进行中' : phase === 'completed' ? '已完成' : '';
              const deleteLocked = sessionControlsLocked || Boolean(status && phase !== 'completed');
              const isRenaming = renamingSessionId === session.id;
              return (
                <View key={session.id} style={[styles.sessionRow, isActive ? styles.sessionRowActive : null]}>
                  {isRenaming ? (
                    <View style={styles.renameRow}>
                      <TextInput
                        style={styles.renameInput}
                        value={renameTitle}
                        onChangeText={onRenameTitleChange}
                        placeholder="输入会话名称"
                        placeholderTextColor={textFaint}
                        maxLength={40}
                        accessibilityLabel="会话新名称"
                      />
                      <Pressable onPress={onCommitRename} style={styles.smallActionInline}>
                        <Text style={styles.smallActionText}>保存</Text>
                      </Pressable>
                      <Pressable onPress={onCancelRename} style={styles.smallActionInline}>
                        <Text style={styles.sessionMeta}>取消</Text>
                      </Pressable>
                    </View>
                  ) : (
                    <View style={styles.sessionItemRow}>
                      <Pressable
                        onPress={() => {
                          if (!isActive && !sessionControlsLocked) onSelect(session.id);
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
                          {status ? status + ' · ' : ''}{session.messageCount} 条 · {formatShortTime(session.updatedAt) || '新建'}
                          {session.compactedCount ? ` · 已压缩 ${session.compactedCount} 条` : ''}
                          {session.preview ? ` · ${session.preview}` : ''}
                        </Text>
                      </Pressable>
                      <Pressable
                        onPress={() => onBeginRename(session)}
                        disabled={sessionBusy || downgradeBlocked}
                        accessibilityRole="button"
                        accessibilityLabel={`重命名会话 ${session.title}`}
                        style={styles.smallActionInline}
                      >
                        <Text style={styles.smallActionText}>改名</Text>
                      </Pressable>
                      <Pressable
                        onPress={() => onDelete(session)}
                        disabled={deleteLocked}
                        accessibilityRole="button"
                        accessibilityLabel={`删除会话 ${session.title}`}
                        style={[styles.smallActionInline, deleteLocked ? styles.muted : null]}
                      >
                        <Text style={styles.deleteSessionText}>删除</Text>
                      </Pressable>
                    </View>
                  )}
                </View>
              );
            })}
          </SheetContentScrollView>
        </SheetPanel>
      </View>
    </Modal>
  );
}

export function PhoneSeatNotice({ snapshot, styles, onView, onCancel }: {
  snapshot: AgentSnapshot | null;
  styles: AgentButlerStyles;
  onView: (id: string) => void;
  onCancel: () => void;
}) {
  if (snapshot?.phase !== 'waiting_phone_seat' || !snapshot.holderThreadId) return null;
  return (
    <View style={[styles.systemCard, styles.attentionCard]}>
      <Text style={styles.systemTitle}>正在等待「{snapshot.holderThreadTitle ?? '其他对话'}」用完手机</Text>
      <View style={styles.actions}>
        <Pressable accessibilityRole="button" accessibilityLabel="去查看" onPress={() => onView(snapshot.holderThreadId!)} style={styles.smallActionInline}>
          <Text style={styles.smallActionText}>去查看</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="取消等待" onPress={() => onCancel()} style={styles.smallActionInline}>
          <Text style={styles.smallActionText}>取消等待</Text>
        </Pressable>
      </View>
    </View>
  );
}
