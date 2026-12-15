import React, {useMemo} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {useTheme} from '../design/theme';
import type {AgentRunEvent} from '../core/agent';
import {MotionPressable} from './MotionPressable';

export function BatchProgressCard({events, stop, running}: {events: AgentRunEvent[]; stop: () => void; running: boolean}) {
  const tv = useTheme();
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const event = events.slice().reverse().find(e => e.type === 'batch_progress');
  if (!event) return null;
  let progress: {done: number; total: number; item: string; current: number; statuses: string[]};
  try { progress = JSON.parse(event.detail); } catch { return null; }
  const {done, total, item, current, statuses} = progress;
  const pct = total > 0 ? Math.min(100, Math.max(0, Math.round(done * 100 / total))) : 0;
  const completedCount = statuses.filter(s => s === 'completed').length;
  const failedCount = statuses.filter(s => s === 'failed').length;
  const skippedCount = statuses.filter(s => s === 'skipped').length;
  return (
    <View accessibilityLiveRegion="polite" style={styles.card}>
      <View style={styles.header}>
        <View style={styles.titleWrap}>
          <View style={[styles.dot, {backgroundColor: running ? tv.colors.brand : tv.colors.success}]} />
          <Text style={styles.title}>批量执行</Text>
        </View>
        <View style={styles.counterPill}>
          <Text style={styles.counterText}>{done} / {total}</Text>
        </View>
      </View>
      <Text numberOfLines={2} style={styles.currentItem}>第 {current} 项 · {item}</Text>
      <View style={styles.track}>
        <View style={[styles.fill, {width: `${pct}%`}]} />
      </View>
      <View style={styles.statsRow}>
        <View style={[styles.statPill, {backgroundColor: tv.colors.successWash}]}>
          <Text style={[styles.statText, {color: tv.colors.success}]}>完成 {completedCount}</Text>
        </View>
        <View style={[styles.statPill, {backgroundColor: failedCount > 0 ? tv.colors.dangerWash : tv.colors.fillControl}]}>
          <Text style={[styles.statText, {color: failedCount > 0 ? tv.colors.danger : tv.colors.textSecondary}]}>失败 {failedCount}</Text>
        </View>
        <View style={[styles.statPill, {backgroundColor: tv.colors.fillControl}]}>
          <Text style={[styles.statText, {color: tv.colors.textSecondary}]}>跳过 {skippedCount}</Text>
        </View>
      </View>
      {running && done < total && (
        <MotionPressable accessibilityRole="button" accessibilityLabel="停止批量执行" feedback="button" onPress={stop} style={styles.stopBtn}>
          <Text style={styles.stopText}>停止批量执行</Text>
        </MotionPressable>
      )}
    </View>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const {colors: C, space, radius, type, weight, layout} = tv;
  return StyleSheet.create({
    card: {
      marginHorizontal: layout.screenPadding,
      marginTop: space.md,
      padding: space.lg,
      borderRadius: radius.lg + 2,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      gap: space.sm + 2,
    },
    header: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm},
    titleWrap: {flexDirection: 'row', alignItems: 'center', gap: 8},
    dot: {width: 8, height: 8, borderRadius: 4},
    title: {color: C.text, fontSize: type.base, fontWeight: weight.semibold},
    counterPill: {
      paddingHorizontal: 10,
      paddingVertical: 3,
      borderRadius: radius.pill,
      backgroundColor: C.brandWash,
    },
    counterText: {color: C.brand, fontSize: type.xs, fontWeight: weight.semibold, fontVariant: ['tabular-nums']},
    currentItem: {color: C.textSecondary, fontSize: type.sm, lineHeight: type.sm * 1.45},
    track: {height: 6, borderRadius: 3, backgroundColor: C.fillControl, overflow: 'hidden'},
    fill: {height: 6, borderRadius: 3, backgroundColor: C.brand},
    statsRow: {flexDirection: 'row', flexWrap: 'wrap', gap: 6},
    statPill: {paddingHorizontal: 9, paddingVertical: 3, borderRadius: radius.pill},
    statText: {fontSize: type.xs, fontWeight: weight.medium, fontVariant: ['tabular-nums']},
    stopBtn: {
      alignSelf: 'flex-start',
      minHeight: 44,
      paddingHorizontal: 16,
      borderRadius: radius.md,
      backgroundColor: C.dangerWash,
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: 2,
    },
    stopText: {color: C.danger, fontSize: type.sm, fontWeight: weight.semibold},
  });
}
