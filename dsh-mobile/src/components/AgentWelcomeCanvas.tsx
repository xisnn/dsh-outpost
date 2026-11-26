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
import { pickNextAvatarWhisper, RUREA_AVATAR_TIMING } from '../core/rureaAvatarMotion';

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
            accessibilityLabel="与 Rurea 互动"
            imageAccessibilityLabel="Rurea 头像"
          />
        </View>
        {whisperState.visible && whisperState.text ? (
          <View style={styles.whisperPill} accessibilityLiveRegion="polite">
            <View style={styles.whisperDot} />
            <Text style={styles.whisperText}>{whisperState.text}</Text>
          </View>
        ) : null}
        <Text style={styles.title}>Rurea</Text>
        <Text style={styles.subtitle}>
          {'萤火剑意 · 本机手机与工作区智能管家\n每一步关键操作都经由你当面确认'}
        </Text>
      </View>

      {!configured ? (
        <View style={styles.onboardingCard}>
          <Text style={styles.cardHeading}>3 步开始使用</Text>
          <View style={styles.stepList}>
            <View style={styles.stepItem}>
              <View style={[styles.stepNum, styles.stepNumActive]}>
                <Text style={styles.stepNumActiveText}>1</Text>
              </View>
              <View style={styles.stepBody}>
                <Text style={styles.stepTitle}>填入模型服务商与 API Key</Text>
                <Text style={styles.stepDesc}>
                  支持 DeepSeek / OpenAI / Claude / Gemini 等一键预设，Key 仅加密存在 Android Keystore。
                </Text>
              </View>
            </View>

            <View style={styles.stepItem}>
              <View style={styles.stepNum}>
                <Text style={styles.stepNumText}>2</Text>
              </View>
              <View style={styles.stepBody}>
                <Text style={styles.stepTitle}>按需开启无障碍服务</Text>
                <Text style={styles.stepDesc}>
                  纯对话与本地文件读写无需无障碍；需要读屏代点时，在「已下载的应用 → Rurea」开启最上方「使用 Rurea」主开关。
                </Text>
              </View>
            </View>

            <View style={styles.stepItem}>
              <View style={styles.stepNum}>
                <Text style={styles.stepNumText}>3</Text>
              </View>
              <View style={styles.stepBody}>
                <Text style={styles.stepTitle}>发送目标，实时审批每一步</Text>
                <Text style={styles.stepDesc}>
                  执行过程可视、可随时打断；支付与密码页面自动交还给你，绝不静默操作。
                </Text>
              </View>
            </View>
          </View>

          <Pressable
            onPress={onOpenSettings}
            accessibilityRole="button"
            accessibilityLabel="配置 API Key 开始使用"
            style={styles.brandBtn}
          >
            <Text style={styles.brandBtnText}>配置 API Key 开始使用</Text>
          </Pressable>
        </View>
      ) : (
        <>
          <View style={styles.statusStrip}>
            <Pressable
              onPress={onOpenSettings}
              accessibilityRole="button"
              accessibilityLabel={`当前模型 ${modelBadge.text}，点击进入设置`}
              style={styles.statusPill}
            >
              <View style={[styles.dot, { backgroundColor: tv.colors.success }]} />
              <Text style={styles.statusPillText} numberOfLines={1}>
                {modelBadge.text}
              </Text>
            </Pressable>

            <Pressable
              onPress={onOpenAccessibility}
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
                <View style={[styles.dot, { backgroundColor: tv.colors.accent }]} />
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
                accessibilityRole="button"
                accessibilityLabel={`尝试任务：${item.title}`}
                style={({ pressed }: { pressed: boolean }) => [
                  styles.promptCard,
                  pressed ? { backgroundColor: tv.colors.bgCard } : null,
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
                </View>
                <Text style={styles.promptSub} numberOfLines={2}>
                  {item.subtitle}
                </Text>
              </Pressable>
            ))}
          </View>
        </>
      )}
    </View>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  return StyleSheet.create({
    wrap: { paddingHorizontal: tv.layout.screenPadding, paddingTop: tv.space.xl, paddingBottom: tv.space.md },
    hero: { alignItems: 'center', marginBottom: tv.space.lg },
    avatarWrap: {
      marginBottom: tv.space.xs,
    },
    whisperPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 12,
      paddingVertical: 5,
      borderRadius: 999,
      backgroundColor: C.goldWash,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      marginBottom: tv.space.xs + 2,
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
    },
    title: {
      color: C.text,
      fontFamily: SERIF_FONT,
      fontSize: 24,
      fontWeight: '600',
      letterSpacing: 1.6,
    },
    subtitle: {
      color: C.textSecondary,
      fontSize: tv.type.xs + 0.5,
      lineHeight: (tv.type.xs + 0.5) * 1.5,
      textAlign: 'center',
      marginTop: 5,
      maxWidth: 310,
    },
    onboardingCard: {
      padding: tv.space.lg,
      borderRadius: tv.radius.lg,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    cardHeading: { color: C.text, fontSize: tv.type.base, fontWeight: '600', marginBottom: tv.space.md },
    stepList: { gap: tv.space.md },
    stepItem: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
    stepNum: {
      width: 22,
      height: 22,
      borderRadius: 11,
      backgroundColor: C.fillControl,
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: 1,
    },
    stepNumActive: { backgroundColor: C.brandWash },
    stepNumText: { color: C.textSecondary, fontSize: tv.type.xs, fontWeight: '600' },
    stepNumActiveText: { color: C.brand, fontSize: tv.type.xs, fontWeight: '700' },
    stepBody: { flex: 1 },
    stepTitle: { color: C.text, fontSize: tv.type.sm, fontWeight: '600' },
    stepDesc: { color: C.textSecondary, fontSize: tv.type.xs, lineHeight: tv.type.xs * 1.5, marginTop: 2 },
    brandBtn: {
      marginTop: tv.space.lg,
      minHeight: 44,
      borderRadius: tv.radius.md,
      backgroundColor: C.brand,
      alignItems: 'center',
      justifyContent: 'center',
    },
    brandBtnText: { color: C.onBrand, fontSize: tv.type.sm, fontWeight: '600' },
    statusStrip: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'center',
      gap: 8,
      marginBottom: tv.space.lg,
    },
    statusPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: tv.radius.pill,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      maxWidth: '48%',
    },
    dot: { width: 6, height: 6, borderRadius: 3 },
    statusPillText: { color: C.textSecondary, fontSize: tv.type.xs, fontWeight: '500', flexShrink: 1 },
    sectionHint: {
      color: C.textTertiary,
      fontSize: tv.type.micro + 0.5,
      fontWeight: '600',
      letterSpacing: 0.4,
      marginBottom: tv.space.sm,
    },
    promptGrid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'space-between',
      gap: 10,
    },
    promptCard: {
      width: '48%',
      padding: tv.space.md,
      borderRadius: tv.radius.md,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    promptTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    promptDot: { width: 5, height: 5, borderRadius: 2.5 },
    promptTitle: { flex: 1, color: C.text, fontSize: tv.type.sm, fontWeight: '600' },
    promptSub: {
      color: C.textTertiary,
      fontSize: tv.type.xs,
      lineHeight: tv.type.xs * 1.4,
      marginTop: 4,
    },
  });
}
