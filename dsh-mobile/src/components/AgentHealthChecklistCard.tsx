/**
 * Rurea × CDS 本机就绪度 5 项核查卡：
 * - 统一检视模型凭据、无障碍控制、悬浮窗、系统通知与电池优化豁免；
 * - 每一项均提供直达系统设置或配置页的动作按钮，脱离电脑也可自助排障。
 */
import React, { useMemo } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';

import { MotionPressable as Pressable } from './MotionPressable';
import { useTheme } from '../design/theme';
import { typography } from '../design/typography';
import type { BackgroundDisplayStatus, PhoneCapabilities } from '../core/agent';
import { buildHealthChecklist, type HealthItemAction } from '../core/agentR4';
import type { FocusKey } from '../core/settingsFocus';
import { useFocusHighlight } from './SettingsRows';

/** 一行自检项：页内定位的高亮挂在这一行上（卡片里面的行，不是卡片外层）。 */
function HealthRow({
  item,
  separated,
  styles,
  tv,
  onAction,
  focusKey,
}: {
  item: ReturnType<typeof buildHealthChecklist>[number];
  separated: boolean;
  styles: ReturnType<typeof makeStyles>;
  tv: ReturnType<typeof useTheme>;
  onAction: (action: HealthItemAction) => void;
  focusKey?: FocusKey;
}) {
  const focus = useFocusHighlight(focusKey);
  return (
    <View style={[styles.row, separated ? styles.rowSep : null]}>
      {focus.overlay}
      <View style={styles.rowMain}>
        <View style={styles.rowTitleWrap}>
          <View
            style={[
              styles.statusDot,
              { backgroundColor: item.ok ? tv.colors.success : tv.colors.warning },
            ]}
          />
          <Text style={styles.rowLabel}>{item.label}</Text>
        </View>
        <Text style={styles.rowDetail}>{item.detail}</Text>
      </View>
      <Pressable
        onPress={() => onAction(item.action)}
        accessibilityRole="button"
        accessibilityLabel={`${item.label} ${item.actionLabel}`}
        style={[styles.actionBtn, !item.ok ? styles.actionBtnAccent : null]}
      >
        <Text style={[styles.actionText, !item.ok ? styles.actionTextAccent : null]}>
          {item.actionLabel}
        </Text>
      </Pressable>
    </View>
  );
}

export function AgentHealthChecklistCard({
  modelConfigured,
  modelSummary,
  phone,
  background,
  onAction,
  onRefresh,
  compact = false,
  focusKeys,
}: {
  modelConfigured: boolean;
  modelSummary?: string | null;
  phone: PhoneCapabilities | null;
  background?: Pick<BackgroundDisplayStatus, 'installed' | 'connected'> | null;
  onAction: (action: HealthItemAction) => void;
  onRefresh?: () => void;
  compact?: boolean;
  /** 页内定位：自检项 key → 定位标识 */
  focusKeys?: Readonly<Record<string, FocusKey>>;
}) {
  const tv = useTheme();
  const styles = useMemo(() => makeStyles(tv, compact), [tv, compact]);
  const items = useMemo(
    () =>
      buildHealthChecklist({
        modelConfigured,
        modelSummary,
        phone,
        background,
      }),
    [modelConfigured, modelSummary, phone, background],
  );
  const readyCount = items.filter((item) => item.ok).length;

  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <View style={styles.headerMain}>
          <Text style={styles.title}>本机独立运行自检</Text>
          <Text style={styles.summary}>
            已就绪 {readyCount} / {items.length} 项
          </Text>
        </View>
        {onRefresh ? (
          <Pressable
            onPress={onRefresh}
            accessibilityRole="button"
            accessibilityLabel="刷新本机自检状态"
            style={styles.refreshBtn}
          >
            <Text style={styles.refreshBtnText}>刷新</Text>
          </Pressable>
        ) : null}
      </View>

      {items.map((item, idx) => (
        <HealthRow
          key={item.key}
          item={item}
          separated={idx > 0}
          styles={styles}
          tv={tv}
          onAction={onAction}
          focusKey={focusKeys?.[item.key]}
        />
      ))}
    </View>
  );
}

const makeStyles = (tv: ReturnType<typeof useTheme>, compact: boolean) => {
  const C = tv.colors;
  return StyleSheet.create({
    card: {
      overflow: 'hidden',
      borderRadius: tv.radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      backgroundColor: C.surfaceElevated,
      paddingHorizontal: tv.space.md,
      paddingVertical: compact ? tv.space.sm : tv.space.md,
      gap: tv.space.xs,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingBottom: 4,
    },
    headerMain: {
      flex: 1,
      gap: 2,
    },
    title: {
      color: C.text,
      fontFamily: typography.heading.fontFamily,
      fontSize: tv.type.sm,
      fontWeight: '700',
      letterSpacing: 0.2,
    },
    summary: {
      color: C.textTertiary,
      fontSize: tv.type.micro + 0.5,
      fontFamily: 'monospace',
    },
    refreshBtn: {
      minHeight: 40,
      paddingHorizontal: tv.space.md,
      paddingVertical: 6,
      borderRadius: tv.radius.pill,
      backgroundColor: C.fillControl,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      justifyContent: 'center',
      alignItems: 'center',
    },
    refreshBtnText: {
      color: C.textSecondary,
      fontSize: tv.type.xs,
      fontWeight: '600',
    },
    row: {
      marginHorizontal: -tv.space.md,
      paddingHorizontal: tv.space.md,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: tv.space.sm,
      paddingVertical: compact ? 7 : 9,
    },
    rowSep: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: C.border,
    },
    rowMain: {
      flex: 1,
      minWidth: 0,
      gap: 2,
    },
    rowTitleWrap: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    statusDot: {
      width: 7,
      height: 7,
      borderRadius: 3.5,
    },
    rowLabel: {
      color: C.text,
      fontSize: tv.type.xs + 1,
      fontWeight: '600',
    },
    rowDetail: {
      color: C.textSecondary,
      fontSize: tv.type.xs,
      lineHeight: 17,
    },
    actionBtn: {
      minHeight: 40,
      paddingHorizontal: tv.space.md,
      paddingVertical: 6,
      borderRadius: tv.radius.pill,
      backgroundColor: C.fillControl,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      justifyContent: 'center',
      alignItems: 'center',
    },
    actionBtnAccent: {
      borderColor: C.brand,
      backgroundColor: C.brandWash,
    },
    actionText: {
      color: C.textSecondary,
      fontSize: tv.type.xs,
      fontWeight: '600',
    },
    actionTextAccent: {
      color: C.brand,
    },
  });
};
