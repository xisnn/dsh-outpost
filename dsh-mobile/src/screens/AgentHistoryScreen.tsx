/**
 * Rurea C3 本机任务执行历史与核对页（独立外壳页面）：
 * - 展示持久化 FileRunStore 历史任务、阶段状态、步数与创建/更新时间；
 * - 突出展示未核对崩溃/未知副作用（requiresReconciliation）并提供「确认已核对」持久化动作；
 * - 可折叠查看持久化的中文工具执行时间线。
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { AgentDeliverableList } from '../components/AgentDeliverableCard';
import { Header } from '../components/Header';
import { MotionPressable as Pressable } from '../components/MotionPressable';
import { useDisplayName } from '../core/useBrand';
import { useTheme } from '../design/theme';
import { useNav } from '../nav/NavHost';
import {
  agentClient,
  type AgentHistoryItem,
  type AgentStorageStatus,
} from '../core/agent';
import { formatCheckpointSummary } from '../core/agentR5';
import {
  formatCrashRecoveryReason,
  formatTimelineEvent,
} from '../core/agentRecovery';
import { describeAgentTool } from '../core/agentUi';
import {
  filterHistoryItems,
  formatHistoryPhase,
  formatShortTime,
  formatStorageNotice,
  type HistoryFilter,
} from '../core/agentPersistence';

export function AgentHistoryScreen({ active = true }: { active?: boolean }) {
  const tv = useTheme();
  const nav = useNav();
  const displayName = useDisplayName();
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const [items, setItems] = useState<AgentHistoryItem[]>([]);
  const [storage, setStorage] = useState<AgentStorageStatus | null>(null);
  const [filter, setFilter] = useState<HistoryFilter>('all');
  const [expandedRunIds, setExpandedRunIds] = useState<Record<string, boolean>>({});
  const [busyRunId, setBusyRunId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [historyRows, nextStorage] = await Promise.all([
        agentClient.history(),
        agentClient.storageStatus().catch(() => null),
      ]);
      setItems(historyRows);
      if (nextStorage) setStorage(nextStorage);
      setError(null);
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    }
  }, []);

  useEffect(() => {
    if (active) void load();
  }, [active, load]);

  const acknowledge = useCallback(async (runId: string) => {
    if (busyRunId) return;
    setBusyRunId(runId);
    setError(null);
    try {
      await agentClient.acknowledgeRun(runId);
      await load();
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    } finally {
      setBusyRunId(null);
    }
  }, [busyRunId, load]);

  const resumeFromHistory = useCallback(async (runId: string) => {
    if (busyRunId) return;
    setBusyRunId(runId);
    setError(null);
    try {
      await agentClient.resumeRun(runId);
      nav.pop();
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    } finally {
      setBusyRunId(null);
    }
  }, [busyRunId, nav]);

  const toggleExpanded = useCallback((runId: string) => {
    setExpandedRunIds((prev) => ({ ...prev, [runId]: !prev[runId] }));
  }, []);

  const storageNotice = useMemo(() => formatStorageNotice(storage), [storage]);
  const downgradeBlocked = Boolean(storage?.downgradeBlocked);
  const visibleItems = useMemo(() => filterHistoryItems(items, filter), [items, filter]);

  return (
    <View style={styles.root}>
      <Header
        title="任务历史"
        subtitle={displayName}
        right={
          <Pressable
            onPress={() => void load()}
            accessibilityRole="button"
            accessibilityLabel="刷新任务历史"
            hitSlop={8}
            style={styles.refreshBtn}
          >
            <Text style={styles.headerAction}>刷新</Text>
          </Pressable>
        }
      />
      <ScrollView contentContainerStyle={styles.content}>
        {storageNotice ? (
          <View
            style={[
              styles.card,
              storageNotice.tone === 'danger' ? styles.dangerBorder : styles.warningBorder,
            ]}
          >
            <Text style={styles.cardTitle}>{storageNotice.title}</Text>
            <Text style={styles.hint}>{storageNotice.body}</Text>
          </View>
        ) : null}

        <View style={styles.filterRow}>
          {([
            ['all', '全部'],
            ['reconciliation', '待核对'],
            ['issues', '失败与中断'],
          ] as const).map(([key, label]) => {
            const selected = filter === key;
            return (
              <Pressable
                key={key}
                onPress={() => setFilter(key)}
                accessibilityRole="button"
                accessibilityLabel={`筛选 ${label}`}
                style={[styles.chip, selected ? styles.chipSelected : null]}
              >
                <Text style={[styles.chipText, selected ? styles.chipTextSelected : null]}>
                  {label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {error ? (
          <View style={[styles.card, styles.dangerBorder]}>
            <Text style={styles.errorText}>{error}</Text>
          </View>
        ) : null}

        {visibleItems.length === 0 ? (
          <View style={styles.card}>
            <Text style={styles.hint}>
              {items.length === 0 ? '还没有保存过的任务执行记录。' : '当前筛选条件下没有记录。'}
            </Text>
          </View>
        ) : visibleItems.map((item) => {
          const phaseInfo = formatHistoryPhase(item.phase);
          const events = item.events ?? [];
          const expanded = Boolean(expandedRunIds[item.runId]);
          const startedText = formatShortTime(item.createdAt ?? item.updatedAt);
          const updatedText = formatShortTime(item.updatedAt);
          const reconciledText = formatShortTime(item.reconciledAt);
          const lastToolMeta = item.lastToolName ? describeAgentTool(item.lastToolName) : null;
          const reasonCopy =
            item.phase === 'interrupted' || item.requiresReconciliation
              ? formatCrashRecoveryReason({
                  reason: item.reason,
                  requiresReconciliation: item.requiresReconciliation,
                })
              : item.reason;

          return (
            <View
              key={item.runId}
              style={[
                styles.card,
                item.requiresReconciliation ? styles.warningBorder : null,
              ]}
            >
              <View style={styles.topRow}>
                <Text style={styles.goalText} numberOfLines={3}>
                  {item.goal || '无任务目标'}
                </Text>
                <View
                  style={[
                    styles.phaseTag,
                    phaseInfo.tone === 'success'
                      ? styles.tagSuccess
                      : phaseInfo.tone === 'danger'
                        ? styles.tagDanger
                        : phaseInfo.tone === 'warning'
                          ? styles.tagWarning
                          : styles.tagNeutral,
                  ]}
                >
                  <Text
                    style={[
                      styles.phaseText,
                      phaseInfo.tone === 'success'
                        ? styles.textSuccess
                        : phaseInfo.tone === 'danger'
                          ? styles.textDanger
                          : phaseInfo.tone === 'warning'
                            ? styles.textWarning
                            : null,
                    ]}
                  >
                    {phaseInfo.label}
                  </Text>
                </View>
              </View>

              <Text style={styles.metaText}>
                {startedText ? `开始 ${startedText}` : `Run ${item.runId.slice(0, 8)}`}
                {updatedText && updatedText !== startedText ? ` · 更新 ${updatedText}` : ''}
                {typeof item.step === 'number' && item.step > 0 ? ` · ${item.step} 步` : ''}
                {lastToolMeta ? ` · ${lastToolMeta.title}` : ''}
              </Text>

              {reasonCopy ? <Text style={styles.reasonText}>{reasonCopy}</Text> : null}

              {item.resultText ? (
                <Text style={styles.resultText} numberOfLines={4}>
                  {item.resultText}
                </Text>
              ) : null}
              {item.deliverables?.length ? <AgentDeliverableList deliverables={item.deliverables} /> : null}

              {formatCheckpointSummary(item.checkpoint) ? (
                <View style={styles.checkpointBox}>
                  <Text style={styles.checkpointText} numberOfLines={2}>
                    {formatCheckpointSummary(item.checkpoint)}
                  </Text>
                  {item.resumable && !item.requiresReconciliation ? (
                    <Pressable
                      onPress={() => void resumeFromHistory(item.runId)}
                      disabled={busyRunId !== null || downgradeBlocked}
                      accessibilityRole="button"
                      accessibilityLabel={`从断点续跑 ${item.runId}`}
                      style={[
                        styles.resumeBtn,
                        busyRunId !== null || downgradeBlocked ? styles.muted : null,
                      ]}
                    >
                      <Text style={styles.resumeText}>
                        {busyRunId === item.runId ? '续跑中…' : '从断点续跑'}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              ) : item.resumable && !item.requiresReconciliation ? (
                <View style={styles.checkpointBox}>
                  <Text style={styles.checkpointText}>任务未完成，可基于已记录步骤续跑</Text>
                  <Pressable
                    onPress={() => void resumeFromHistory(item.runId)}
                    disabled={busyRunId !== null || downgradeBlocked}
                    accessibilityRole="button"
                    accessibilityLabel={`从断点续跑 ${item.runId}`}
                    style={[
                      styles.resumeBtn,
                      busyRunId !== null || downgradeBlocked ? styles.muted : null,
                    ]}
                  >
                    <Text style={styles.resumeText}>
                      {busyRunId === item.runId ? '续跑中…' : '从断点续跑'}
                    </Text>
                  </Pressable>
                </View>
              ) : null}

              {item.requiresReconciliation ? (
                <View style={styles.reconcileBox}>
                  <Text style={styles.reconcileTitle}>待核对未知副作用</Text>
                  <Text style={styles.hint}>
                    进程中断时工具结果未知；请核对实际状态后点击确认。
                  </Text>
                  <Pressable
                    onPress={() => void acknowledge(item.runId)}
                    disabled={busyRunId !== null || downgradeBlocked}
                    accessibilityRole="button"
                    accessibilityLabel={`确认已核对 ${item.runId}`}
                    style={[
                      styles.ackBtn,
                      busyRunId !== null || downgradeBlocked ? styles.muted : null,
                    ]}
                  >
                    <Text style={styles.ackText}>
                      {busyRunId === item.runId ? '核对中…' : '确认已核对'}
                    </Text>
                  </Pressable>
                </View>
              ) : reconciledText ? (
                <Text style={styles.reconciledBadge}>已核对 · {reconciledText}</Text>
              ) : null}

              {events.length > 0 ? (
                <View style={styles.eventsWrap}>
                  <Pressable
                    onPress={() => toggleExpanded(item.runId)}
                    accessibilityRole="button"
                    accessibilityLabel={
                      expanded
                        ? `收起执行记录 ${item.runId}`
                        : `查看执行记录 ${item.runId}`
                    }
                    style={styles.eventsToggle}
                  >
                    <Text style={styles.eventsToggleText}>
                      {expanded ? `收起执行记录（${events.length}） ⌃` : `查看执行记录（${events.length}） ⌄`}
                    </Text>
                  </Pressable>
                  {expanded ? (
                    <View style={styles.eventsList}>
                      {events.map((evt) => {
                        const formatted = formatTimelineEvent(evt);
                        const meta = describeAgentTool(evt.toolName);
                        return (
                          <Text
                            key={`${item.runId}-${evt.seq}-${evt.type}`}
                            style={styles.eventLine}
                          >
                            {meta.icon} {meta.title} · {formatted.label}
                          </Text>
                        );
                      })}
                    </View>
                  ) : null}
                </View>
              ) : null}
            </View>
          );
        })}
      </ScrollView>
    </View>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: C.bg },
    content: { paddingBottom: tv.space.xxxl },
    refreshBtn: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: tv.radius.pill,
      backgroundColor: C.fillControl,
    },
    headerAction: { color: C.text, fontSize: tv.type.xs, fontWeight: '600' },
    filterRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
      marginHorizontal: tv.layout.screenPadding,
      marginTop: tv.space.md,
    },
    chip: {
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: tv.radius.pill,
      backgroundColor: C.fillControl,
    },
    chipSelected: { backgroundColor: C.brandWash },
    chipText: { color: C.textSecondary, fontSize: tv.type.xs },
    chipTextSelected: { color: C.brand, fontWeight: '600' },
    card: {
      marginHorizontal: tv.layout.screenPadding,
      marginTop: tv.space.md,
      padding: tv.space.lg,
      borderRadius: tv.radius.lg,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    warningBorder: { borderColor: C.warning },
    dangerBorder: { borderColor: C.danger },
    cardTitle: { color: C.text, fontSize: tv.type.sm, fontWeight: '600', marginBottom: 4 },
    topRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      justifyContent: 'space-between',
      gap: 10,
    },
    goalText: { flex: 1, color: C.text, fontSize: tv.type.sm, fontWeight: '600', lineHeight: tv.type.sm * 1.45 },
    phaseTag: {
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: tv.radius.xs,
    },
    tagSuccess: { backgroundColor: C.successWash },
    tagDanger: { backgroundColor: C.dangerWash },
    tagWarning: { backgroundColor: C.warningWash },
    tagNeutral: { backgroundColor: C.fillControl },
    phaseText: { color: C.textSecondary, fontSize: tv.type.micro, fontWeight: '600' },
    textSuccess: { color: C.success },
    textDanger: { color: C.danger },
    textWarning: { color: C.warning },
    metaText: {
      color: C.textTertiary,
      fontSize: tv.type.micro,
      marginTop: 6,
      fontVariant: ['tabular-nums'],
    },
    reasonText: { color: C.textSecondary, fontSize: tv.type.xs, lineHeight: tv.type.xs * 1.5, marginTop: 6 },
    resultText: {
      color: C.textSecondary,
      fontSize: tv.type.xs,
      lineHeight: tv.type.xs * 1.5,
      marginTop: 8,
      padding: tv.space.sm + 2,
      borderRadius: tv.radius.sm,
      backgroundColor: C.bg,
    },
    hint: { color: C.textTertiary, fontSize: tv.type.xs, lineHeight: tv.type.xs * 1.5 },
    errorText: { color: C.danger, fontSize: tv.type.xs },
    reconcileBox: {
      marginTop: tv.space.sm,
      padding: tv.space.sm + 2,
      borderRadius: tv.radius.sm,
      backgroundColor: C.warningWash,
    },
    reconcileTitle: { color: C.warning, fontSize: tv.type.xs, fontWeight: '600', marginBottom: 4 },
    ackBtn: {
      alignSelf: 'flex-start',
      marginTop: tv.space.sm,
      paddingHorizontal: 14,
      paddingVertical: 8,
      borderRadius: tv.radius.sm,
      backgroundColor: C.brand,
    },
    ackText: { color: C.onBrand, fontSize: tv.type.xs, fontWeight: '600' },
    reconciledBadge: {
      color: C.success,
      fontSize: tv.type.micro,
      marginTop: 6,
      fontVariant: ['tabular-nums'],
    },
    eventsWrap: { marginTop: tv.space.sm, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: C.border, paddingTop: 6 },
    eventsToggle: { alignSelf: 'flex-start', paddingVertical: 4 },
    eventsToggleText: { color: C.accentBright, fontSize: tv.type.xs, fontWeight: '600' },
    eventsList: { marginTop: 4, gap: 4 },
    eventLine: { color: C.textSecondary, fontSize: tv.type.micro + 0.5, lineHeight: (tv.type.micro + 0.5) * 1.45 },
    checkpointBox: {
      marginTop: tv.space.sm,
      padding: tv.space.sm + 2,
      borderRadius: tv.radius.sm,
      backgroundColor: C.brandWash,
      gap: 4,
    },
    checkpointText: { color: C.textSecondary, fontSize: tv.type.xs, lineHeight: tv.type.xs * 1.45 },
    resumeBtn: {
      alignSelf: 'flex-start',
      marginTop: 4,
      paddingHorizontal: 14,
      paddingVertical: 7,
      borderRadius: tv.radius.sm,
      backgroundColor: C.brand,
    },
    resumeText: { color: C.onBrand, fontSize: tv.type.xs, fontWeight: '600' },
    muted: { opacity: 0.55 },
  });
}
