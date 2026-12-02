/**
 * Rurea × CDS 安全审批卡片（借鉴 McpToolDecisionCard）：
 * - 人类可读的一行操作摘要 + 风险级别徽标 + 等宽数字 TTL 倒计时胶囊；
 * - 遵循 CDS 单闭合边框原则：卡片内部「拒绝」等次要动作无冗余描边，采用柔和底填充；
 * - 原始 JSON 参数与校验摘要默认收起在 Collapse 详情区，支持按需展开审阅。
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';

import { MotionPressable as Pressable } from './MotionPressable';
import { DiffPreviewRow } from './ToolCard';
import { continuity, MOTION, useMotionPreference } from '../design/motion';
import { Collapse } from './ui';
import { useTheme } from '../design/theme';
import { APPROVAL_BACKGROUND_LOST_TEXT, type AgentApproval } from '../core/agent';
import { summarizeApprovalAction } from '../core/agentUi';

export function AgentApprovalCard({
  approval,
  busy,
  backgroundBusy = false,
  allowDisabled,
  approvalExpired,
  allowBlocked,
  countdownText,
  expiredWarningText = '审批已超时失效，本次操作不会执行。',
  backgroundBlockedText = `${APPROVAL_BACKGROUND_LOST_TEXT}先重试后台屏，或拒绝这次操作。`,
  onAllow,
  onReject,
  onRetryBackground,
}: {
  approval: AgentApproval;
  busy: boolean;
  backgroundBusy?: boolean;
  allowDisabled: boolean;
  approvalExpired: boolean;
  allowBlocked: boolean;
  countdownText: string | null;
  expiredWarningText?: string;
  backgroundBlockedText?: string;
  onAllow: () => void;
  onReject: () => void;
  onRetryBackground?: () => void;
}) {
  const tv = useTheme();
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const [detailsOpen, setDetailsOpen] = useState(false);

  const reduced = useMotionPreference();
  const entrance = useRef(new Animated.Value(reduced ? 1 : 0)).current;
  useEffect(() => {
    if (reduced) { entrance.setValue(1); return; }
    const animation = Animated.timing(entrance, { toValue: 1, duration: MOTION.approval, easing: continuity, useNativeDriver: true });
    animation.start();
    return () => animation.stop();
  }, [entrance, reduced]);

  const summary = useMemo(() => summarizeApprovalAction(approval), [approval]);
  const argEntries = useMemo(() => Object.entries(approval.arguments ?? {}), [approval.arguments]);
  const isDangerTone = approvalExpired || summary.riskTone === 'danger';

  const riskBadgeColors =
    summary.riskTone === 'danger'
      ? { bg: tv.colors.dangerWash, text: tv.colors.danger }
      : summary.riskTone === 'accent'
        ? { bg: tv.colors.accentWash, text: tv.colors.accentBright }
        : { bg: tv.colors.warningWash, text: tv.colors.warning };

  return (
    <Animated.View style={[styles.wrap, { opacity: entrance, transform: reduced ? [] : [{ translateY: entrance.interpolate({ inputRange: [0, 1], outputRange: [10, 0] }) }] }]}>
      <View style={[styles.card, isDangerTone ? styles.cardDanger : styles.cardWarning]}>
        <View style={styles.headerRow}>
          <View style={[styles.iconBox, { backgroundColor: riskBadgeColors.bg }]}>
            <Text style={[styles.iconChar, { color: riskBadgeColors.text }]}>{summary.toolIcon}</Text>
          </View>

          <View style={styles.titleCol}>
            <Text style={styles.title} numberOfLines={1}>
              需要你确认 · {summary.toolTitle}
            </Text>
            <View style={styles.metaRow}>
              <View style={[styles.badge, { backgroundColor: riskBadgeColors.bg }]}>
                <Text style={[styles.badgeText, { color: riskBadgeColors.text }]}>
                  {summary.riskLabel}
                </Text>
              </View>
              {countdownText ? (
                <View style={styles.countdownBadge}>
                  <Text
                    style={[
                      styles.countdownText,
                      approvalExpired ? { color: tv.colors.danger } : null,
                    ]}
                  >
                    {countdownText}
                  </Text>
                </View>
              ) : null}
            </View>
          </View>
        </View>

        <Text style={styles.headline}>{summary.headline}</Text>
        {approval.reason ? <Text style={styles.reason}>{approval.reason}</Text> : null}

        {approval.fileDiff ? <View style={styles.previewBox}>
          <Text style={styles.previewValue}>{approval.fileDiff.path}  {approval.fileDiff.added != null ? '+' + approval.fileDiff.added + ' / −' + approval.fileDiff.removed : ''}</Text>
          {approval.fileDiff.lines.map((line, i) => <DiffPreviewRow key={i} line={line} styles={styles} />)}
          {!!approval.fileDiff.note && <Text style={styles.reason}>{approval.fileDiff.note}</Text>}
        </View> : summary.previewArgs.length > 0 ? (
          <View style={styles.previewBox}>
            {summary.previewArgs.map((item, idx) => (
              <View key={`${item.label}-${idx}`} style={[styles.previewRow, idx > 0 ? styles.previewRowSep : null]}>
                <Text style={styles.previewLabel}>{item.label}</Text>
                <Text style={styles.previewValue} numberOfLines={2} selectable>
                  {item.value}
                </Text>
              </View>
            ))}
          </View>
        ) : null}

        {approvalExpired ? (
          <View style={styles.alertBox}>
            <Text style={styles.alertText} accessibilityRole="alert" accessibilityLiveRegion="polite">
              {expiredWarningText}
            </Text>
          </View>
        ) : null}

        {allowBlocked ? (
          <View style={styles.alertBox}>
            <Text style={styles.alertText} accessibilityRole="alert" accessibilityLiveRegion="polite">
              {backgroundBlockedText}
            </Text>
          </View>
        ) : null}

        <Pressable
          onPress={() => setDetailsOpen((prev) => !prev)}
          accessibilityRole="button"
          accessibilityLabel={detailsOpen ? '收起参数与校验摘要' : '查看完整参数与校验摘要'}
          accessibilityState={{ expanded: detailsOpen }}
          style={styles.detailToggle}
        >
          <Text style={styles.detailToggleText}>
            {detailsOpen ? '收起参数与校验摘要 ⌃' : '查看完整参数与校验摘要 ⌄'}
          </Text>
        </Pressable>

        <Collapse open={detailsOpen}>
          <View style={styles.detailBox}>
            <Text style={styles.digestLine}>
              校验摘要 {approval.digest.slice(0, 12)}… · 工具名 {approval.toolName}
            </Text>
            {argEntries.length === 0 ? (
              <Text style={styles.emptyArgs}>（无附加参数）</Text>
            ) : (
              argEntries.map(([key, value]) => (
                <View key={key} style={styles.argRow}>
                  <Text style={styles.argKey}>{key}</Text>
                  <Text style={styles.argValue} selectable>
                    {typeof value === 'string' ? value : JSON.stringify(value)}
                  </Text>
                </View>
              ))
            )}
          </View>
        </Collapse>

        <View style={styles.actions}>
          <Pressable
            onPress={onAllow}
            disabled={busy || allowDisabled}
            accessibilityRole="button"
            accessibilityLabel={
              approvalExpired
                ? '允许一次（已超时失效）'
                : allowBlocked
                  ? '允许一次（后台屏已断开）'
                  : '允许一次'
            }
            accessibilityState={{ disabled: busy || allowDisabled }}
            style={[styles.primaryBtn, busy || allowDisabled ? styles.muted : null]}
          >
            <Text style={styles.primaryText}>允许一次</Text>
          </Pressable>

          {allowBlocked && onRetryBackground ? (
            <Pressable
              onPress={onRetryBackground}
              disabled={backgroundBusy}
              accessibilityRole="button"
              accessibilityLabel="重试后台屏"
              style={[styles.secondaryBtn, backgroundBusy ? styles.muted : null]}
            >
              <Text style={styles.secondaryAccentText}>
                {backgroundBusy ? '处理中…' : '重试后台屏'}
              </Text>
            </Pressable>
          ) : null}

          <Pressable
            onPress={onReject}
            disabled={busy}
            accessibilityRole="button"
            accessibilityLabel="拒绝"
            accessibilityState={{ disabled: busy }}
            style={[styles.secondaryBtn, busy ? styles.muted : null]}
          >
            <Text style={styles.secondaryText}>拒绝</Text>
          </Pressable>
        </View>
      </View>
    </Animated.View>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  return StyleSheet.create({
    wrap: { paddingHorizontal: tv.layout.screenPadding, marginTop: tv.space.md },
    card: {
      padding: tv.space.lg,
      borderRadius: tv.radius.lg,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.warning,
    },
    cardWarning: { borderColor: C.warning },
    cardDanger: { borderColor: C.danger },
    headerRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    iconBox: {
      width: 34,
      height: 34,
      borderRadius: tv.radius.sm + 2,
      alignItems: 'center',
      justifyContent: 'center',
    },
    iconChar: { fontSize: 15, fontWeight: '700' },
    titleCol: { flex: 1, minWidth: 0 },
    title: { color: C.text, fontSize: tv.type.sm, fontWeight: '600' },
    metaRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginTop: 4 },
    badge: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: tv.radius.xs },
    badgeText: { fontSize: tv.type.micro, fontWeight: '600' },
    countdownBadge: {
      paddingHorizontal: 7,
      paddingVertical: 2,
      borderRadius: tv.radius.xs,
      backgroundColor: C.fillControl,
    },
    countdownText: {
      color: C.textSecondary,
      fontSize: tv.type.micro,
      fontVariant: ['tabular-nums'],
      fontWeight: '500',
    },
    headline: {
      color: C.text,
      fontSize: tv.type.base - 0.5,
      fontWeight: '600',
      lineHeight: (tv.type.base - 0.5) * 1.45,
      marginTop: tv.space.md,
    },
    reason: {
      color: C.textSecondary,
      fontSize: tv.type.xs,
      lineHeight: tv.type.xs * 1.5,
      marginTop: 4,
    },
    diffRow: { flexDirection: 'row', paddingHorizontal: 6, paddingVertical: 1 },
    diffRowAdd: { backgroundColor: C.successWash },
    diffRowDel: { backgroundColor: C.dangerWash },
    diffPrefix: { width: 14, color: C.textSecondary, fontSize: tv.type.xs, lineHeight: 17 },
    diffText: { flex: 1, color: C.text, fontFamily: 'monospace', fontSize: tv.type.xs, lineHeight: 17 },
    previewBox: {
      marginTop: tv.space.sm + 2,
      paddingHorizontal: tv.space.md,
      paddingVertical: tv.space.xs + 2,
      borderRadius: tv.radius.md,
      backgroundColor: C.bg,
    },
    previewRow: { paddingVertical: 5 },
    previewRowSep: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: C.border },
    previewLabel: { color: C.textTertiary, fontSize: tv.type.micro, fontWeight: '600' },
    previewValue: { color: C.text, fontSize: tv.type.xs, lineHeight: tv.type.xs * 1.45, marginTop: 2 },
    alertBox: {
      marginTop: tv.space.sm + 2,
      paddingHorizontal: tv.space.md,
      paddingVertical: tv.space.sm,
      borderRadius: tv.radius.sm,
      backgroundColor: C.dangerWash,
    },
    alertText: { color: C.danger, fontSize: tv.type.xs, lineHeight: tv.type.xs * 1.45, fontWeight: '500' },
    detailToggle: { alignSelf: 'flex-start', paddingVertical: 8, marginTop: 4 },
    detailToggleText: { color: C.textTertiary, fontSize: tv.type.xs, fontWeight: '500' },
    detailBox: {
      padding: tv.space.sm + 2,
      borderRadius: tv.radius.sm,
      backgroundColor: C.bg,
      marginBottom: tv.space.xs,
    },
    digestLine: {
      color: C.textTertiary,
      fontSize: tv.type.micro,
      fontFamily: 'monospace',
    },
    emptyArgs: { color: C.textFaint, fontSize: tv.type.xs, marginTop: 6 },
    argRow: {
      paddingTop: 6,
      marginTop: 6,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: C.border,
    },
    argKey: { color: C.textTertiary, fontSize: tv.type.micro, fontFamily: 'monospace' },
    argValue: {
      color: C.textSecondary,
      fontSize: tv.type.xs,
      lineHeight: tv.type.xs * 1.45,
      marginTop: 2,
      fontFamily: 'monospace',
    },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: tv.space.sm + 2 },
    primaryBtn: {
      minHeight: 42,
      paddingHorizontal: 16,
      borderRadius: tv.radius.md,
      backgroundColor: C.brand,
      alignItems: 'center',
      justifyContent: 'center',
    },
    primaryText: { color: C.onBrand, fontSize: tv.type.sm, fontWeight: '600' },
    secondaryBtn: {
      minHeight: 42,
      paddingHorizontal: 14,
      borderRadius: tv.radius.md,
      backgroundColor: C.fillControl,
      alignItems: 'center',
      justifyContent: 'center',
    },
    secondaryText: { color: C.text, fontSize: tv.type.sm, fontWeight: '500' },
    secondaryAccentText: { color: C.accentBright, fontSize: tv.type.sm, fontWeight: '600' },
    muted: { opacity: 0.45 },
  });
}
