import React, { useEffect, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { MotionPressable as Pressable } from '../components/MotionPressable';
import { Header } from '../components/Header';
import { agentClient, type McpCallLogEntry } from '../core/agent';
import { useTheme } from '../design/theme';

const statusLabel = { OK: '成功', DENIED: '已拒绝', ERROR: '失败' };

export function McpCallLogScreen({ active }: { active: boolean }) {
  const { colors, space } = useTheme();
  const [entries, setEntries] = useState<McpCallLogEntry[]>([]);
  const [error, setError] = useState(false);
  const [refreshCount, setRefreshCount] = useState(0);
  useEffect(() => {
    if (!active) return;
    let mounted = true;
    const refresh = () => agentClient.listMcpCalls().then(rows => {
      if (mounted) { setEntries(rows); setError(false); }
    }).catch(() => { if (mounted) setError(true); });
    void refresh();
    return () => { mounted = false; };
  }, [active, refreshCount]);
  return <View style={{ flex: 1, backgroundColor: colors.bg }}>
    <Header title="MCP 调用日志" right={
      <Pressable accessibilityRole="button" accessibilityLabel="刷新调用日志" onPress={() => setRefreshCount(n => n + 1)}
        style={{ minWidth: 44, minHeight: 44, justifyContent: 'center' }}>
        <Text style={{ color: colors.brand }}>刷新</Text>
      </Pressable>
    } />
    <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.md }}>
      <Text style={{ color: colors.textSecondary }}>最近 200 次工具调用，仅记录服务、工具、耗时和结果。</Text>
      {error && <Text style={{ color: colors.danger }}>暂时无法读取调用日志</Text>}
      {!error && !entries.length && <Text style={{ color: colors.text }}>暂无工具调用</Text>}
      {entries.map((entry, index) => <View key={entry.time + '-' + index} style={{ borderBottomWidth: 1, borderColor: colors.border, paddingVertical: space.sm, gap: space.xs }}>
        <Text style={{ color: colors.text, fontWeight: '600' }}>{entry.service} · {statusLabel[entry.status]}</Text>
        <Text selectable style={{ color: colors.text }}>{entry.tool}</Text>
        <Text style={{ color: colors.textSecondary }}>{new Date(entry.time).toLocaleString()} · {entry.durationMs ?? 0} ms</Text>
      </View>)}
    </ScrollView>
  </View>;
}
