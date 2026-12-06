/**
 * Rurea × Hotaru 空会话欢迎画布：
 * - 普通对话：温和时段问候 + 品牌立绘互动头像；
 * - 伙伴对话：结合当前伙伴 SOUL.md 性格特征与时段的专属问候语 + 伙伴头像；
 * - 有本机记忆缓存时：默认露出 1 张紧凑叠层提示卡，支持 1:1 物理跟手上滑展开 2–3 张
 *   基于记忆的专属建议卡（顶部图标+标题、中间 2–3 行记忆缘由、底部全宽胶囊行动键点击直发），
 *   展开态支持下滑 1:1 跟手折回单卡关闭（含列表顶继续下拉，不抢滚屏，遵守 Reduce Motion）；
 * - 无记忆或未配模型时平滑兜底为 4 条高频王牌能力推荐。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  PanResponder,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { BuddyAvatar } from './BuddyAvatar';
import { MotionPressable as Pressable } from './MotionPressable';
import { RureaLiveAvatar } from './RureaLiveAvatar';
import { haptic } from '../design/haptics';
import { MOTION, useMotionPreference } from '../design/motion';
import { useTheme } from '../design/theme';
import type {
  AgentModelSettings,
  AgentSessionSummary,
  PhoneCapabilities,
  WelcomeCachePayload,
} from '../core/agent';
import { formatModelBadge, RUREA_STARTER_PROMPTS } from '../core/agentUi';
import { greeting } from '../core/onboarding';
import { pickNextAvatarWhisper, RUREA_AVATAR_TIMING } from '../core/rureaAvatarMotion';
import { useDisplayName } from '../core/useBrand';
import {
  isWelcomeSwipeGesture,
  shouldSettleWelcomeExpanded,
  timeSlotForHour,
  WELCOME_EXPAND_DRAG_PX,
  welcomeSwipeProgress,
} from '../core/welcomeCardGesture';

const SERIF_FONT = Platform.OS === 'ios' ? 'Georgia' : 'serif';

export function AgentWelcomeCanvas({
  settings,
  phone,
  configured,
  buddySession = null,
  welcomeCache = null,
  refreshingWelcome = false,
  onRefreshWelcome,
  onOpenSettings,
  onOpenAccessibility,
  onSelectPrompt,
  onSendSuggestion,
}: {
  settings: AgentModelSettings | null;
  phone: PhoneCapabilities | null;
  configured: boolean;
  buddySession?: AgentSessionSummary | null;
  welcomeCache?: WelcomeCachePayload | null;
  refreshingWelcome?: boolean;
  onRefreshWelcome?: () => void;
  onOpenSettings: () => void;
  onOpenAccessibility: () => void;
  onSelectPrompt: (goal: string) => void;
  onSendSuggestion?: (prompt: string) => void;
}) {
  const tv = useTheme();
  const displayName = useDisplayName();
  const reduceMotion = useMotionPreference();
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const modelBadge = formatModelBadge(settings);
  const [whisperState, setWhisperState] = useState<{ index: number; text: string | null; visible: boolean }>({
    index: -1,
    text: null,
    visible: false,
  });
  const whisperTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const memoryCards = useMemo(
    () => (configured && welcomeCache?.hasMemory ? welcomeCache.cards.slice(0, 3) : []),
    [configured, welcomeCache?.cards, welcomeCache?.hasMemory],
  );
  const hasMemoryDeck = memoryCards.length > 0;

  // 1:1 follow-finger swipe-up expand / swipe-down collapse state
  const [expanded, setExpanded] = useState(false);
  const [dragging, setDragging] = useState(false);
  const progress = useRef(new Animated.Value(0)).current;
  const expandedRef = useRef(false);
  const progressValueRef = useRef(0);
  const innerScrollYRef = useRef(0);
  const reduceRef = useRef(reduceMotion);
  reduceRef.current = reduceMotion;
  const runningAnimRef = useRef<Animated.CompositeAnimation | null>(null);

  // Reset to collapsed when switching sessions/buddies
  useEffect(() => {
    runningAnimRef.current?.stop();
    expandedRef.current = false;
    progressValueRef.current = 0;
    innerScrollYRef.current = 0;
    setExpanded(false);
    setDragging(false);
    progress.setValue(0);
  }, [buddySession?.id, progress]);

  useEffect(() => {
    return () => {
      runningAnimRef.current?.stop();
      if (whisperTimerRef.current) {
        clearTimeout(whisperTimerRef.current);
      }
    };
  }, []);

  const settleTo = useCallback(
    (targetExpanded: boolean, vy = 0) => {
      runningAnimRef.current?.stop();
      const target = targetExpanded ? 1 : 0;
      const changed = expandedRef.current !== targetExpanded;
      expandedRef.current = targetExpanded;
      progressValueRef.current = target;
      setExpanded(targetExpanded);
      if (changed) haptic('tick');

      if (reduceRef.current) {
        const anim = Animated.timing(progress, {
          toValue: target,
          duration: MOTION.reducedFade,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        });
        runningAnimRef.current = anim;
        anim.start(() => {
          runningAnimRef.current = null;
        });
        return;
      }

      const velocity = Math.max(-8, Math.min(8, (-vy * 1000) / WELCOME_EXPAND_DRAG_PX));
      const anim = Animated.spring(progress, {
        toValue: target,
        velocity,
        stiffness: 300,
        damping: 32,
        mass: 0.9,
        overshootClamping: true,
        useNativeDriver: true,
      });
      runningAnimRef.current = anim;
      anim.start(() => {
        runningAnimRef.current = null;
      });
    },
    [progress],
  );

  const deckPan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        onStartShouldSetPanResponderCapture: () => false,
        onMoveShouldSetPanResponder: (_evt, g) =>
          isWelcomeSwipeGesture({
            dx: g.dx,
            dy: g.dy,
            expanded: expandedRef.current,
            innerScrollY: innerScrollYRef.current,
          }),
        onMoveShouldSetPanResponderCapture: (_evt, g) =>
          isWelcomeSwipeGesture({
            dx: g.dx,
            dy: g.dy,
            expanded: expandedRef.current,
            innerScrollY: innerScrollYRef.current,
          }),
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          runningAnimRef.current?.stop();
          setDragging(true);
        },
        onPanResponderMove: (_evt, g) => {
          const next = welcomeSwipeProgress(expandedRef.current, g.dy, WELCOME_EXPAND_DRAG_PX);
          progressValueRef.current = next;
          progress.setValue(next);
        },
        onPanResponderRelease: (_evt, g) => {
          setDragging(false);
          const nextOpen = shouldSettleWelcomeExpanded(
            progressValueRef.current,
            g.vy,
            expandedRef.current,
          );
          settleTo(nextOpen, g.vy);
        },
        onPanResponderTerminate: () => {
          setDragging(false);
          settleTo(expandedRef.current, 0);
        },
      }),
    [progress, settleTo],
  );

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

  const hour = new Date().getHours();
  const slot = timeSlotForHour(hour);
  const isBuddy = Boolean(buddySession?.buddyId);
  const buddyGreeting = isBuddy ? welcomeCache?.greetings?.[slot] ?? null : null;
  const heroSubtitle = isBuddy && welcomeCache?.subtitle ? welcomeCache.subtitle : null;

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

  const collapsedOpacity = progress.interpolate({
    inputRange: [0, 0.55],
    outputRange: [1, 0],
    extrapolate: 'clamp',
  });
  const collapsedLift = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [0, -18],
    extrapolate: 'clamp',
  });
  const expandedOpacity = progress.interpolate({
    inputRange: [0.15, 1],
    outputRange: [0, 1],
    extrapolate: 'clamp',
  });
  const expandedTranslateY = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [36, 0],
    extrapolate: 'clamp',
  });
  const expandedScale = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [0.95, 1],
    extrapolate: 'clamp',
  });

  const handleCardAction = (prompt: string) => {
    if (onSendSuggestion) {
      onSendSuggestion(prompt);
    } else {
      onSelectPrompt(prompt);
    }
  };

  return (
    <View style={styles.wrap}>
      <View style={styles.hero}>
        <View style={styles.avatarWrap}>
          {isBuddy && buddySession ? (
            <View style={styles.buddyAvatarRing}>
              <BuddyAvatar value={buddySession.avatar} size={74} />
            </View>
          ) : (
            <RureaLiveAvatar
              variant="hero"
              unconfigured={!configured}
              onTap={handleAvatarTap}
              accessibilityLabel={`与 ${displayName} 互动`}
              imageAccessibilityLabel={`${displayName} 头像`}
            />
          )}
        </View>
        {!isBuddy && whisperState.visible && whisperState.text ? (
          <View style={styles.whisperPill} accessibilityLiveRegion="polite">
            <View style={styles.whisperDot} />
            <Text style={styles.whisperText}>{whisperState.text}</Text>
          </View>
        ) : null}
        {buddyGreeting ? (
          <Text style={styles.title}>{buddyGreeting}</Text>
        ) : (
          <Text style={styles.title}>{greeting(hour)}，我是 {displayName}</Text>
        )}
        {heroSubtitle ? <Text style={styles.heroSub}>{heroSubtitle}</Text> : null}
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

      {hasMemoryDeck ? (
        <View style={styles.deckStage} {...deckPan.panHandlers}>
          {/* 收起态：单张精致叠层折叠提示卡，留足呼吸感 */}
          {!expanded || dragging ? (
            <Animated.View
              pointerEvents={expanded && !dragging ? 'none' : 'auto'}
              style={[
                styles.collapsedWrap,
                expanded && dragging ? styles.collapsedOverlay : null,
                {
                  opacity: reduceMotion ? (expanded ? 0 : 1) : collapsedOpacity,
                  transform: reduceMotion ? [] : [{ translateY: collapsedLift }],
                },
              ]}
            >
              <View style={styles.deckPeekBack} pointerEvents="none" />
              <Pressable
                onPress={() => settleTo(true)}
                feedback="scale"
                accessibilityRole="button"
                accessibilityLabel={`展开记忆推荐卡：${welcomeCache?.collapsedTitle ?? '为你推荐'}`}
                accessibilityHint="向上滑动或轻点展开专属记忆建议卡"
                style={styles.collapsedCard}
              >
                <View style={styles.collapsedIconBox}>
                  <Text style={styles.collapsedIcon}>{memoryCards[0]?.icon ?? '❖'}</Text>
                </View>
                <View style={styles.collapsedMain}>
                  <Text style={styles.collapsedTitle} numberOfLines={1}>
                    {welcomeCache?.collapsedTitle || `为你准备了 ${memoryCards.length} 条专属建议`}
                  </Text>
                  <Text style={styles.collapsedPreview} numberOfLines={1}>
                    {welcomeCache?.collapsedPreview || memoryCards[0]?.reason}
                  </Text>
                </View>
                <View style={styles.swipeUpCue}>
                  <Text style={styles.swipeUpChevron}>⌃</Text>
                  <Text style={styles.swipeUpLabel}>上滑</Text>
                </View>
              </Pressable>
            </Animated.View>
          ) : null}

          {/* 展开态：2–3 张基于记忆的专属建议卡，下滑 1:1 折回单卡关闭 */}
          {expanded || dragging ? (
            <Animated.View
              pointerEvents={!expanded && !dragging ? 'none' : 'auto'}
              style={[
                styles.expandedWrap,
                {
                  opacity: reduceMotion ? (expanded ? 1 : 0) : expandedOpacity,
                  transform: reduceMotion
                    ? []
                    : [{ translateY: expandedTranslateY }, { scale: expandedScale }],
                },
              ]}
            >
              <View style={styles.expandedHandle} />
              <View style={styles.expandedHeader}>
                <View style={styles.expandedTitleWrap}>
                  <Text style={styles.expandedHeading}>
                    {isBuddy && buddySession ? `${buddySession.title} 的记忆建议` : '基于记忆的专属建议'}
                  </Text>
                  <Text style={styles.expandedSub}>下滑折回 · 点按钮立刻开聊</Text>
                </View>
                <View style={styles.expandedActions}>
                  {onRefreshWelcome ? (
                    <Pressable
                      onPress={onRefreshWelcome}
                      disabled={refreshingWelcome}
                      feedback="button"
                      accessibilityRole="button"
                      accessibilityLabel="刷新记忆建议卡"
                      style={styles.headerMiniBtn}
                    >
                      <Text style={styles.headerMiniBtnText}>
                        {refreshingWelcome ? '刷新中' : '换一批'}
                      </Text>
                    </Pressable>
                  ) : null}
                  <Pressable
                    onPress={() => settleTo(false)}
                    feedback="button"
                    accessibilityRole="button"
                    accessibilityLabel="收起记忆推荐卡"
                    style={styles.headerMiniBtn}
                  >
                    <Text style={styles.headerMiniBtnText}>收起</Text>
                  </Pressable>
                </View>
              </View>

              <ScrollView
                nestedScrollEnabled
                showsVerticalScrollIndicator={false}
                scrollEventThrottle={16}
                onScroll={(e) => {
                  innerScrollYRef.current = e.nativeEvent.contentOffset.y;
                }}
                contentContainerStyle={styles.memoryCardList}
              >
                {memoryCards.map((card) => (
                  <View key={card.id} style={styles.memoryCard}>
                    <View style={styles.memoryCardHead}>
                      <View style={styles.memoryIconBadge}>
                        <Text style={styles.memoryIconGlyph}>{card.icon}</Text>
                      </View>
                      <Text style={styles.memoryCardTitle} numberOfLines={1}>
                        {card.title}
                      </Text>
                      {card.badge ? (
                        <View style={styles.memorySourceTag}>
                          <Text style={styles.memorySourceText} numberOfLines={1}>
                            {card.badge}
                          </Text>
                        </View>
                      ) : null}
                    </View>
                    <Text style={styles.memoryCardReason} numberOfLines={3}>
                      {card.reason}
                    </Text>
                    <Pressable
                      onPress={() => handleCardAction(card.prompt)}
                      feedback="button"
                      haptic="tap"
                      accessibilityRole="button"
                      accessibilityLabel={`${card.ctaLabel}：${card.title}`}
                      style={styles.memoryCardCta}
                    >
                      <Text style={styles.memoryCardCtaText}>{card.ctaLabel}</Text>
                    </Pressable>
                  </View>
                ))}
              </ScrollView>
            </Animated.View>
          ) : null}
        </View>
      ) : (
        <>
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
        </>
      )}
    </View>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  const shadowColor = tv.isDark ? '#09070E' : '#2E243B';
  return StyleSheet.create({
    wrap: { paddingHorizontal: tv.layout.screenPadding, paddingTop: tv.space.xl + 4, paddingBottom: tv.space.md },
    hero: { alignItems: 'center', marginBottom: tv.space.lg + 4 },
    avatarWrap: {
      marginBottom: tv.space.sm + 2,
    },
    buddyAvatarRing: {
      padding: 4,
      borderRadius: 44,
      backgroundColor: C.brandWash,
      borderWidth: 1.5,
      borderColor: C.accentDim,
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
      fontSize: 23,
      fontWeight: '600',
      letterSpacing: 1.0,
      lineHeight: 31,
      textAlign: 'center',
    },
    heroSub: {
      color: C.textTertiary,
      fontSize: tv.type.xs + 0.5,
      marginTop: 5,
      textAlign: 'center',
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
    deckStage: {
      marginTop: tv.space.md,
      minHeight: 112,
    },
    collapsedWrap: {
      position: 'relative',
      paddingBottom: 10,
    },
    collapsedOverlay: {
      position: 'absolute',
      left: 0,
      right: 0,
      top: 0,
    },
    deckPeekBack: {
      position: 'absolute',
      left: 14,
      right: 14,
      bottom: 2,
      height: 18,
      borderRadius: tv.radius.lg,
      backgroundColor: C.bgCard,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
    },
    collapsedCard: {
      minHeight: 74,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingHorizontal: 14,
      paddingVertical: 13,
      borderRadius: tv.radius.xl,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      elevation: tv.isDark ? 0 : 2,
      shadowColor,
      shadowOpacity: tv.isDark ? 0 : 0.06,
      shadowRadius: 10,
      shadowOffset: { width: 0, height: 4 },
    },
    collapsedIconBox: {
      width: 40,
      height: 40,
      borderRadius: 12,
      backgroundColor: C.brandWash,
      alignItems: 'center',
      justifyContent: 'center',
    },
    collapsedIcon: {
      color: C.brand,
      fontSize: 18,
      fontWeight: '700',
    },
    collapsedMain: {
      flex: 1,
      minWidth: 0,
      gap: 3,
    },
    collapsedTitle: {
      color: C.text,
      fontSize: tv.type.sm + 0.5,
      fontWeight: '700',
    },
    collapsedPreview: {
      color: C.textSecondary,
      fontSize: tv.type.xs,
      lineHeight: 17,
    },
    swipeUpCue: {
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 9,
      paddingVertical: 5,
      borderRadius: tv.radius.pill,
      backgroundColor: C.fillControl,
    },
    swipeUpChevron: {
      color: C.brand,
      fontSize: 13,
      lineHeight: 13,
      fontWeight: '700',
    },
    swipeUpLabel: {
      color: C.textTertiary,
      fontSize: 10,
      fontWeight: '600',
    },
    expandedWrap: {
      borderRadius: tv.radius.xl,
      backgroundColor: C.bgRaised,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      paddingHorizontal: 14,
      paddingTop: 10,
      paddingBottom: 14,
      gap: 12,
    },
    expandedHandle: {
      alignSelf: 'center',
      width: 36,
      height: 4,
      borderRadius: 2,
      backgroundColor: C.borderStrong,
    },
    expandedHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    expandedTitleWrap: {
      flex: 1,
      minWidth: 0,
      gap: 2,
    },
    expandedHeading: {
      color: C.text,
      fontSize: tv.type.sm + 1,
      fontWeight: '700',
    },
    expandedSub: {
      color: C.textTertiary,
      fontSize: tv.type.micro + 0.5,
    },
    expandedActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    headerMiniBtn: {
      minHeight: 36,
      justifyContent: 'center',
      paddingHorizontal: 11,
      borderRadius: tv.radius.pill,
      backgroundColor: C.fillControl,
    },
    headerMiniBtnText: {
      color: C.brand,
      fontSize: tv.type.xs,
      fontWeight: '600',
    },
    memoryCardList: {
      gap: 12,
    },
    memoryCard: {
      padding: 14,
      borderRadius: tv.radius.lg,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      gap: 10,
      elevation: tv.isDark ? 0 : 1,
      shadowColor,
      shadowOpacity: tv.isDark ? 0 : 0.05,
      shadowRadius: 8,
      shadowOffset: { width: 0, height: 2 },
    },
    memoryCardHead: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    memoryIconBadge: {
      width: 30,
      height: 30,
      borderRadius: 9,
      backgroundColor: C.brandWash,
      alignItems: 'center',
      justifyContent: 'center',
    },
    memoryIconGlyph: {
      color: C.brand,
      fontSize: 15,
      fontWeight: '700',
    },
    memoryCardTitle: {
      flex: 1,
      color: C.text,
      fontSize: tv.type.sm + 0.5,
      fontWeight: '700',
    },
    memorySourceTag: {
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: tv.radius.pill,
      backgroundColor: C.fillControl,
      maxWidth: 92,
    },
    memorySourceText: {
      color: C.textSecondary,
      fontSize: tv.type.micro,
      fontWeight: '600',
    },
    memoryCardReason: {
      color: C.textSecondary,
      fontSize: tv.type.xs + 0.5,
      lineHeight: 20,
    },
    memoryCardCta: {
      minHeight: 44,
      borderRadius: tv.radius.pill,
      backgroundColor: C.brand,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 16,
    },
    memoryCardCtaText: {
      color: C.onBrand,
      fontSize: tv.type.sm,
      fontWeight: '600',
    },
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
