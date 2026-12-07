/**
 * Rurea C1 增量流式输出正文（CDS 无框编辑体）：
 * - 打字机增量文本 + 陶土品牌色光标（尊重 reduceMotion，无障碍时不闪烁）；
 * - 顶部状态行采用 CDS 三点安静脉冲与柔和无边框「停止」按钮，随时可中断在途流式响应；
 * - 完成落盘前的 `settling` 过渡态与 `AssistantBubble` 视觉齐平，消除完成瞬间闪烁。
 */
import React, { useEffect, useMemo, useState } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';

import { MotionPressable as Pressable } from './MotionPressable';
import { RureaLiveAvatar } from './RureaLiveAvatar';
import { useTheme } from '../design/theme';
import type { StreamingBubbleMode } from '../core/agentStream';

const SERIF_FONT = Platform.OS === 'ios' ? 'Georgia' : 'serif';

export const STREAM_CURSOR = '▍';
const CURSOR_BLINK_MS = 530;
const DOTS_WAVE_MS = 380;

export function AgentStreamingBubble({
  mode,
  statusLabel,
  text,
  showCursor,
  canStop,
  stopDisabled = false,
  reduceMotion = false,
  avatarValue,
  onStop,
}: {
  mode: Exclude<StreamingBubbleMode, 'hidden'>;
  statusLabel: string;
  text: string;
  showCursor: boolean;
  canStop: boolean;
  stopDisabled?: boolean;
  reduceMotion?: boolean;
  avatarValue?: string;
  onStop?: () => void;
}) {
  const tv = useTheme();
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const [cursorOn, setCursorOn] = useState(true);
  const [activeDot, setActiveDot] = useState(0);

  useEffect(() => {
    if (!showCursor || reduceMotion) {
      setCursorOn(true);
      return;
    }
    setCursorOn(true);
    const timer = setInterval(() => setCursorOn((prev) => !prev), CURSOR_BLINK_MS);
    return () => clearInterval(timer);
  }, [showCursor, reduceMotion]);

  useEffect(() => {
    if (mode === 'settling' || reduceMotion) {
      setActiveDot(0);
      return;
    }
    const timer = setInterval(() => setActiveDot((prev) => (prev + 1) % 3), DOTS_WAVE_MS);
    return () => clearInterval(timer);
  }, [mode, reduceMotion]);

  if (mode === 'settling') {
    return (
      <View style={styles.row}>
        <View style={styles.editorialWrap}>
          <View style={styles.settledHeader}>
            <RureaLiveAvatar
              variant="compact"
              size={18}
              avatarValue={avatarValue}
              reduceMotionOverride={reduceMotion}
            />
            <Text style={styles.label}>{statusLabel}</Text>
          </View>
          <Text style={styles.bodyText} selectable>{text}</Text>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.row}>
      <View style={styles.editorialWrap}>
        <View style={styles.headerRow}>
          <View style={styles.statusGroup}>
            <RureaLiveAvatar
              variant="compact"
              size={18}
              active={mode !== 'stopping'}
              avatarValue={avatarValue}
              reduceMotionOverride={reduceMotion}
            />
            <View style={styles.dotsRow}>
              {[0, 1, 2].map((idx) => (
                <View
                  key={idx}
                  style={[
                    styles.waveDot,
                    { backgroundColor: idx === 1 ? tv.colors.gold : tv.colors.brand },
                    idx === activeDot || reduceMotion ? styles.waveDotActive : null,
                  ]}
                />
              ))}
            </View>
            <Text style={styles.statusText} numberOfLines={1}>{statusLabel}</Text>
          </View>
          {canStop && onStop ? (
            <Pressable
              onPress={onStop}
              disabled={stopDisabled}
              accessibilityRole="button"
              accessibilityLabel="停止当前回答"
              accessibilityState={{ disabled: stopDisabled }}
              hitSlop={6}
              style={[styles.stopBtn, stopDisabled ? styles.muted : null]}
            >
              <View style={styles.stopDot} />
              <Text style={styles.stopText}>停止</Text>
            </Pressable>
          ) : null}
        </View>
        {text.length > 0 ? (
          <Text style={styles.streamText} selectable accessibilityLiveRegion="polite">
            {text}
            {showCursor ? (
              <Text style={[styles.cursor, !cursorOn ? styles.cursorOff : null]}>
                {STREAM_CURSOR}
              </Text>
            ) : null}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  return StyleSheet.create({
    row: { paddingHorizontal: tv.layout.screenPadding, marginTop: tv.space.lg, alignItems: 'flex-start' },
    editorialWrap: {
      width: '100%',
      paddingHorizontal: tv.layout.assistantInset,
    },
    settledHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      marginBottom: 4,
    },
    label: {
      color: C.textSecondary,
      fontFamily: SERIF_FONT,
      fontSize: tv.type.xs,
      fontWeight: '600',
      letterSpacing: 0.4,
    },
    bodyText: { color: C.text, fontSize: tv.type.base, lineHeight: tv.type.base * 1.55 },
    headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
    statusGroup: { flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1 },
    dotsRow: { flexDirection: 'row', alignItems: 'center', gap: 3.5 },
    waveDot: {
      width: 4.5,
      height: 4.5,
      borderRadius: 2.25,
      backgroundColor: C.brand,
      opacity: 0.3,
    },
    waveDotActive: { opacity: 0.95 },
    statusText: { color: C.textSecondary, fontSize: tv.type.xs, fontWeight: '500', flexShrink: 1 },
    stopBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      minHeight: 28,
      paddingHorizontal: 10,
      borderRadius: tv.radius.pill,
      backgroundColor: C.fillControl,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    stopDot: { width: 6, height: 6, borderRadius: 1.5, backgroundColor: C.danger },
    stopText: { color: C.danger, fontSize: tv.type.xs, fontWeight: '600' },
    streamText: { color: C.text, fontSize: tv.type.base, lineHeight: tv.type.base * 1.55, marginTop: tv.space.xs + 2 },
    cursor: { color: C.brand, fontWeight: '700' },
    cursorOff: { opacity: 0 },
    muted: { opacity: 0.5 },
  });
}
