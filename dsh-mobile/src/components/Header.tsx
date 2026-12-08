/**
 * 顶栏：标题 + 可选返回 / 右侧操作。
 *
 * 视觉：背景与内容同色，靠底部细描边分隔；安全区自动适配。
 */
import React, { useMemo, useState } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { MotionPressable as Pressable } from './MotionPressable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../design/theme';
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
  const inColumn = nav.column !== undefined;
  const [sideWidth, setSideWidth] = useState(44);
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const goBack = onBack ?? nav.pop;

  return (
    <View style={[styles.wrap, { paddingTop: insets.top + (compact ? 4 : 8) }]}>
      <View style={styles.row}>
        <View style={[styles.left, { width: inColumn ? (back ? 44 : 8) : sideWidth }]}>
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
        </View>

        <View style={[styles.center, inColumn && styles.columnCenter]}>
          <Text style={[styles.title, compact && styles.titleCompact, inColumn && styles.columnTitle]} numberOfLines={1}>
            {title}
          </Text>
          {subtitle ? (
            <Text style={styles.subtitle} numberOfLines={1}>
              {subtitle}
            </Text>
          ) : null}
          {metadata}
        </View>

        <View
          style={styles.right}
          onLayout={event => {
            const next = Math.max(44, Math.round(event.nativeEvent.layout.width));
            setSideWidth(prev => (prev === next ? prev : next));
          }}
        >
          {right}
        </View>
      </View>
    </View>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const { colors, layout, radius, space, type, weight } = tv;
  return StyleSheet.create({
    wrap: {
      backgroundColor: colors.bg,
      paddingBottom: space.sm,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
    },
    row: {
      minHeight: layout.headerHeight - 16,
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: space.sm,
    },
    backBtn: {
      width: 44,
      height: 44,
      borderRadius: radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
    },
    backIcon: { color: colors.brand, fontSize: 30, marginTop: -4 },
    left: { alignItems: 'flex-start', justifyContent: 'center' },
    center: { flex: 1, minWidth: 0, alignItems: 'center', paddingHorizontal: space.xs },
    title: {
      color: colors.text,
      fontFamily: Platform.OS === 'ios' ? 'Georgia' : 'serif',
      fontSize: type.lg,
      fontWeight: weight.semibold,
      letterSpacing: 0.2,
      textAlign: 'center',
      maxWidth: '100%',
    },
    titleCompact: { fontSize: type.base },
    columnCenter: { alignItems: 'flex-start', paddingHorizontal: space.sm },
    columnTitle: { textAlign: 'left', fontSize: type.lg },
    subtitle: { color: colors.textSecondary, fontSize: type.xs, marginTop: 1 },
    // Mirror the measured action width on the left to center against the whole screen.
    right: { minWidth: 44, maxWidth: '40%', alignItems: 'flex-end', justifyContent: 'center' },
  });
}
