import React from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { MotionPressable as Pressable } from '../components/MotionPressable';
import { useFocusHighlight } from '../components/SettingsRows';
import type { FocusKey } from '../core/settingsFocus';
import {
  HIG_ACTION_ROW,
  HIG_DOT_GAP,
  HIG_DOT_ROW_DIVIDER_INSET,
  HIG_DOT_SIZE,
  HIG_GROUP_RADIUS,
  HIG_ICON_GAP,
  HIG_ICON_ROW_DIVIDER_INSET,
  HIG_ICON_TILE_RADIUS,
  HIG_ICON_TILE_SIZE,
  HIG_INSET_MARGIN,
  HIG_ROW_MIN_HEIGHT,
  HIG_ROW_PADDING_H,
  HIG_ROW_TITLE_SIZE,
  HIG_ROW_VALUE_SIZE,
  higConcentricRadius,
} from '../design/higLayout';
import { useTheme } from '../design/theme';
import { capsuleContainerStyle, capsuleTextStyle } from '../rurea/capsuleOptics';

export function SettingsRowHighlight({ focusKey }: { focusKey: FocusKey }) {
  return useFocusHighlight(focusKey).overlay;
}

export function SettingsInsetRow({
  icon,
  title,
  value,
  accessibilityLabel,
  onPress,
  divider,
  styles,
}: {
  icon: string;
  title: string;
  value?: string;
  accessibilityLabel?: string;
  onPress: () => void;
  divider: boolean;
  styles: SettingsStyles;
}) {
  return (
    <>
      {divider ? <View style={styles.insetIconDivider} /> : null}
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        feedback="row"
        accessibilityLabel={accessibilityLabel ?? title}
        style={styles.groupRow}
      >
        <View style={styles.groupIconTile}>
          <Text style={styles.groupIcon}>{icon}</Text>
        </View>
        <Text style={styles.groupTitle} numberOfLines={1}>{title}</Text>
        {value ? (
          <Text style={styles.groupValue} numberOfLines={1}>{value}</Text>
        ) : null}
        <Text style={styles.groupChevron} accessible={false}>›</Text>
      </Pressable>
    </>
  );
}

