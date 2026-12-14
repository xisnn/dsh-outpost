/**
 * 顶栏：标题 + 可选返回 / 右侧操作。
 *
 * 视觉：背景与内容同色，靠底部细描边分隔；安全区自动适配。
 */
import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { MotionPressable as Pressable } from './MotionPressable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../design/theme';
import { typography } from '../design/typography';
import { useNav } from '../nav/NavHost';

export function Header({
  title,
  subtitle,
  metadata,
  right,
  showBack,
  onBack,
  compact,
}: {
  title: string;
  subtitle?: string;
  metadata?: React.ReactNode;
  right?: React.ReactNode;
  showBack?: boolean;
  /** 自己接管返回（例如设置内部多层页面）；不给就走导航栈 */
  onBack?: () => void;
  compact?: boolean;
}) {
  const tv = useTheme();
  const insets = useSafeAreaInsets();
  const nav = useNav();
  const back = showBack ?? (onBack ? true : nav.canGoBack);
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const goBack = onBack ?? nav.pop;

  return (
    <View style={[styles.wrap, { paddingTop: insets.top + (compact ? 4 : 8) }]}>
      <View style={styles.row}>
        {back ? (
          <Pressable
            onPress={goBack}
            accessibilityRole="button"
            accessibilityLabel="返回上一页"
            feedback="icon"
            style={styles.backBtn}
            hitSlop={12}
          >
            <Text style={styles.backIcon}>‹</Text>
          </Pressable>
        ) : null}

        <View style={styles.titleGroup}>
          <Text accessibilityRole="header" style={[styles.title, compact && styles.titleCompact]} numberOfLines={1}>
            {title}
          </Text>
          {subtitle ? (
            <Text style={styles.subtitle} numberOfLines={1}>
              {subtitle}
            </Text>
          ) : null}
          {metadata}
        </View>

        {right ? <View style={styles.right}>{right}</View> : null}
      </View>
    </View>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const { colors, layout, radius, space, type } = tv;
  return StyleSheet.create({
    wrap: {
      backgroundColor: colors.bg,
      paddingBottom: space.sm,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
    },
    row: {
      minHeight: layout.controlHeight,
      flexDirection: 'row',
      alignItems: 'center',
      gap: space.xs,
      paddingHorizontal: layout.screenPadding,
    },
    backBtn: {
      width: layout.controlHeight,
      height: layout.controlHeight,
      marginLeft: -space.md,
      borderRadius: radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
    },
    backIcon: { color: colors.brand, fontSize: 30, marginTop: -4 },
    titleGroup: { flex: 1, minWidth: 0 },
    title: { ...typography.heading, color: colors.text },
    titleCompact: { ...typography.reading },
    subtitle: { color: colors.textSecondary, fontSize: type.xs, marginTop: 1 },
    right: { maxWidth: '48%', flexShrink: 0, alignItems: 'flex-end', justifyContent: 'center' },
  });
}
