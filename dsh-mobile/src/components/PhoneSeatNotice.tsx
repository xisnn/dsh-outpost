import React from 'react';
import { Text, View } from 'react-native';

import { MotionPressable as Pressable } from './MotionPressable';
import { type AgentSnapshot } from '../core/agent';
import { type AgentButlerStyles } from './AgentButlerStyles';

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
