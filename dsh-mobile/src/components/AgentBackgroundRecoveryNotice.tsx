import React from 'react';
import { Text, View } from 'react-native';

import { MotionPressable as Pressable } from './MotionPressable';
import { type AgentButlerStyles } from './AgentButlerStyles';

export function AgentBackgroundRecoveryNotice({
  visible,
  styles,
  title,
  hint,
  actionLabel,
  busy,
  autoStartEnabled,
  onAction,
  onDisableAutoStart,
  onDismiss,
}: {
  visible: boolean;
  styles: AgentButlerStyles;
  title: string;
  hint: string;
  actionLabel: string;
  busy: boolean;
  autoStartEnabled: boolean;
  onAction: () => void;
  onDisableAutoStart: () => void;
  onDismiss: () => void;
}) {
  if (!visible) return null;
  return (
    <View style={styles.bgRecovery}>
      <View style={styles.bgRecoveryText}>
        <Text style={styles.bgRecoveryTitle}>{title}</Text>
        <Text style={styles.bgRecoveryHint} numberOfLines={2}>
          {hint}
        </Text>
      </View>
      <Pressable
        onPress={onAction}
        disabled={busy}
        accessibilityRole="button"
        accessibilityLabel={actionLabel}
        style={[styles.bgRecoveryAction, busy ? styles.muted : null]}
      >
        <Text style={styles.bgRecoveryActionText}>{busy ? '…' : actionLabel}</Text>
      </Pressable>
      {autoStartEnabled ? (
        <Pressable
          onPress={onDisableAutoStart}
          accessibilityRole="button"
          accessibilityLabel="关闭自动启动后台屏"
          style={styles.bgRecoveryAction}
        >
          <Text style={styles.bgRecoveryActionText}>关闭自动</Text>
        </Pressable>
      ) : (
        <Pressable
          onPress={onDismiss}
          accessibilityRole="button"
          accessibilityLabel="忽略后台屏提示"
          style={styles.bgRecoveryAction}
        >
          <Text style={styles.bgRecoveryActionText}>忽略</Text>
        </Pressable>
      )}
    </View>
  );
}