export function makeSettingsStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  return StyleSheet.create({
    groupedCard: {
      marginHorizontal: HIG_INSET_MARGIN,
      borderRadius: HIG_GROUP_RADIUS,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      overflow: 'hidden',
    },
    groupRow: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: HIG_ROW_MIN_HEIGHT,
      paddingHorizontal: HIG_ROW_PADDING_H,
      paddingVertical: 10,
      gap: HIG_ICON_GAP,
    },
    groupIconTile: {
      width: HIG_ICON_TILE_SIZE,
      height: HIG_ICON_TILE_SIZE,
      borderRadius: HIG_ICON_TILE_RADIUS,
      backgroundColor: C.brandWash,
      alignItems: 'center',
      justifyContent: 'center',
    },
    groupIcon: {
      color: C.brand,
      fontSize: 15,
      includeFontPadding: false,
      textAlignVertical: 'center',
    },
    groupTitle: {
      flex: 1,
      minWidth: 0,
      color: C.text,
      fontSize: HIG_ROW_TITLE_SIZE,
      fontWeight: '500',
    },
    groupValue: {
      color: C.textTertiary,
      fontSize: HIG_ROW_VALUE_SIZE,
      maxWidth: '38%',
      textAlign: 'right',
    },
    groupChevron: {
      color: C.textFaint,
      fontSize: 18,
      fontWeight: '400',
      includeFontPadding: false,
      textAlignVertical: 'center',
    },
    insetIconDivider: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: C.border,
      marginLeft: HIG_ICON_ROW_DIVIDER_INSET,
    },
    insetDotDivider: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: C.border,
      marginLeft: HIG_DOT_ROW_DIVIDER_INSET,
    },
    healthRow: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: HIG_ROW_MIN_HEIGHT,
      paddingHorizontal: HIG_ROW_PADDING_H,
      paddingVertical: 10,
      gap: HIG_DOT_GAP,
    },
    healthDot: {
      width: HIG_DOT_SIZE,
      height: HIG_DOT_SIZE,
      borderRadius: HIG_DOT_SIZE / 2,
    },
    healthStatusText: {
      color: C.textTertiary,
      fontSize: HIG_ROW_VALUE_SIZE,
      fontWeight: '500',
    },
    healthStatusReady: {
      color: C.success,
    },
    healthStatusAction: {
      color: C.brand,
    },
    root: { flex: 1, backgroundColor: C.bg },
    content: { paddingBottom: tv.space.xxxl },
    noticeBox: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 10,
      marginHorizontal: HIG_INSET_MARGIN,
      marginTop: tv.space.md,
      padding: tv.space.md,
      borderRadius: higConcentricRadius(HIG_GROUP_RADIUS, 4),
      backgroundColor: C.brandWash,
    },
    noticeDot: {
      width: 6,
      height: 6,
      borderRadius: 3,
      backgroundColor: C.brand,
      marginTop: 6,
    },
    notice: {
      flex: 1,
      color: C.textSecondary,
      fontSize: tv.type.xs,
      lineHeight: tv.type.xs * 1.55,
    },
    card: {
      marginHorizontal: HIG_INSET_MARGIN,
      padding: HIG_ROW_PADDING_H,
      borderRadius: HIG_GROUP_RADIUS,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    presetGrid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
    },
    presetChip: {
      paddingHorizontal: 11,
      paddingVertical: 8,
      borderRadius: tv.radius.md,
      backgroundColor: C.fillControl,
      minWidth: '30%',
    },
    presetChipActive: {
      backgroundColor: C.brandWash,
    },
    presetName: {
      color: C.text,
      fontSize: tv.type.xs + 0.5,
      fontWeight: '600',
    },
    presetNameActive: {
      color: C.brand,
    },
    presetBadge: {
      color: C.textTertiary,
      fontSize: tv.type.micro,
      marginTop: 2,
    },
    presetBadgeActive: {
      color: C.brandHover,
    },
    label: {
      color: C.textTertiary,
      fontSize: tv.type.micro,
      fontWeight: '600',
      letterSpacing: 0.5,
      marginTop: tv.space.md,
      marginBottom: 6,
    },
    input: {
      backgroundColor: C.bg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      borderRadius: tv.radius.sm,
      color: C.text,
      fontSize: tv.type.sm,
      paddingHorizontal: tv.space.md,
      paddingVertical: Platform.OS === 'ios' ? 11 : 9,
    },
    modelSuggestions: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 6,
      marginTop: tv.space.sm + 2,
    },
    modelChip: {
      ...capsuleContainerStyle({ height: 28, kind: 'text-only', fontSize: tv.type.micro + 0.5 }),
      backgroundColor: C.fillControl,
    },
    modelChipActive: {
      backgroundColor: C.accentWash,
    },
    modelChipText: {
      ...capsuleTextStyle(tv.type.micro + 0.5),
      color: C.textSecondary,
      fontFamily: 'monospace',
    },
    modelChipTextActive: {
      color: C.accentBright,
      fontWeight: '600',
    },
    keyRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    keyStatusWrap: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    statusDot: { width: 6, height: 6, borderRadius: 3 },
    keyState: { color: C.textTertiary, fontSize: tv.type.micro },
    keySaved: { color: C.success, fontWeight: '600' },
    keyInputWrap: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: C.bg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      borderRadius: tv.radius.sm,
    },
    keyInput: {
      flex: 1,
      color: C.text,
      fontSize: tv.type.sm,
      paddingHorizontal: tv.space.md,
      paddingVertical: Platform.OS === 'ios' ? 11 : 9,
    },
    eyeBtn: {
      paddingHorizontal: 12,
      minHeight: 40,
      justifyContent: 'center',
    },
    eyeText: { color: C.accentBright, fontSize: tv.type.xs, fontWeight: '600' },
    hint: {
      color: C.textTertiary,
      fontSize: tv.type.xs,
      lineHeight: tv.type.xs * 1.5,
      marginTop: tv.space.sm,
    },
    error: {
      color: C.danger,
      fontSize: tv.type.xs,
      lineHeight: tv.type.xs * 1.5,
      marginHorizontal: tv.layout.screenPadding,
      marginTop: tv.space.md,
    },
    inlineError: {
      color: C.danger,
      fontSize: tv.type.xs,
      lineHeight: tv.type.xs * 1.5,
      marginTop: tv.space.sm,
    },
    saved: {
      color: C.success,
      fontSize: tv.type.xs,
      fontWeight: '600',
      marginHorizontal: tv.layout.screenPadding,
      marginTop: tv.space.md,
    },
    probeOkCard: {
      marginHorizontal: tv.layout.screenPadding,
      marginTop: tv.space.md,
      padding: tv.space.md,
      borderRadius: tv.radius.lg,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.success,
      gap: 8,
    },
    probeErrCard: {
      borderColor: C.danger,
    },
    probeHeaderRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
    },
    probeBadgeRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
    },
    probeCapBadge: {
      ...capsuleContainerStyle({ height: 28, kind: 'text-only', fontSize: tv.type.xs }),
    },
    probeCapText: {
      ...capsuleTextStyle(tv.type.xs),
      fontWeight: '600',
    },
    probeOkTitle: {
      color: C.success,
      fontSize: tv.type.sm,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    probeOkPreview: {
      color: C.textSecondary,
      fontSize: tv.type.xs,
      lineHeight: 18,
    },
    connectActionRow: {
      marginTop: tv.space.md,
    },
    primaryFullBtn: {
      width: '100%',
      minHeight: 46,
    },
    advancedToggle: {
      marginTop: tv.space.md,
      minHeight: 44,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingTop: tv.space.sm,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: C.border,
      gap: 8,
    },
    advancedToggleText: {
      color: C.brand,
      fontSize: tv.type.xs + 0.5,
      fontWeight: '600',
    },
    advancedSummary: {
      color: C.textTertiary,
      fontSize: tv.type.xs,
      flexShrink: 1,
    },
    advancedBox: {
      marginTop: tv.space.sm,
      padding: tv.space.md,
      borderRadius: tv.radius.md,
      backgroundColor: C.bgRaised,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    catalogToolbar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    catalogSearchInput: {
      flex: 1,
      minHeight: 42,
    },
    catalogList: {
      marginTop: tv.space.sm,
      gap: 6,
    },
    catalogRow: {
      minHeight: 46,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingHorizontal: 10,
      paddingVertical: 8,
      borderRadius: tv.radius.md,
      backgroundColor: C.bgRaised,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    catalogRowChecked: {
      backgroundColor: C.brandWash,
      borderColor: C.accentDim,
    },
    checkboxBox: {
      width: 22,
      height: 22,
      borderRadius: 6,
      borderWidth: 1.5,
      borderColor: C.borderStrong,
      backgroundColor: C.surfaceElevated,
      alignItems: 'center',
      justifyContent: 'center',
    },
    checkboxBoxChecked: {
      borderColor: C.brand,
      backgroundColor: C.brand,
    },
    checkboxMark: {
      color: C.onBrand,
      fontSize: 13,
      fontWeight: '700',
    },
    catalogRowMain: {
      flex: 1,
      minWidth: 0,
      gap: 3,
    },
    catalogModelId: {
      color: C.text,
      fontSize: tv.type.xs + 0.5,
      fontWeight: '600',
      fontFamily: 'monospace',
    },
    catalogBadges: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    catalogActivePill: {
      ...capsuleContainerStyle({ height: 20, kind: 'text-only', fontSize: tv.type.micro }),
      backgroundColor: C.brand,
    },
    catalogActivePillText: {
      ...capsuleTextStyle(tv.type.micro),
      color: C.onBrand,
      fontWeight: '700',
    },
    catalogThinkPill: {
      ...capsuleContainerStyle({ height: 20, kind: 'text-only', fontSize: tv.type.micro }),
      backgroundColor: C.fillControl,
    },
    catalogThinkPillText: {
      ...capsuleTextStyle(tv.type.micro),
      color: C.textSecondary,
      fontWeight: '600',
    },
    probeFailWrap: {
      marginHorizontal: tv.layout.screenPadding,
      marginTop: tv.space.sm,
    },
    actions: {
      ...HIG_ACTION_ROW,
      marginHorizontal: HIG_INSET_MARGIN,
      marginTop: tv.space.lg,
    },
    primaryBtn: {
      minHeight: 44,
      paddingHorizontal: 18,
      borderRadius: tv.radius.md,
      backgroundColor: C.brand,
      alignItems: 'center',
      justifyContent: 'center',
    },
    primaryText: { color: C.onBrand, fontSize: tv.type.sm, fontWeight: '600' },
    secondaryBtn: {
      minHeight: 44,
      paddingHorizontal: 16,
      borderRadius: tv.radius.md,
      backgroundColor: C.fillControl,
      alignItems: 'center',
      justifyContent: 'center',
    },
    secondaryText: { color: C.text, fontSize: tv.type.sm, fontWeight: '500' },
    dangerBtn: {
      minHeight: 44,
      paddingHorizontal: 16,
      borderRadius: tv.radius.md,
      backgroundColor: C.dangerWash,
      alignItems: 'center',
      justifyContent: 'center',
    },
    dangerText: { color: C.danger, fontSize: tv.type.sm, fontWeight: '500' },
    capRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 10,
      paddingVertical: 4,
    },
    capRowSep: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: C.border,
      marginTop: tv.space.sm,
      paddingTop: tv.space.sm + 2,
    },
    capMain: { flex: 1 },
    capTitle: { color: C.text, fontSize: tv.type.sm, fontWeight: '600' },
    capSub: { color: C.textTertiary, fontSize: tv.type.xs, lineHeight: tv.type.xs * 1.45, marginTop: 3 },
    softCardBtn: {
      minHeight: 36,
      paddingHorizontal: 12,
      borderRadius: tv.radius.sm,
      backgroundColor: C.fillControl,
      alignItems: 'center',
      justifyContent: 'center',
    },
    softCardBtnText: { color: C.text, fontSize: tv.type.xs, fontWeight: '500' },
    refreshRow: { ...HIG_ACTION_ROW, marginTop: tv.space.md },
    profileRowHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: tv.space.sm,
    },
    profileChipWrap: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
    },
    profileChipRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
    },
    profileChip: {
      ...capsuleContainerStyle({ height: 34, kind: 'leading-icon', leadingSlot: 'dot', leadingSize: 6, fontSize: tv.type.xs }),
      maxWidth: 220,
      backgroundColor: C.fillControl,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    profileChipEditing: {
      borderColor: C.accent,
    },
    profileChipText: {
      ...capsuleTextStyle(tv.type.xs),
      color: C.text,
      fontWeight: '600',
      flexShrink: 1,
    },
    profileDeleteBtn: {
      width: 24,
      height: 24,
      borderRadius: 12,
      backgroundColor: C.dangerWash,
      alignItems: 'center',
      justifyContent: 'center',
    },
    profileDeleteText: {
      ...capsuleTextStyle(14),
      color: C.danger,
      fontWeight: '700',
      transform: [{ translateY: -0.5 }],
    },
    effortRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 6,
    },
    effortChip: {
      ...capsuleContainerStyle({ height: 34, kind: 'text-only', fontSize: tv.type.xs }),
      backgroundColor: C.fillControl,
    },
    effortChipText: {
      ...capsuleTextStyle(tv.type.xs),
      color: C.textSecondary,
      fontWeight: '600',
    },
    approvalList: {
      gap: 8,
    },
    approvalCard: {
      padding: tv.space.sm + 2,
      borderRadius: tv.radius.md,
      backgroundColor: C.fillControl,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      gap: 4,
    },
    approvalHead: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    muted: { opacity: 0.55 },
    footnote: {
      color: C.textTertiary,
      fontSize: tv.type.xs,
      marginHorizontal: tv.layout.screenPadding,
      marginTop: tv.space.lg,
    },
  });
}

export type SettingsStyles = ReturnType<typeof makeSettingsStyles>;
