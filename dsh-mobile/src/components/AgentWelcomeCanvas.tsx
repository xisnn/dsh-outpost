/**
 * Rurea × CDS 首页空白欢迎画布：
 * - 居中编辑风品牌徽标与定位简介；
 * - 未配置模型时引导 3 步快速上手（配置 API Key → 开启无障碍 → 开始任务）；
 * - 已配置时展示就绪状态胶囊条（模型 + 无障碍 + 悬浮控制）与 2×2 可点击示例任务。
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';

import { MotionPressable as Pressable } from './MotionPressable';
import { RureaLiveAvatar } from './RureaLiveAvatar';
import { useTheme } from '../design/theme';
import type { AgentModelSettings, PhoneCapabilities } from '../core/agent';
import { formatModelBadge, RUREA_STARTER_PROMPTS } from '../core/agentUi';
import { greeting } from '../core/onboarding';
import { pickNextAvatarWhisper, RUREA_AVATAR_TIMING } from '../core/rureaAvatarMotion';
import { useDisplayName } from '../core/useBrand';

const SERIF_FONT = Platform.OS === 'ios' ? 'Georgia' : 'serif';

export function AgentWelcomeCanvas({
  settings,
  phone,
  configured,
  onOpenSettings,
  onOpenAccessibility,
  onSelectPrompt,
}: {
  settings: AgentModelSettings | null;
  phone: PhoneCapabilities | null;
  configured: boolean;
  onOpenSettings: () => void;
  onOpenAccessibility: () => void;
  onSelectPrompt: (goal: string) => void;
}) {
  const tv = useTheme();
  const displayName = useDisplayName();
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const modelBadge = formatModelBadge(settings);
  const [whisperState, setWhisperState] = useState<{ index: number; text: string | null; visible: boolean }>({
    index: -1,
    text: null,
    visible: false,
  });
  const whisperTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (whisperTimerRef.current) {
        clearTimeout(whisperTimerRef.current);
      }
    };
  }, []);

  const handleAvatarTap = () => {
    if (whisperTimerRef.current) {
      clearTimeout(whisperTimerRef.current);
    }
    setWhisperState((prev) => {
      const next = pickNextAvatarWhisper(prev.index);
      return { index: next.index, text: next.text, visible: true };
    });
    whisperTimerRef.current = setTimeout(() => {
      setWhisperState((prev) => ({ ...prev, visible: false }));
    }, RUREA_AVATAR_TIMING.whisperVisibleMs);
  };

  const a11yText = !phone
    ? '能力检测中'
    : !phone.supported
      ? '系统版本不支持手机操控'
      : phone.accessibilityConnected
        ? '无障碍已连接'
        : phone.accessibilityDiagnostic === 'ui_automation_conflict'
          ? '无障碍被调试占用 · 点此重连'
          : phone.accessibilityEnabled
            ? '无障碍待连接 · 点此重开'
            : phone.accessibilityDiagnostic === 'shortcut_only' || phone.accessibilityShortcutOnly
              ? '仅开快捷方式 · 点此开启'
              : '无障碍未开启';

  return (
    <View style={styles.wrap}>
      <View style={styles.hero}>
        <View style={styles.avatarWrap}>
          <RureaLiveAvatar
            variant="hero"
            unconfigured={!configured}
            onTap={handleAvatarTap}
            accessibilityLabel={`与 ${displayName} 互动`}
            imageAccessibilityLabel={`${displayName} 头像`}
          />
        </View>
        {whisperState.visible && whisperState.text ? (
          <View style={styles.whisperPill} accessibilityLiveRegion="polite">
            <View style={styles.whisperDot} />
            <Text style={styles.whisperText}>{whisperState.text}</Text>
          </View>
        ) : null}
        <Text style={styles.title}>{greeting(new Date().getHours())}，我是 {displayName}</Text>
      </View>

          <View style={styles.statusStrip}>
            <Pressable
              onPress={onOpenSettings}
              feedback="button"
              accessibilityRole="button"
              accessibilityLabel={`当前模型 ${modelBadge.text}，点击进入设置`}
              style={styles.statusPill}
            >
              <View style={[styles.dot, { backgroundColor: configured ? tv.colors.success : tv.colors.warning }]} />
              <Text style={styles.statusPillText} numberOfLines={1}>
                {modelBadge.text}
              </Text>
            </Pressable>

            <Pressable
              onPress={onOpenAccessibility}
              feedback="button"
              accessibilityRole="button"
              accessibilityLabel={`无障碍状态：${a11yText}，点击打开设置`}
              style={styles.statusPill}
            >
              <View
                style={[
                  styles.dot,
                  {
                    backgroundColor: phone?.accessibilityConnected
                      ? tv.colors.success
                      : tv.colors.warning,
                  },
                ]}
              />
              <Text style={styles.statusPillText} numberOfLines={1}>
                {a11yText}
              </Text>
            </Pressable>

            {phone?.overlayAllowed ? (
              <View style={styles.statusPill}>
                <View style={[styles.dot, { backgroundColor: tv.colors.brand }]} />
                <Text style={styles.statusPillText}>悬浮控制已就绪</Text>
              </View>
            ) : null}
          </View>

          <Text style={styles.sectionHint}>试着这样安排任务</Text>
          <View style={styles.promptGrid}>
            {RUREA_STARTER_PROMPTS.map((item, idx) => (
              <Pressable
                key={item.id}
                onPress={() => onSelectPrompt(item.goal)}
                feedback="scale"
                haptic="tap"
                accessibilityRole="button"
                accessibilityLabel={`尝试任务：${item.title}`}
                style={({ pressed }: { pressed: boolean }) => [
                  styles.promptCard,
                  pressed ? { backgroundColor: tv.colors.bgCard, borderColor: tv.colors.borderStrong } : null,
                ]}
              >
                <View style={styles.promptTitleRow}>
                  <View
                    style={[
                      styles.promptDot,
                      { backgroundColor: idx % 2 === 0 ? tv.colors.brand : tv.colors.gold },
                    ]}
                  />
                  <Text style={styles.promptTitle} numberOfLines={1}>
                    {item.title}
                  </Text>
                  <Text style={styles.promptArrow} accessible={false}>↗</Text>
                </View>
                <Text style={styles.promptSub} numberOfLines={2}>
                  {item.subtitle}
                </Text>
              </Pressable>
            ))}
          </View>
    </View>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  const shadowColor = tv.isDark ? '#09070E' : '#2E243B';
  return StyleSheet.create({
    wrap: { paddingHorizontal: tv.layout.screenPadding, paddingTop: tv.space.xl + 4, paddingBottom: tv.space.md },
    hero: { alignItems: 'center', marginBottom: tv.space.xl },
    avatarWrap: {
      marginBottom: tv.space.sm,
    },
    whisperPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 14,
      paddingVertical: 6,
      borderRadius: 999,
      backgroundColor: C.goldWash,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      marginBottom: tv.space.sm,
    },
    whisperDot: {
      width: 6,
      height: 6,
      borderRadius: 3,
      backgroundColor: C.gold,
    },
    whisperText: {
      color: C.text,
      fontSize: 12,
      lineHeight: 16,
      fontWeight: '500',
    },
    title: {
      color: C.text,
      fontFamily: SERIF_FONT,
      fontSize: 24,
      fontWeight: '600',
      letterSpacing: 1.4,
      lineHeight: 32,
    },
    statusStrip: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'center',
      gap: 8,
      marginBottom: tv.space.xl,
    },
    statusPill: {
      minHeight: 44,
      justifyContent: 'center',
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
      paddingHorizontal: 13,
      paddingVertical: 8,
      borderRadius: tv.radius.pill,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      maxWidth: '48%',
      elevation: tv.isDark ? 0 : 1,
      shadowColor,
      shadowOpacity: tv.isDark ? 0 : 0.05,
      shadowRadius: 6,
      shadowOffset: { width: 0, height: 2 },
    },
    dot: { width: 6.5, height: 6.5, borderRadius: 3.25 },
    statusPillText: { color: C.textSecondary, fontSize: tv.type.xs, fontWeight: '500', flexShrink: 1 },
    sectionHint: {
      color: C.textTertiary,
      fontSize: tv.type.xs,
      fontWeight: '600',
      letterSpacing: 0.6,
      marginBottom: tv.space.sm + 2,
      marginLeft: 2,
    },
    promptGrid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'space-between',
      gap: 12,
    },
    promptCard: {
      width: '48%',
      minHeight: 82,
      padding: tv.space.md + 2,
      borderRadius: tv.radius.lg,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      justifyContent: 'flex-start',
      gap: 7,
      elevation: tv.isDark ? 0 : 1,
      shadowColor,
      shadowOpacity: tv.isDark ? 0 : 0.05,
      shadowRadius: 8,
      shadowOffset: { width: 0, height: 3 },
    },
    promptTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    promptDot: { width: 6, height: 6, borderRadius: 3 },
    promptTitle: { flex: 1, color: C.text, fontSize: tv.type.sm, fontWeight: '600' },
    // 「↗」字形重心偏上，按标题行高做光学下沉，与标题首字视觉基线对齐。
    promptArrow: { color: C.textTertiary, fontSize: 12, lineHeight: tv.type.sm * 1.4, marginTop: 2 },
    promptSub: {
      color: C.textSecondary,
      fontSize: tv.type.xs,
      lineHeight: tv.type.xs * 1.48,
    },
  });
}
