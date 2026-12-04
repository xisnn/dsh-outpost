import React, { useEffect, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { MotionPressable as Pressable } from '../components/MotionPressable';
import { Header } from '../components/Header';
import { agentClient, type McpCallLogEntry } from '../core/agent';
import { useTheme } from '../design/theme';

const statusLabel = { OK: '成功', DENIED: '已拒绝', ERROR: '失败' };

export function McpCallLogScreen({ active }: { active: boolean }) {
  const tv = useTheme();
  const { colors } = tv;
  const styles = useMemo(() => makeStyles(tv), [tv]);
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
  return (
    <View style={styles.root}>
      <Header title="MCP 调用日志" subtitle="最近 200 次调用记录" right={
        <Pressable accessibilityRole="button" accessibilityLabel="刷新调用日志" feedback="button"
          onPress={() => setRefreshCount(n => n + 1)} style={styles.refreshPill}>
          <Text style={styles.refreshText}>刷新</Text>
        </Pressable>
      } />
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.infoBanner}>
          <Text style={styles.infoText}>最近 200 次工具调用，仅记录服务、工具、耗时和结果，不保存敏感载荷。</Text>
        </View>
        {error ? (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>暂时无法读取调用日志</Text>
          </View>
        ) : null}
        {!error && !entries.length ? (
          <View style={styles.emptyCard}>
            <View style={styles.emptyBadge}><Text style={styles.emptyGlyph}>⌘</Text></View>
            <Text style={styles.emptyTitle}>暂无工具调用</Text>
            <Text style={styles.emptyHint}>在对话中使用远程 MCP 节点工具后，调用耗时与结果会显示在这里。</Text>
          </View>
        ) : null}
        {entries.map((entry, index) => {
          const badgeBg = entry.status === 'OK' ? colors.successWash : entry.status === 'DENIED' ? colors.warningWash : colors.dangerWash;
          const badgeInk = entry.status === 'OK' ? colors.success : entry.status === 'DENIED' ? colors.warning : colors.danger;
          return (
            <View key={entry.time + '-' + index} style={styles.card}>
              <View style={styles.cardTop}>
                <Text style={styles.service} numberOfLines={1}>{entry.service}</Text>
                <View style={[styles.statusPill, { backgroundColor: badgeBg }]}>
                  <Text style={[styles.statusText, { color: badgeInk }]}>{statusLabel[entry.status]}</Text>
                </View>
              </View>
              <Text selectable style={styles.tool}>{entry.tool}</Text>
              <View style={styles.metaRow}>
                <Text style={styles.metaText}>{new Date(entry.time).toLocaleString()}</Text>
                <View style={styles.latencyPill}>
                  <Text style={styles.latencyText}>{entry.durationMs ?? 0} ms</Text>
                </View>
              </View>
            </View>
          );
        })}
      </ScrollView>
    </View>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const { colors: C, space, radius, type, weight, layout } = tv;
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: C.bg },
    refreshPill: {
      minWidth: 44,
      minHeight: 44,
      paddingHorizontal: 14,
      borderRadius: radius.pill,
      backgroundColor: C.brandWash,
      alignItems: 'center',
      justifyContent: 'center',
    },
    refreshText: { color: C.brand, fontSize: type.sm, fontWeight: weight.semibold },
    content: { padding: layout.screenPadding, gap: space.md, paddingBottom: space.xxxl },
    infoBanner: {
      padding: space.md,
      borderRadius: radius.md,
      backgroundColor: C.fillControl,
    },
    infoText: { color: C.textSecondary, fontSize: type.xs + 0.5, lineHeight: 19 },
    errorBox: { padding: space.md, borderRadius: radius.md, backgroundColor: C.dangerWash },
    errorText: { color: C.danger, fontSize: type.sm, fontWeight: weight.medium },
    emptyCard: {
      alignItems: 'center',
      paddingHorizontal: 24,
      paddingVertical: 30,
      borderRadius: radius.xl,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      gap: 8,
    },
    emptyBadge: {
      width: 48,
      height: 48,
      borderRadius: radius.lg,
      backgroundColor: C.brandWash,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: 4,
    },
    emptyGlyph: { color: C.brand, fontSize: 22 },
    emptyTitle: { color: C.text, fontSize: type.base, fontWeight: weight.semibold },
    emptyHint: { color: C.textSecondary, fontSize: type.xs + 0.5, lineHeight: 20, textAlign: 'center' },
    card: {
      padding: space.md + 2,
      borderRadius: radius.lg,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      gap: 6,
    },
    cardTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
    service: { flex: 1, color: C.text, fontSize: type.sm + 0.5, fontWeight: weight.semibold },
    statusPill: { paddingHorizontal: 9, paddingVertical: 3, borderRadius: radius.pill },
    statusText: { fontSize: type.micro, fontWeight: weight.semibold },
    tool: { color: C.text, fontFamily: 'monospace', fontSize: type.xs + 0.5, lineHeight: 18 },
    metaRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 2 },
    metaText: { color: C.textSecondary, fontSize: type.xs },
    latencyPill: { paddingHorizontal: 8, paddingVertical: 2.5, borderRadius: radius.pill, backgroundColor: C.fillControl },
    latencyText: { color: C.textSecondary, fontSize: type.micro, fontWeight: weight.semibold, fontVariant: ['tabular-nums'] },
  });
}
