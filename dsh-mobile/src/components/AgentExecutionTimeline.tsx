/**
 * Rurea × CDS 可折叠执行过程时间线（升级为 CDS v5 TurnStatus + row 原语，B2）：
 * - 将同一工具调用的 started/finished 自动合并为单条 TurnStatus.Step；
 * - 每一步支持独立点击展开查看完整输入参数、结构化输出、执行耗时与一键复制；
 * - 运行中显示陶土色安静脉冲与实时工具动作，正常完成后默认收起（出错时自动展开）。
 */
import React, { useEffect, useMemo, useState } from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';

import { MotionPressable as Pressable } from './MotionPressable';
import { useDialog } from './RureaDialog';
import { Collapse } from './ui';
import { copyTextToClipboard } from './clipboard';
import { useTheme } from '../design/theme';
import { useMotionPreference } from '../design/motion';
import type { AgentRunEvent } from '../core/agent';
import { hasAccessibilityToolError } from '../core/agentRecovery';
import { formatStepDuration } from '../core/agentSkills';
import {
  describeAgentTool,
  pairTimelineSteps,
  summarizeTimelineSteps,
} from '../core/agentUi';

export function AgentExecutionTimeline({
  events,
  running,
  onOpenAccessibility,
}: {
  events: readonly AgentRunEvent[];
  running: boolean;
  onOpenAccessibility?: () => void;
}) {
  const tv = useTheme();
  const reduced = useMotionPreference();
  const dialog = useDialog();
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const summary = useMemo(() => summarizeTimelineSteps(events, running), [events, running]);
  const steps = useMemo(() => pairTimelineSteps(events), [events]);
  const [userExpanded, setUserExpanded] = useState<boolean | null>(null);
  const [openStepIds, setOpenStepIds] = useState<Record<string, boolean>>({});
  const [copiedStepId, setCopiedStepId] = useState<string | null>(null);
  const [activeDot, setActiveDot] = useState(0);

  useEffect(() => {
    if (!running || reduced) {
      setActiveDot(0);
      return;
    }
    const timer = setInterval(() => setActiveDot((prev) => (prev + 1) % 3), 400);
    return () => clearInterval(timer);
  }, [running, reduced]);

  if (events.length === 0) return null;

  const expanded = userExpanded ?? (running || summary.hasAlerts);
  const showA11yShortcut = !running && hasAccessibilityToolError(events) && Boolean(onOpenAccessibility);
  const permissionEvent = events.slice().reverse().find(event => event.type === 'tool_finished' && event.status === 'DENIED' && event.fullDetail?.includes('SYSTEM_PERMISSION_REQUIRED'));
  const permissionAction = permissionEvent?.toolName ? ({phone_usage_stats: 'android.settings.USAGE_ACCESS_SETTINGS',
    phone_brightness_set: 'android.settings.action.MANAGE_WRITE_SETTINGS', phone_dnd_set: 'android.settings.NOTIFICATION_POLICY_ACCESS_SETTINGS'} as Record<string, string>)[permissionEvent.toolName] : null;
  const visibleSteps = steps.slice(-10);

  const toneDotColor =
    summary.statusTone === 'success'
      ? tv.colors.success
      : summary.statusTone === 'warning'
        ? tv.colors.warning
        : summary.statusTone === 'danger'
          ? tv.colors.danger
          : tv.colors.brand;

  const toggleStep = (stepId: string) => {
    setOpenStepIds((prev) => ({ ...prev, [stepId]: !prev[stepId] }));
  };

  const handleCopyOutput = (stepId: string, text: string) => {
    copyTextToClipboard(text);
    setCopiedStepId(stepId);
    setTimeout(() => {
      setCopiedStepId((current) => (current === stepId ? null : current));
    }, 1500);
  };

  return (
    <View style={styles.wrap}>
      <View style={styles.card}>
        <Pressable
          onPress={() => setUserExpanded(!expanded)}
          accessibilityRole="button"
          accessibilityLabel={expanded ? '收起执行步骤' : '展开执行步骤'}
          accessibilityState={{ expanded }}
          style={({ pressed }: { pressed: boolean }) => [
            styles.head,
            pressed ? { backgroundColor: tv.colors.bgCard } : null,
          ]}
        >
          {running ? (
            <View style={styles.dotsRow}>
              {[0, 1, 2].map((idx) => (
                <View
                  key={idx}
                  style={[
                    styles.waveDot,
                    { backgroundColor: idx === 1 ? tv.colors.gold : tv.colors.brand },
                    idx === activeDot ? styles.waveDotActive : null,
                  ]}
                />
              ))}
            </View>
          ) : (
            <View style={[styles.statusDot, { backgroundColor: toneDotColor }]} />
          )}

          <Text style={styles.title} numberOfLines={1}>
            {summary.title}
          </Text>

          <View style={styles.countPill}>
            <Text style={styles.countText}>{summary.stepCount} 步</Text>
          </View>
          <Text style={styles.chevron}>{expanded ? '⌃' : '⌄'}</Text>
        </Pressable>

        <Collapse open={expanded}>
          <View style={styles.body}>
            {visibleSteps.map((step, idx) => {
              const meta = describeAgentTool(step.toolName);
              const rowColor =
                step.status === 'ok'
                  ? tv.colors.success
                  : step.status === 'warning'
                    ? tv.colors.warning
                    : step.status === 'error'
                      ? tv.colors.danger
                      : tv.colors.brand;
              const isLast = idx === visibleSteps.length - 1;
              const hasDetail = Boolean(step.argsPreview || step.fullOutput);
              const stepOpen = Boolean(openStepIds[step.id]);
              const durationText = formatStepDuration(step.durationMs);

              return (
                <View key={step.id} style={styles.stepRow}>
                  <View style={styles.railCol}>
                    <View style={[styles.stepDot, { backgroundColor: rowColor }]} />
                    {!isLast ? <View style={styles.railLine} /> : null}
                  </View>
                  <View style={styles.stepMain}>
                    <Pressable
                      disabled={!hasDetail}
                      onPress={() => toggleStep(step.id)}
                      accessibilityRole={hasDetail ? 'button' : undefined}
                      accessibilityLabel={
                        hasDetail
                          ? stepOpen
                            ? `收起步骤详情 ${meta.title}`
                            : `展开步骤详情 ${meta.title}`
                          : undefined
                      }
                      accessibilityState={hasDetail ? { expanded: stepOpen } : undefined}
                      style={styles.stepRowTrigger}
                    >
                      <View style={styles.stepTitleLine}>
                        <Text style={styles.stepIcon}>{meta.icon}</Text>
                        <Text style={styles.stepTool} numberOfLines={1}>
                          {meta.title}
                        </Text>
                        {durationText ? (
                          <Text style={styles.stepDuration}>{durationText}</Text>
                        ) : null}
                        {hasDetail ? (
                          <Text style={styles.stepChevron}>{stepOpen ? '⌃' : '⌄'}</Text>
                        ) : null}
                      </View>
                      <Text style={styles.stepDetail} numberOfLines={stepOpen ? undefined : 2}>
                        {step.label}
                      </Text>
                    </Pressable>

                    {hasDetail ? (
                      <Collapse open={stepOpen}>
                        <View style={styles.disclosureBox}>
                          {step.argsPreview ? (
                            <View style={styles.disclosureSection}>
                              <Text style={styles.disclosureLabel}>入参</Text>
                              <Text style={styles.disclosureCode} selectable>
                                {step.argsPreview}
                              </Text>
                            </View>
                          ) : null}
                          {step.fullOutput ? (
                            <View style={styles.disclosureSection}>
                              <View style={styles.disclosureHeader}>
                                <Text style={styles.disclosureLabel}>输出</Text>
                                <Pressable
                                  onPress={() => handleCopyOutput(step.id, step.fullOutput ?? '')}
                                  accessibilityRole="button"
                                  accessibilityLabel={`复制步骤输出 ${meta.title}`}
                                  hitSlop={8}
                                  feedback="button"
                                  style={styles.copyStepBtn}
                                >
                                  <Text style={styles.copyStepText}>
                                    {copiedStepId === step.id ? '✓ 已复制' : '复制输出'}
                                  </Text>
                                </Pressable>
                              </View>
                              <Text style={styles.disclosureCode} selectable>
                                {step.fullOutput}
                              </Text>
                            </View>
                          ) : null}
                        </View>
                      </Collapse>
                    ) : null}
                  </View>
                </View>
              );
            })}
          </View>
        </Collapse>

        {permissionAction ? (
          <View style={styles.footerBar}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="打开系统授权页"
              feedback="button"
              style={[styles.shortcutBtn, styles.shortcutBtnBrand]}
              onPress={() => void Linking.sendIntent(permissionAction).catch(error => dialog('系统权限设置', String(error)))}
            >
              <Text style={styles.shortcutBrandText}>打开系统授权页</Text>
            </Pressable>
          </View>
        ) : null}
        {showA11yShortcut ? (
          <View style={styles.footerBar}>
            <Pressable
              onPress={onOpenAccessibility}
              accessibilityRole="button"
              accessibilityLabel="打开无障碍设置"
              feedback="button"
              style={styles.shortcutBtn}
            >
              <Text style={styles.shortcutText}>打开无障碍设置</Text>
            </Pressable>
          </View>
        ) : null}
      </View>
    </View>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  return StyleSheet.create({
    wrap: { paddingHorizontal: tv.layout.screenPadding, marginTop: tv.space.md },
    card: {
      borderRadius: tv.radius.lg,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      overflow: 'hidden',
    },
    head: {
      minHeight: 44,
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: tv.space.md + 2,
      paddingVertical: 10,
      gap: 8,
    },
    dotsRow: { flexDirection: 'row', alignItems: 'center', gap: 3 },
    waveDot: { width: 4.5, height: 4.5, borderRadius: 2.25, opacity: 0.3 },
    waveDotActive: { opacity: 0.95 },
    statusDot: { width: 7, height: 7, borderRadius: 3.5 },
    title: { flex: 1, color: C.text, fontSize: tv.type.xs + 0.5, fontWeight: '600' },
    countPill: {
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: tv.radius.pill,
      backgroundColor: C.fillControl,
    },
    countText: {
      color: C.textSecondary,
      fontSize: tv.type.micro,
      fontWeight: '600',
      fontVariant: ['tabular-nums'],
    },
    chevron: { color: C.textTertiary, fontSize: 12 },
    body: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: C.border,
      paddingHorizontal: tv.space.md + 2,
      paddingTop: tv.space.sm + 2,
      paddingBottom: tv.space.xs,
    },
    stepRow: { flexDirection: 'row', alignItems: 'stretch', minHeight: 38 },
    railCol: { width: 14, alignItems: 'center', paddingTop: 6 },
    stepDot: { width: 6.5, height: 6.5, borderRadius: 3.25 },
    railLine: {
      flex: 1,
      width: StyleSheet.hairlineWidth,
      backgroundColor: C.borderStrong,
      marginTop: 3,
      marginBottom: 1,
    },
    stepMain: { flex: 1, paddingBottom: 10, paddingLeft: 6 },
    stepRowTrigger: { minHeight: 36, justifyContent: 'center' },
    stepTitleLine: { flexDirection: 'row', alignItems: 'center', gap: 5 },
    stepIcon: { color: C.textTertiary, fontSize: tv.type.xs },
    stepTool: { flex: 1, color: C.text, fontSize: tv.type.xs, fontWeight: '600' },
    stepDuration: {
      color: C.textTertiary,
      fontSize: tv.type.micro,
      fontVariant: ['tabular-nums'],
    },
    stepChevron: { color: C.textTertiary, fontSize: 11 },
    stepDetail: {
      color: C.textSecondary,
      fontSize: tv.type.micro + 0.5,
      lineHeight: (tv.type.micro + 0.5) * 1.48,
      marginTop: 2,
    },
    disclosureBox: {
      marginTop: 6,
      padding: 10,
      borderRadius: tv.radius.sm + 2,
      backgroundColor: C.bg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      gap: 8,
    },
    disclosureSection: { gap: 4 },
    disclosureHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    disclosureLabel: {
      color: C.textTertiary,
      fontSize: tv.type.micro,
      fontWeight: '600',
    },
    copyStepBtn: {
      minHeight: 28,
      paddingHorizontal: 9,
      paddingVertical: 4,
      borderRadius: tv.radius.pill,
      backgroundColor: C.brandWash,
      justifyContent: 'center',
    },
    copyStepText: {
      color: C.brand,
      fontSize: tv.type.micro,
      fontWeight: '600',
    },
    disclosureCode: {
      color: C.textSecondary,
      fontSize: tv.type.micro,
      lineHeight: tv.type.micro * 1.55,
      fontFamily: 'monospace',
    },
    footerBar: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: C.border,
      paddingHorizontal: tv.space.md + 2,
      paddingVertical: tv.space.sm,
      flexDirection: 'row',
    },
    shortcutBtn: {
      minHeight: 44,
      paddingHorizontal: 14,
      borderRadius: tv.radius.md,
      backgroundColor: C.fillControl,
      alignItems: 'center',
      justifyContent: 'center',
    },
    shortcutBtnBrand: { backgroundColor: C.brandWash },
    shortcutText: { color: C.brand, fontSize: tv.type.xs + 0.5, fontWeight: '600' },
    shortcutBrandText: { color: C.brand, fontSize: tv.type.xs + 0.5, fontWeight: '600' },
  });
}
