/**
 * Rurea × Hotaru 空会话欢迎画布（R27.8.2 四刀极简瘦身精修）：
 * - 默认收起态：居中大头像 + 简洁时段/性格问候 + 零状态胶囊（释放 65%+ 画面呼吸留白），
 *   后台静默召回就绪时下方只露 1 张极轻的折叠单卡；
 * - 1:1 上滑展开态：随手势推进，上方大头像柔和淡出并平滑收拢高度退让（仅保留清爽的一句问候），
 *   无外层套娃框、无顶栏工具条与分类小标签，2–3 张极简三层建议卡（左标题+右轻图标、1–2 行自然正文、
 *   底部柔和浅雾底光学胶囊按钮）直接浮在宣纸暖白 / 暮紫暗夜画布底色上；
 * - 1:1 下滑收起态：随下滑顺滑折回单卡并让大头像复位；在 Reduce Motion / 无障碍辅助模式下支持轻点收起与展开；
 * - 无后台提议或未配模型时平滑兜底为 4 条高频王牌能力推荐（同样零状态胶囊）。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  PanResponder,
  Platform,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { BuddyAvatar } from './BuddyAvatar';
import { MotionPressable as Pressable } from './MotionPressable';
import { OpticalCapsule } from './OpticalCapsule';
import { RureaLiveAvatar } from './RureaLiveAvatar';
import { haptic } from '../design/haptics';
import { continuity, MOTION, useMotionPreference } from '../design/motion';
import { useTheme } from '../design/theme';
import { capsuleContainerStyle, capsuleTextStyle } from '../rurea/capsuleOptics';
import type {
  AgentSessionSummary,
  WelcomeCachePayload,
} from '../core/agent';
import { RUREA_STARTER_PROMPTS } from '../core/agentUi';
import { greeting } from '../core/onboarding';
import { pickNextAvatarWhisper, RUREA_AVATAR_TIMING } from '../core/rureaAvatarMotion';
import { useDisplayName } from '../core/useBrand';
import {
  isWelcomeSwipeGesture,
  shouldSettleWelcomeExpanded,
  timeSlotForHour,
  WELCOME_AVATAR_SLOT_HEIGHT_PX,
  WELCOME_BUDDY_AVATAR_SLOT_HEIGHT_PX,
  WELCOME_EXPAND_DRAG_PX,
  WELCOME_HERO_COLLAPSE_OPACITY_END,
  welcomeSwipeProgress,
} from '../core/welcomeCardGesture';

const SERIF_FONT = Platform.OS === 'ios' ? 'Georgia' : 'serif';

export function AgentWelcomeCanvas({
  configured,
  buddySession = null,
  welcomeCache = null,
  scrollOffsetRef,
  onSelectPrompt,
  onSendSuggestion,
}: {
  configured: boolean;
  buddySession?: AgentSessionSummary | null;
  welcomeCache?: WelcomeCachePayload | null;
  scrollOffsetRef?: React.RefObject<number>;
  onSelectPrompt: (goal: string) => void;
  onSendSuggestion?: (prompt: string) => void;
}) {
  const tv = useTheme();
  const displayName = useDisplayName();
  const reduceMotion = useMotionPreference();
  const styles = useMemo(() => makeStyles(tv), [tv]);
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
  const reduceRef = useRef(reduceMotion);
  reduceRef.current = reduceMotion;
  const runningAnimRef = useRef<Animated.CompositeAnimation | null>(null);

  // Reset to collapsed when switching sessions/buddies
  useEffect(() => {
    runningAnimRef.current?.stop();
    expandedRef.current = false;
    progressValueRef.current = 0;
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
    (targetExpanded: boolean, vy = 0, fromGesture = false) => {
      runningAnimRef.current?.stop();
      const target = targetExpanded ? 1 : 0;
      const changed = expandedRef.current !== targetExpanded;
      expandedRef.current = targetExpanded;
      progressValueRef.current = target;
      setExpanded(targetExpanded);
      if (targetExpanded) {
        setWhisperState((prev) => (prev.visible ? { ...prev, visible: false } : prev));
      }
      if (changed) haptic('tick');

      if (reduceRef.current) {
        const anim = Animated.timing(progress, {
          toValue: target,
          duration: MOTION.reducedFade ?? 120,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: false,
        });
        runningAnimRef.current = anim;
        anim.start(() => {
          runningAnimRef.current = null;
        });
        return;
      }

      if (!fromGesture) {
        const anim = Animated.timing(progress, {
          toValue: target,
          duration: targetExpanded ? (MOTION.sheetEnter ?? 300) : (MOTION.sheetExit ?? 220),
          easing: continuity ?? Easing.out(Easing.cubic),
          useNativeDriver: false,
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
        useNativeDriver: false,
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
          hasMemoryDeck &&
          isWelcomeSwipeGesture({
            dx: g.dx,
            dy: g.dy,
            expanded: expandedRef.current,
            innerScrollY: scrollOffsetRef?.current ?? 0,
          }),
        onMoveShouldSetPanResponderCapture: (_evt, g) =>
          hasMemoryDeck &&
          isWelcomeSwipeGesture({
            dx: g.dx,
            dy: g.dy,
            expanded: expandedRef.current,
            innerScrollY: scrollOffsetRef?.current ?? 0,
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
          settleTo(nextOpen, g.vy, true);
        },
        onPanResponderTerminate: () => {
          setDragging(false);
          settleTo(expandedRef.current, 0, true);
        },
      }),
    [hasMemoryDeck, progress, scrollOffsetRef, settleTo],
  );

  const handleAvatarTap = () => {
    if (expandedRef.current) return;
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
  const avatarSlotHeight = isBuddy
    ? WELCOME_BUDDY_AVATAR_SLOT_HEIGHT_PX
    : WELCOME_AVATAR_SLOT_HEIGHT_PX;

  // Fourth cut: smooth 1:1 hero avatar retreat (fade + scale + height collapse) on swipe-up expand
  const avatarHeight = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [avatarSlotHeight, 0],
    extrapolate: 'clamp',
  });
  const avatarOpacity = progress.interpolate({
    inputRange: [0, WELCOME_HERO_COLLAPSE_OPACITY_END],
    outputRange: [1, 0],
    extrapolate: 'clamp',
  });
  const avatarScale = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 0.84],
    extrapolate: 'clamp',
  });
  const avatarTranslateY = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [0, -12],
    extrapolate: 'clamp',
  });
  const wrapPaddingTop = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [tv.space.xxl + 4, tv.space.sm + 4],
    extrapolate: 'clamp',
  });
  const heroMarginBottom = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [tv.space.xl + 6, tv.space.md + 4],
    extrapolate: 'clamp',
  });

  const collapsedOpacity = progress.interpolate({
    inputRange: [0, 0.48],
    outputRange: [1, 0],
    extrapolate: 'clamp',
  });
  const collapsedReducedOpacity = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 0],
    extrapolate: 'clamp',
  });
  const collapsedLift = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [0, -14],
    extrapolate: 'clamp',
  });
  const expandedOpacity = progress.interpolate({
    inputRange: [0.16, 1],
    outputRange: [0, 1],
    extrapolate: 'clamp',
  });
  const expandedTranslateY = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [24, 0],
    extrapolate: 'clamp',
  });
  const expandedScale = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [0.97, 1],
    extrapolate: 'clamp',
  });

  const handleCardAction = (prompt: string) => {
    if (onSendSuggestion) {
      onSendSuggestion(prompt);
    } else {
      onSelectPrompt(prompt);
    }
  };

  const avatarRetreated = hasMemoryDeck && expanded;
  const greetingNode = buddyGreeting ? (
    <Text style={styles.title}>{buddyGreeting}</Text>
  ) : (
    <Text style={styles.title}>{greeting(hour)}，我是 {displayName}</Text>
  );

  return (
    <Animated.View
      style={[
        styles.wrap,
        hasMemoryDeck
          ? {
              paddingTop: reduceMotion
                ? expanded
                  ? tv.space.sm + 4
                  : tv.space.xxl + 4
                : wrapPaddingTop,
            }
          : null,
      ]}
      {...(hasMemoryDeck ? deckPan.panHandlers : undefined)}
    >
      <Animated.View
        style={[
          styles.hero,
          hasMemoryDeck
            ? {
                marginBottom: reduceMotion
                  ? expanded
                    ? tv.space.md + 4
                    : tv.space.xl + 6
                  : heroMarginBottom,
              }
            : null,
        ]}
      >
        <Animated.View
          pointerEvents={avatarRetreated ? 'none' : 'auto'}
          accessibilityElementsHidden={avatarRetreated}
          importantForAccessibility={avatarRetreated ? 'no-hide-descendants' : 'auto'}
          style={[
            styles.avatarSlot,
            hasMemoryDeck
              ? {
                  height: reduceMotion ? (expanded ? 0 : avatarSlotHeight) : avatarHeight,
                  opacity: reduceMotion ? (expanded ? 0 : 1) : avatarOpacity,
                }
              : { height: avatarSlotHeight },
          ]}
        >
          <Animated.View
            style={[
              styles.avatarInner,
              hasMemoryDeck && !reduceMotion
                ? { transform: [{ translateY: avatarTranslateY }, { scale: avatarScale }] }
                : null,
            ]}
          >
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
          </Animated.View>
        </Animated.View>

        {!isBuddy && !avatarRetreated && whisperState.visible && whisperState.text ? (
          <View style={styles.whisperPill} accessibilityLiveRegion="polite">
            <View style={styles.whisperDot} />
            <Text style={styles.whisperText}>{whisperState.text}</Text>
          </View>
        ) : null}

        {hasMemoryDeck && expanded ? (
          <Pressable
            onPress={() => settleTo(false)}
            feedback="none"
            accessibilityRole="button"
            accessibilityLabel="收起推荐主题"
            accessibilityHint="轻点或向下滑动收起推荐主题"
            style={styles.greetingCollapseHit}
          >
            {greetingNode}
            {heroSubtitle ? <Text style={styles.heroSub}>{heroSubtitle}</Text> : null}
          </Pressable>
        ) : (
          <View style={styles.greetingStatic}>
            {greetingNode}
            {heroSubtitle ? <Text style={styles.heroSub}>{heroSubtitle}</Text> : null}
          </View>
        )}
      </Animated.View>

      {hasMemoryDeck ? (
        <View style={styles.deckStage}>
          {/* 默认收起态：下方只露 1 张极轻的折叠单卡，保留 65%+ 画面呼吸留白 */}
          {!expanded || dragging ? (
            <Animated.View
              pointerEvents={expanded && !dragging ? 'none' : 'auto'}
              style={[
                styles.collapsedWrap,
                expanded && dragging ? styles.collapsedOverlay : null,
                {
                  opacity: reduceMotion ? collapsedReducedOpacity : collapsedOpacity,
                  transform: reduceMotion ? [] : [{ translateY: collapsedLift }],
                },
              ]}
            >
              <View style={styles.deckPeekBack} pointerEvents="none" />
              <Pressable
                onPress={() => settleTo(true)}
                feedback="scale"
                accessibilityRole="button"
                accessibilityLabel={`展开推荐主题：${welcomeCache?.collapsedTitle || memoryCards[0]?.title || ''}`}
                accessibilityHint="向上滑动或轻点展开更多建议"
                style={styles.collapsedCard}
              >
                <View style={styles.collapsedIconBox} accessible={false}>
                  <Text style={styles.collapsedIcon}>{memoryCards[0]?.icon ?? '❖'}</Text>
                </View>
                <View style={styles.collapsedMain}>
                  <Text style={styles.collapsedTitle} numberOfLines={1}>
                    {welcomeCache?.collapsedTitle || memoryCards[0]?.title}
                  </Text>
                  <Text style={styles.collapsedPreview} numberOfLines={1}>
                    {welcomeCache?.collapsedPreview || memoryCards[0]?.reason}
                  </Text>
                </View>
                <View style={styles.swipeUpCue} accessible={false}>
                  <Text style={styles.swipeUpChevron}>⌃</Text>
                  <Text style={styles.swipeUpLabel}>上滑</Text>
                </View>
              </Pressable>
            </Animated.View>
          ) : null}

          {/* 展开态：无外框套娃、无顶栏工具条，2–3 张极简三层建议卡直接浮在画布底色上 */}
          {expanded || dragging ? (
            <Animated.View
              pointerEvents={!expanded && !dragging ? 'none' : 'auto'}
              style={[
                styles.expandedWrap,
                {
                  opacity: reduceMotion ? progress : expandedOpacity,
                  transform: reduceMotion
                    ? []
                    : [{ translateY: expandedTranslateY }, { scale: expandedScale }],
                },
              ]}
            >
              <View style={styles.memoryCardList}>
                {memoryCards.map((card) => (
                  <View key={card.id} style={styles.memoryCard}>
                    <View style={styles.memoryCardHead}>
                      <Text style={styles.memoryCardTitle} numberOfLines={1}>
                        {card.title}
                      </Text>
                      <View style={styles.memoryIconBadge} accessible={false}>
                        <Text style={styles.memoryIconGlyph}>{card.icon}</Text>
                      </View>
                    </View>
                    <Text style={styles.memoryCardReason} numberOfLines={2}>
                      {card.reason}
                    </Text>
                    <OpticalCapsule
                      height={44}
                      kind="trailing-icon"
                      trailingGlyph="›"
                      label={card.ctaLabel}
                      fontSize={tv.type.sm}
                      onPress={() => handleCardAction(card.prompt)}
                      feedback="button"
                      haptic="tap"
                      accessibilityRole="button"
                      accessibilityLabel={`${card.ctaLabel}：${card.title}`}
                      style={styles.memoryCardCta}
                      textStyle={styles.memoryCardCtaText}
                      glyphStyle={styles.memoryCardCtaText}
                    />
                  </View>
                ))}
              </View>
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
    </Animated.View>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  const shadowColor = tv.isDark ? '#09070E' : '#2E243B';
  // 宣纸暖白 / 浅樱下柔雾浅底 + 主题深字；暗夜下低饱和微透雾底 + 柔和亮字
  const mistCapsuleBg = tv.isDark ? C.brandWash : C.bubbleUser;
  const mistCapsuleBorder = C.bubbleUserBorder;
  const mistCapsuleInk = C.iconText;

  return StyleSheet.create({
    wrap: {
      paddingHorizontal: tv.layout.screenPadding,
      paddingTop: tv.space.xxl + 4,
      paddingBottom: tv.space.md,
    },
    hero: {
      alignItems: 'center',
      marginBottom: tv.space.xl + 6,
    },
    avatarSlot: {
      width: '100%',
      alignItems: 'center',
      justifyContent: 'flex-start',
      overflow: 'hidden',
    },
    avatarInner: {
      alignItems: 'center',
      justifyContent: 'center',
      paddingBottom: 12,
    },
    buddyAvatarRing: {
      padding: 4,
      borderRadius: 44,
      backgroundColor: C.brandWash,
      borderWidth: 1.5,
      borderColor: C.accentDim,
    },
    whisperPill: {
      ...capsuleContainerStyle({ height: 28, kind: 'leading-icon', leadingSlot: 'dot', leadingSize: 6, fontSize: 12 }),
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
      ...capsuleTextStyle(12),
      color: C.text,
      fontWeight: '500',
    },
    greetingStatic: {
      alignItems: 'center',
    },
    greetingCollapseHit: {
      minHeight: 44,
      paddingHorizontal: 12,
      alignItems: 'center',
      justifyContent: 'center',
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
    deckStage: {
      minHeight: 100,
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
      left: 16,
      right: 16,
      bottom: 2,
      height: 16,
      borderRadius: tv.radius.lg,
      backgroundColor: C.bgCard,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    collapsedCard: {
      minHeight: 72,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingHorizontal: 15,
      paddingVertical: 13,
      borderRadius: tv.radius.xl,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      elevation: tv.isDark ? 0 : 1,
      shadowColor,
      shadowOpacity: tv.isDark ? 0 : 0.05,
      shadowRadius: 10,
      shadowOffset: { width: 0, height: 3 },
    },
    collapsedIconBox: {
      width: 36,
      height: 36,
      borderRadius: 18,
      backgroundColor: mistCapsuleBg,
      alignItems: 'center',
      justifyContent: 'center',
    },
    collapsedIcon: {
      color: mistCapsuleInk,
      fontSize: 16,
      fontWeight: '600',
      includeFontPadding: false,
      textAlignVertical: 'center',
    },
    collapsedMain: {
      flex: 1,
      minWidth: 0,
      gap: 3,
    },
    collapsedTitle: {
      color: C.text,
      fontSize: tv.type.sm + 1,
      fontWeight: '600',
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
      color: mistCapsuleInk,
      fontSize: 13,
      lineHeight: 13,
      fontWeight: '700',
      includeFontPadding: false,
      textAlignVertical: 'center',
    },
    swipeUpLabel: {
      ...capsuleTextStyle(10),
      color: C.textTertiary,
      fontWeight: '600',
    },
    expandedWrap: {
      backgroundColor: 'transparent',
    },
    memoryCardList: {
      gap: 12,
    },
    memoryCard: {
      paddingHorizontal: 16,
      paddingVertical: 15,
      borderRadius: tv.radius.xl,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      gap: 10,
      elevation: tv.isDark ? 0 : 1,
      shadowColor,
      shadowOpacity: tv.isDark ? 0 : 0.045,
      shadowRadius: 10,
      shadowOffset: { width: 0, height: 3 },
    },
    memoryCardHead: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 10,
    },
    memoryCardTitle: {
      flex: 1,
      color: C.text,
      fontSize: tv.type.base,
      fontWeight: '600',
      letterSpacing: 0.15,
    },
    memoryIconBadge: {
      width: 28,
      height: 28,
      borderRadius: 14,
      backgroundColor: mistCapsuleBg,
      alignItems: 'center',
      justifyContent: 'center',
    },
    memoryIconGlyph: {
      color: mistCapsuleInk,
      fontSize: 13.5,
      fontWeight: '600',
      includeFontPadding: false,
      textAlignVertical: 'center',
    },
    memoryCardReason: {
      color: C.textSecondary,
      fontSize: tv.type.sm,
      lineHeight: 20,
    },
    memoryCardCta: {
      alignSelf: 'flex-start',
      marginTop: 2,
      backgroundColor: mistCapsuleBg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: mistCapsuleBorder,
    },
    memoryCardCtaText: {
      color: mistCapsuleInk,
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
