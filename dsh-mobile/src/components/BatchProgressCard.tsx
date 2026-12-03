import React from 'react';
import {Text, View} from 'react-native';
import {useTheme} from '../design/theme';
import type {AgentRunEvent} from '../core/agent';
import {MotionPressable} from './MotionPressable';

export function BatchProgressCard({events, stop, running}: {events: AgentRunEvent[]; stop: () => void; running: boolean}) {
  const {colors, space, radius} = useTheme();
  const event = events.slice().reverse().find(e => e.type === 'batch_progress');
  if (!event) return null;
  let progress: {done: number; total: number; item: string; current: number; statuses: string[]};
  try { progress = JSON.parse(event.detail); } catch { return null; }
  const {done, total, item, current, statuses} = progress;
  return <View accessibilityLiveRegion="polite" style={{marginHorizontal: space.md, padding: space.md, borderRadius: radius.md, backgroundColor: colors.bgRaised, gap: space.xs}}>
    <Text style={{color: colors.text, fontWeight: '700'}}>批量执行　{done} / {total}</Text>
    <Text numberOfLines={2} style={{color: colors.textSecondary}}>第 {current} 项 · {item}</Text>
    <View style={{height: 4, backgroundColor: colors.fillControl}}><View style={{height: 4, width: `${done * 100 / total}%`, backgroundColor: colors.brand}} /></View>
    <Text style={{color: colors.textSecondary}}>完成 {statuses.filter(s => s === 'completed').length} · 失败 {statuses.filter(s => s === 'failed').length} · 跳过 {statuses.filter(s => s === 'skipped').length}</Text>
    {running && done < total && <MotionPressable accessibilityRole="button" onPress={stop} style={{minHeight: 44, justifyContent: 'center'}}><Text style={{color: colors.brand}}>停止批量执行</Text></MotionPressable>}
  </View>;
}
