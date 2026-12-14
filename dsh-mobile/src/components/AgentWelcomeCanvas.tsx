/**
 * Rurea × Hotaru 空会话欢迎画布（R27.8.3 光学居中 × 层叠背卡折叠感 × 1:1 水平划掉）：
 * - 默认收起态：头像 + 时段/性格问候 + 折叠叠卡整体在顶栏与底栏之间光学垂直居中（~45% 黄金中点），
 *   零状态胶囊；彻底去除右侧「^ 上滑」文字徽章，改为卡片上下缘精致微缩层叠背卡 / 折页露出，
 *   一眼直观传递可上下滑动与层叠深度；
 * - 1:1 上滑展开态：随手指推进，背卡自然散开过渡、上方大头像柔和淡出并收拢高度退让，
 *   无外层套娃框、无顶栏工具条与分类小标签，2–3 张极简三层建议卡直接浮在画布底色上；
 * - 1:1 水平左/右滑划掉当前条：收起态主卡与展开态单卡均支持 1:1 跟手左/右滑划掉（仅隐藏当前建议，
 *   绝不删底层记忆），达阈值轻触感飞出、下一条丝滑补位，未达阈值弹性回弹，全部划掉后干净隐去卡片区；
 *   严格轴向锁定（|dx| > |dy| 划掉 vs |dy| > |dx| 展开/收起），且左屏边 ≤28dp 右滑让位给侧边抽屉；
 * - 完整遵循 Reduce Motion 与无障碍辅助操作。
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
import { HIG_GROUP_RADIUS, HIG_INSET_MARGIN } from '../design/higLayout';
import { haptic } from '../design/haptics';
import { animateListEdit, continuity, MOTION, useMotionPreference } from '../design/motion';
import { useTheme } from '../design/theme';
import { typography } from '../design/typography';
import { capsuleContainerStyle, capsuleTextStyle } from '../rurea/capsuleOptics';
import type {
  AgentSessionSummary,
  WelcomeCachePayload,
} from '../core/agent';
import { RUREA_STARTER_PROMPTS } from '../core/agentUi';
import {
  selectWelcomeRecommendation,
  welcomeRecommendationResetKey,
  WELCOME_MEMORY_CARD_LIMIT,
} from '../core/welcomeRecommendation';
import { greeting } from '../core/onboarding';
import { pickNextAvatarWhisper, RUREA_AVATAR_TIMING } from '../core/rureaAvatarMotion';
import { useDisplayName } from '../core/useBrand';
import { useHorizontalGestureYield } from '../core/horizontalGestureYield';
import {
  computeWelcomeOpticalTopPadding,
  isWelcomeCardDismissGesture,
  isWelcomeSwipeGesture,
  shouldDismissWelcomeCard,
  shouldSettleWelcomeExpanded,
  timeSlotForHour,
  WELCOME_AVATAR_SLOT_HEIGHT_PX,
  WELCOME_BUDDY_AVATAR_SLOT_HEIGHT_PX,
  WELCOME_EXPAND_DRAG_PX,
  WELCOME_EXPANDED_TOP_PX,
  WELCOME_HERO_COLLAPSE_OPACITY_END,
  welcomeSwipeProgress,
} from '../core/welcomeCardGesture';


/**
 * 1:1 水平左/右滑可划掉的建议卡包装器：
 * - 严格轴向锁：|dx| > |dy| * 1.15 才接管，且左屏边 ≤28dp 右滑让位侧边抽屉；
 * - 达阈值（~32% 卡宽或快滑速度）触发 haptic('tick') 并飞出淡出消失，绝不删除底层记忆；
 * - Reduce Motion 下禁用夸张位移与旋转，改为柔和淡出。
 */
function SwipeableWelcomeCard({
  cardId,
  reduceMotion,
  animateEnter = false,
  onDismiss,
  children,
}: {
  cardId: string;
  reduceMotion: boolean;
  animateEnter?: boolean;
  onDismiss: (id: string) => void;
  children: React.ReactNode;
}) {
  const dragX = useRef(new Animated.Value(0)).current;
  const opacity = useRef(new Animated.Value(animateEnter ? 0 : 1)).current;
  const enterScale = useRef(new Animated.Value(animateEnter && !reduceMotion ? 0.96 : 1)).current;
  const notifyHorizontalChild = useHorizontalGestureYield();
  const widthRef = useRef(320);
  const dismissedRef = useRef(false);
  const reduceRef = useRef(reduceMotion);
  reduceRef.current = reduceMotion;
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;
  const animRef = useRef<Animated.CompositeAnimation | null>(null);

  useEffect(() => {
    dismissedRef.current = false;
    if (!animateEnter) return;
    if (reduceRef.current) {
      enterScale.setValue(1);
      const fadeIn = Animated.timing(opacity, {
        toValue: 1,
        duration: MOTION.reducedFade ?? 120,
        easing: Easing.out(Easing.quad),
        useNativeDriver: true,
      });
      animRef.current = fadeIn;
      fadeIn.start(() => {
        animRef.current = null;
      });
      return () => {
        fadeIn.stop();
      };
    }
    const enter = Animated.parallel([
      Animated.timing(opacity, {
        toValue: 1,
        duration: 180,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.spring(enterScale, {
        toValue: 1,
        stiffness: 320,
        damping: 28,
        mass: 0.85,
        overshootClamping: true,
        useNativeDriver: true,
      }),
    ]);
    animRef.current = enter;
    enter.start(() => {
      animRef.current = null;
    });
    return () => {
      enter.stop();
    };
  }, [animateEnter, cardId, enterScale, opacity]);

  useEffect(() => () => {
    animRef.current?.stop();
  }, []);

  const triggerDismiss = useCallback(
    (direction: -1 | 1) => {
      if (dismissedRef.current) return;
      dismissedRef.current = true;
      animRef.current?.stop();
      haptic('tick');

      if (reduceRef.current) {
        const anim = Animated.timing(opacity, {
          toValue: 0,
          duration: MOTION.reducedFade ?? 120,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        });
        animRef.current = anim;
        anim.start(() => {
          animRef.current = null;
          onDismissRef.current(cardId);
        });
        return;
      }

      const targetX = direction * (Math.max(widthRef.current, 260) + 56);
      const anim = Animated.parallel([
        Animated.timing(dragX, {
          toValue: targetX,
          duration: 200,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
        Animated.timing(opacity, {
          toValue: 0,
          duration: 180,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        }),
      ]);
      animRef.current = anim;
      anim.start(() => {
        animRef.current = null;
        onDismissRef.current(cardId);
      });
    },
    [cardId, dragX, opacity],
  );

  const springBack = useCallback(() => {
    animRef.current?.stop();
    if (reduceRef.current) {
      const anim = Animated.parallel([
        Animated.timing(dragX, {
          toValue: 0,
          duration: 100,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(opacity, {
          toValue: 1,
          duration: 100,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        }),
      ]);
      animRef.current = anim;
      anim.start(() => {
        animRef.current = null;
      });
      return;
    }
    const anim = Animated.spring(dragX, {
      toValue: 0,
      stiffness: 320,
      damping: 28,
      mass: 0.85,
      useNativeDriver: true,
    });
    animRef.current = anim;
    anim.start(() => {
      animRef.current = null;
    });
  }, [dragX, opacity]);

  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        onStartShouldSetPanResponderCapture: () => false,
        onMoveShouldSetPanResponder: (evt, g) => {
          if (dismissedRef.current) return false;
          const startX = evt.nativeEvent.pageX - g.dx;
          return isWelcomeCardDismissGesture({ startX, dx: g.dx, dy: g.dy });
        },
        onMoveShouldSetPanResponderCapture: (evt, g) => {
          if (dismissedRef.current) return false;
          const startX = evt.nativeEvent.pageX - g.dx;
          return isWelcomeCardDismissGesture({ startX, dx: g.dx, dy: g.dy });
        },
        onPanResponderTerminationRequest: () => true,
        onPanResponderGrant: () => {
          animRef.current?.stop();
        },
        onPanResponderMove: (_evt, g) => {
          if (dismissedRef.current) return;
          if (reduceRef.current) {
            // Reduce Motion 下克制位移，用柔和透明度反馈滑动意图
            const ratio = Math.min(1, Math.abs(g.dx) / Math.max(widthRef.current * 0.5, 140));
            opacity.setValue(1 - ratio * 0.45);
          } else {
            dragX.setValue(g.dx);
          }
        },
        onPanResponderRelease: (_evt, g) => {
          if (dismissedRef.current) return;
          if (shouldDismissWelcomeCard(g.dx, g.vx, widthRef.current)) {
            triggerDismiss(g.dx < 0 ? -1 : 1);
          } else {
            springBack();
          }
        },
        onPanResponderTerminate: () => {
          if (!dismissedRef.current) springBack();
        },
      }),
    [dragX, opacity, springBack, triggerDismiss],
  );

  const dragFade = dragX.interpolate({
    inputRange: [-280, 0, 280],
    outputRange: [0.38, 1, 0.38],
    extrapolate: 'clamp',
  });
  const dragRotate = dragX.interpolate({
    inputRange: [-260, 0, 260],
    outputRange: ['-3.5deg', '0deg', '3.5deg'],
    extrapolate: 'clamp',
  });

  return (
    <Animated.View
      testID={`welcome-card-${cardId}`}
      onLayout={(e) => {
        const w = e.nativeEvent.layout.width;
        if (w > 0) widthRef.current = w;
      }}
      accessibilityActions={[{ name: 'dismiss', label: '忽略此条建议' }]}
      onAccessibilityAction={(e) => {
        if (e.nativeEvent.actionName === 'dismiss') {
          triggerDismiss(-1);
        }
      }}
      style={{ opacity }}
      onTouchStart={() => notifyHorizontalChild?.()}
      {...pan.panHandlers}
    >
      <Animated.View
        style={
          reduceMotion
            ? undefined
            : {
                opacity: dragFade,
                transform: [{ translateX: dragX }, { rotate: dragRotate }, { scale: enterScale }],
              }
        }
      >
        {children}
      </Animated.View>
    </Animated.View>
  );
}

export function AgentWelcomeCanvas({
  configured,
  buddySession = null,
  welcomeCache = null,
  viewportHeight = 0,
  sessionKey = '',
  scrollOffsetRef,
  onSelectPrompt,
  onSendSuggestion,
}: {
  configured: boolean;
  buddySession?: AgentSessionSummary | null;
  welcomeCache?: WelcomeCachePayload | null;
  viewportHeight?: number;
  sessionKey?: string;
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
  const [dismissedIds, setDismissedIds] = useState<string[]>([]);
  const [dismissCount, setDismissCount] = useState(0);

  const rawMemoryCards = useMemo(
    () =>
      configured && welcomeCache?.hasMemory
        ? welcomeCache.cards.slice(0, WELCOME_MEMORY_CARD_LIMIT)
        : [],
    [configured, welcomeCache?.cards, welcomeCache?.hasMemory],
  );
  // 统一推荐区只读这一个选择器：记忆优先、固定任务兜底，两组卡永远不会叠加渲染。
  const recommendation = useMemo(
    () =>
      selectWelcomeRecommendation({
        configured,
        hasMemory: welcomeCache?.hasMemory ?? false,
        cards: rawMemoryCards,
        dismissedIds,
        fallbackCount: RUREA_STARTER_PROMPTS.length,
      }),
    [configured, welcomeCache?.hasMemory, rawMemoryCards, dismissedIds],
  );
  const memoryCards = recommendation.memoryCards;
  const hasMemoryDeck = recommendation.source === 'memory';

  // 1:1 follow-finger swipe-up expand / swipe-down collapse state
  const resetKey = welcomeRecommendationResetKey({
    sessionKey,
    buddySessionId: buddySession?.id ?? null,
    generatedAt: welcomeCache?.generatedAt ?? null,
  });
  // 展开状态带 reset 边界键：切换会话 / 伙伴 / 新缓存时在渲染期直接回到默认收起，
  // 不依赖 effect 时序，重复切换也不会卡在展开态。
  const [expandState, setExpandState] = useState<{ key: string; expanded: boolean }>({
    key: resetKey,
    expanded: false,
  });
  const expanded = expandState.key === resetKey && expandState.expanded;
  const resetKeyRef = useRef(resetKey);
  resetKeyRef.current = resetKey;
  const applyExpanded = useCallback((next: boolean) => {
    setExpandState({ key: resetKeyRef.current, expanded: next });
  }, []);
  const [dragging, setDragging] = useState(false);
  // 收起弹簧播放期间继续挂载展开内容，否则 applyExpanded(false) 会立刻卸载，
  // 屏幕上先空一帧再淡入折叠卡，看起来像「点了就闪没」。
  const [settlingClosed, setSettlingClosed] = useState(false);
  const [collapsedContentHeight, setCollapsedContentHeight] = useState<number>(0);
  const progress = useRef(new Animated.Value(0)).current;
  const expandedRef = useRef(false);
  expandedRef.current = expanded;
  const progressValueRef = useRef(0);
  const reduceRef = useRef(reduceMotion);
  reduceRef.current = reduceMotion;
  const runningAnimRef = useRef<Animated.CompositeAnimation | null>(null);

  // Reset session-local dismissed cards & gesture progress when switching sessions/buddies/caches
  useEffect(() => {
    runningAnimRef.current?.stop();
    expandedRef.current = false;
    progressValueRef.current = 0;
    setDragging(false);
    setSettlingClosed(false);
    setDismissedIds([]);
    setDismissCount(0);
    progress.setValue(0);
  }, [resetKey, progress]);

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
      setSettlingClosed(!targetExpanded);
      const changed = expandedRef.current !== targetExpanded;
      expandedRef.current = targetExpanded;
      progressValueRef.current = target;
      applyExpanded(targetExpanded);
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
          setSettlingClosed(false);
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
          setSettlingClosed(false);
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
        setSettlingClosed(false);
      });
    },
    [applyExpanded, progress],
  );

  const handleDismissCard = useCallback(
    (cardId: string) => {
      if (dismissedIds.includes(cardId)) return;
      animateListEdit(reduceRef.current);
      // 副作用必须留在 state updater 之外：React 可能重复执行 updater，
      // 在里面 settleTo(false) 会重复触发收起动画，并破坏 updater 的纯函数约束。
      const remaining = rawMemoryCards.filter((c) => c.id !== cardId && !dismissedIds.includes(c.id));
      if (remaining.length === 0 && expandedRef.current) {
        settleTo(false);
      }
      setDismissedIds((prev) => (prev.includes(cardId) ? prev : [...prev, cardId]));
      setDismissCount((n) => n + 1);
    },
    [dismissedIds, rawMemoryCards, settleTo],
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
            innerScrollY: scrollOffsetRef?.current ?? 0,
          }),
        onMoveShouldSetPanResponderCapture: (_evt, g) =>
          isWelcomeSwipeGesture({
            dx: g.dx,
            dy: g.dy,
            expanded: expandedRef.current,
            innerScrollY: scrollOffsetRef?.current ?? 0,
          }),
        onPanResponderTerminationRequest: () => true,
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
    [progress, scrollOffsetRef, settleTo],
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

  // Optical vertical centering (~45% golden midpoint) in collapsed state
  const estimatedCollapsedHeight = hasMemoryDeck ? 272 : 236;
  const effectiveCollapsedHeight =
    collapsedContentHeight > 0 && !expanded && !dragging
      ? collapsedContentHeight
      : estimatedCollapsedHeight;
  const collapsedTopPadding = computeWelcomeOpticalTopPadding(
    viewportHeight,
    effectiveCollapsedHeight,
  );

  // Smooth 1:1 hero avatar retreat (fade + scale + height collapse) on swipe-up expand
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
    outputRange: [collapsedTopPadding, WELCOME_EXPANDED_TOP_PX],
    extrapolate: 'clamp',
  });
  const heroMarginBottom = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [tv.space.xl + 4, tv.space.md + 4],
    extrapolate: 'clamp',
  });

  // Upper & lower stacked fold peek layers scatter gently outward on swipe-up
  const topPeekOpacity = progress.interpolate({
    inputRange: [0, 0.55],
    outputRange: [0.78, 0],
    extrapolate: 'clamp',
  });
  const topPeekReducedOpacity = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [0.78, 0],
    extrapolate: 'clamp',
  });
  const bottomPeek1Opacity = progress.interpolate({
    inputRange: [0, 0.55],
    outputRange: [0.88, 0],
    extrapolate: 'clamp',
  });
  const bottomPeek1ReducedOpacity = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [0.88, 0],
    extrapolate: 'clamp',
  });
  const bottomPeek2Opacity = progress.interpolate({
    inputRange: [0, 0.55],
    outputRange: [0.56, 0],
    extrapolate: 'clamp',
  });
  const bottomPeek2ReducedOpacity = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [0.56, 0],
    extrapolate: 'clamp',
  });
  const topPeekTranslateY = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [0, -16],
    extrapolate: 'clamp',
  });
  const topPeekScaleX = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 1.04],
    extrapolate: 'clamp',
  });
  const bottomPeek1TranslateY = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [0, 16],
    extrapolate: 'clamp',
  });
  const bottomPeek1ScaleX = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 1.04],
    extrapolate: 'clamp',
  });
  const bottomPeek2TranslateY = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [0, 26],
    extrapolate: 'clamp',
  });
  const bottomPeek2ScaleX = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 1.05],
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

  const avatarRetreated = expanded;
  const topCard = memoryCards[0];
  const topCardTitle =
    dismissedIds.length === 0
      ? welcomeCache?.collapsedTitle || topCard?.title || ''
      : topCard?.title || '';
  const topCardPreview =
    dismissedIds.length === 0
      ? welcomeCache?.collapsedPreview || topCard?.reason || ''
      : topCard?.reason || '';

  const greetingNode = buddyGreeting ? (
    <Text style={styles.title}>{buddyGreeting}</Text>
  ) : (
    <Text style={styles.title}>{greeting(hour)}，我是 {displayName}</Text>
  );

  return (
    <Animated.View
      style={[
        styles.wrap,
        {
          paddingTop: reduceMotion
            ? expanded
              ? WELCOME_EXPANDED_TOP_PX
              : collapsedTopPadding
            : wrapPaddingTop,
        },
      ]}
    >
      <View
        onLayout={(e) => {
          if (!expanded && !dragging) {
            const h = Math.round(e.nativeEvent.layout.height);
            if (h > 40 && Math.abs(h - collapsedContentHeight) > 4) {
              setCollapsedContentHeight(h);
            }
          }
        }}
      >
        <Animated.View
          style={[
            styles.hero,
            {
              marginBottom: reduceMotion
                ? expanded
                  ? tv.space.md + 4
                  : tv.space.xl + 4
                : heroMarginBottom,
            },
          ]}
        >
          <Animated.View
            pointerEvents={avatarRetreated ? 'none' : 'auto'}
            accessibilityElementsHidden={avatarRetreated}
            importantForAccessibility={avatarRetreated ? 'no-hide-descendants' : 'auto'}
            style={[
              styles.avatarSlot,
              {
                height: reduceMotion ? (expanded ? 0 : avatarSlotHeight) : avatarHeight,
                opacity: reduceMotion ? (expanded ? 0 : 1) : avatarOpacity,
              },
            ]}
          >
            <Animated.View
              style={[
                styles.avatarInner,
                !reduceMotion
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

          {expanded ? (
            <Pressable
              onPress={() => settleTo(false)}
              feedback="none"
              accessibilityRole="button"
              accessibilityState={{ expanded: true }}
              accessibilityLabel={hasMemoryDeck ? '收起推荐主题' : '收起推荐任务'}
              accessibilityHint={
                hasMemoryDeck ? '轻点或向下滑动收起推荐主题' : '轻点或向下滑动收起推荐任务'
              }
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

        <View style={styles.deckStage} {...deckPan.panHandlers}>
          {/* 收起态：只留一个紧凑入口（当前来源 + 数量），展开内容不渲染、不可点 */}
          {!expanded && !dragging ? (
            <Text testID="welcome-recommend-caption" style={styles.recommendCaption} numberOfLines={1}>
              {recommendation.entryLabel}
            </Text>
          ) : null}

          {!expanded || dragging ? (
            <Animated.View
              testID="welcome-recommend-collapsed"
              pointerEvents={expanded && !dragging ? 'none' : 'auto'}
              style={[
                styles.collapsedWrap,
                hasMemoryDeck && memoryCards.length > 1 ? styles.collapsedWrapStacked : null,
                expanded && dragging ? styles.collapsedOverlay : null,
                {
                  opacity: reduceMotion ? collapsedReducedOpacity : collapsedOpacity,
                  transform: reduceMotion ? [] : [{ translateY: collapsedLift }],
                },
              ]}
            >
              {hasMemoryDeck && memoryCards.length > 1 ? (
                <Animated.View
                  testID="welcome-stack-peek-top"
                  pointerEvents="none"
                  style={[
                    styles.deckPeekTop,
                    {
                      opacity: reduceMotion ? topPeekReducedOpacity : topPeekOpacity,
                      transform: reduceMotion
                        ? []
                        : [{ translateY: topPeekTranslateY }, { scaleX: topPeekScaleX }],
                    },
                  ]}
                />
              ) : null}
              {hasMemoryDeck && memoryCards.length > 2 ? (
                <Animated.View
                  testID="welcome-stack-peek-bottom-2"
                  pointerEvents="none"
                  style={[
                    styles.deckPeekBottom2,
                    {
                      opacity: reduceMotion ? bottomPeek2ReducedOpacity : bottomPeek2Opacity,
                      transform: reduceMotion
                        ? []
                        : [{ translateY: bottomPeek2TranslateY }, { scaleX: bottomPeek2ScaleX }],
                    },
                  ]}
                />
              ) : null}
              {hasMemoryDeck && memoryCards.length > 1 ? (
                <Animated.View
                  testID="welcome-stack-peek-bottom-1"
                  pointerEvents="none"
                  style={[
                    styles.deckPeekBottom1,
                    {
                      opacity: reduceMotion ? bottomPeek1ReducedOpacity : bottomPeek1Opacity,
                      transform: reduceMotion
                        ? []
                        : [{ translateY: bottomPeek1TranslateY }, { scaleX: bottomPeek1ScaleX }],
                    },
                  ]}
                />
              ) : null}

              {hasMemoryDeck && topCard ? (
                <SwipeableWelcomeCard
                  key={topCard.id}
                  cardId={topCard.id}
                  reduceMotion={reduceMotion}
                  animateEnter={dismissCount > 0}
                  onDismiss={handleDismissCard}
                >
                  <Pressable
                    onPress={() => settleTo(true)}
                    feedback="scale"
                    accessibilityRole="button"
                    accessibilityState={{ expanded: false }}
                    accessibilityLabel={`展开推荐主题：${topCardTitle}`}
                    accessibilityHint="向上滑动或轻点展开更多建议，左右滑动可忽略此条"
                    style={styles.collapsedCard}
                  >
                    <View style={styles.collapsedIconBox} accessible={false}>
                      <Text style={styles.collapsedIcon}>{topCard.icon ?? '❖'}</Text>
                    </View>
                    <View style={styles.collapsedMain}>
                      <Text style={styles.collapsedTitle} numberOfLines={1}>
                        {topCardTitle}
                      </Text>
                      <Text style={styles.collapsedPreview} numberOfLines={1}>
                        {topCardPreview}
                      </Text>
                    </View>
                  </Pressable>
                </SwipeableWelcomeCard>
              ) : (
                <Pressable
                  onPress={() => settleTo(true)}
                  feedback="scale"
                  accessibilityRole="button"
                  accessibilityState={{ expanded: false }}
                  testID="welcome-fallback-entry"
                  accessibilityLabel="展开推荐任务"
                  accessibilityHint="轻点展开四条可以直接开始的任务"
                  style={styles.collapsedCard}
                >
                  <View style={styles.collapsedIconBox} accessible={false}>
                    <Text style={styles.collapsedIcon}>✦</Text>
                  </View>
                  <View style={styles.collapsedMain}>
                    <Text style={styles.collapsedTitle} numberOfLines={1}>
                      挑一件顺手的小事
                    </Text>
                    <Text style={styles.collapsedPreview} numberOfLines={1}>
                      展开看看四条可以直接开始的任务
                    </Text>
                  </View>
                </Pressable>
              )}
            </Animated.View>
          ) : null}

          {/* 展开态：记忆卡（CTA + 左右划掉）或固定四条任务，由同一个 expanded 控制 */}
          {expanded || dragging || settlingClosed ? (
            <Animated.View
              testID="welcome-recommend-expanded"
              pointerEvents={!expanded && !dragging ? 'none' : 'auto'}
              accessibilityElementsHidden={!expanded}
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
              {hasMemoryDeck ? (
                <View style={styles.memoryCardList}>
                  {memoryCards.map((card) => (
                    <SwipeableWelcomeCard
                      key={card.id}
                      cardId={card.id}
                      reduceMotion={reduceMotion}
                      onDismiss={handleDismissCard}
                    >
                      <View style={styles.memoryCard}>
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
                    </SwipeableWelcomeCard>
                  ))}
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
          ) : null}
        </View>
      </View>
    </Animated.View>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  const shadowColor = tv.isDark ? '#09070E' : '#2E243B';
  // 雾底光学胶囊（CTA 按钮）：保留柔和品牌/气泡淡色，让按钮在白色卡片上仍读得出可点。
  const mistCapsuleBg = tv.isDark ? C.brandWash : C.bubbleUser;
  const mistCapsuleBorder = C.bubbleUserBorder;
  // 图标芯片：只做中性底 + hairline，不借聊天气泡色，避免在纯白卡片上留下粉色/紫色色块。
  const mistChipBg = tv.isDark ? C.brandWash : C.bgRaised;
  const mistChipBorder = C.border;
  const mistCapsuleInk = C.iconText;
  // 叠卡景深：背卡必须比正卡更「退后」——浅色下用更暗一级的纸色压暗，
  // 暗夜下若沿用更亮的 bgCard/bgOverlay 会让背卡浮到正卡前面（深度线索反转），
  // 因此暗夜改用比正卡更暗的页面底色/次级面，靠正卡的抬升感读出层叠。
  const stackBackBg = tv.isDark ? C.bgRaised : C.bgRaised;
  const stackDeepBg = C.bg;

  return StyleSheet.create({
    wrap: {
      paddingHorizontal: HIG_INSET_MARGIN,
      paddingTop: tv.space.xxl,
      paddingBottom: tv.space.md,
    },
    hero: {
      alignItems: 'center',
      marginBottom: tv.space.xl + 4,
    },
    recommendCaption: {
      color: C.textTertiary,
      fontSize: tv.type.xs + 0.5,
      fontWeight: '500',
      letterSpacing: 0.2,
      marginBottom: tv.space.sm + 2,
      marginLeft: 4,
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
      ...typography.display,
      textAlign: 'center',
    },
    heroSub: {
      color: C.textTertiary,
      ...typography.meta,
      marginTop: tv.space.xs,
      textAlign: 'center',
    },
    deckStage: {
      minHeight: 96,
    },
    collapsedWrap: {
      position: 'relative',
    },
    collapsedWrapStacked: {
      paddingTop: 8,
      paddingBottom: 14,
    },
    collapsedOverlay: {
      position: 'absolute',
      left: 0,
      right: 0,
      top: 0,
    },
    // 上缘精致微缩层叠背卡露出（略窄、柔淡透光）
    deckPeekTop: {
      position: 'absolute',
      top: 1,
      left: 16,
      right: 16,
      height: 18,
      borderRadius: HIG_GROUP_RADIUS,
      backgroundColor: stackBackBg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      shadowColor,
      shadowOpacity: tv.isDark ? 0 : 0.035,
      shadowRadius: 6,
      shadowOffset: { width: 0, height: -1 },
    },
    // 下缘第一层背卡露出
    deckPeekBottom1: {
      position: 'absolute',
      left: 12,
      right: 12,
      bottom: 6,
      height: 20,
      borderRadius: HIG_GROUP_RADIUS,
      backgroundColor: stackBackBg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      shadowColor,
      shadowOpacity: tv.isDark ? 0 : 0.04,
      shadowRadius: 8,
      shadowOffset: { width: 0, height: 2 },
    },
    // 下缘第二层更深折页露出（3 张卡时强化叠层景深）
    deckPeekBottom2: {
      position: 'absolute',
      left: 26,
      right: 26,
      bottom: 0,
      height: 16,
      borderRadius: HIG_GROUP_RADIUS - 2,
      backgroundColor: stackDeepBg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    collapsedCard: {
      minHeight: 74,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingHorizontal: 16,
      paddingVertical: 14,
      borderRadius: HIG_GROUP_RADIUS + 2,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      elevation: tv.isDark ? 0 : 1,
      shadowColor,
      shadowOpacity: tv.isDark ? 0 : 0.055,
      shadowRadius: 12,
      shadowOffset: { width: 0, height: 3 },
    },
    collapsedIconBox: {
      width: 36,
      height: 36,
      borderRadius: 18,
      backgroundColor: mistChipBg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: mistChipBorder,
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
      fontSize: 15.5,
      fontWeight: '600',
    },
    collapsedPreview: {
      color: C.textSecondary,
      fontSize: tv.type.sm,
      lineHeight: 19,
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
      borderRadius: HIG_GROUP_RADIUS + 2,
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
      fontSize: 16,
      fontWeight: '600',
      letterSpacing: 0.15,
    },
    memoryIconBadge: {
      width: 28,
      height: 28,
      borderRadius: 14,
      backgroundColor: mistChipBg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: mistChipBorder,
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
      fontSize: tv.type.sm,
      fontWeight: '500',
      letterSpacing: 0.2,
      marginBottom: tv.space.sm + 2,
      marginLeft: 4,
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
      borderRadius: HIG_GROUP_RADIUS,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      gap: 6,
    },
    promptTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    promptDot: {
      width: 6,
      height: 6,
      borderRadius: 3,
    },
    promptTitle: {
      flex: 1,
      color: C.text,
      fontSize: tv.type.sm,
      fontWeight: '600',
    },
    promptArrow: {
      color: C.textTertiary,
      fontSize: 12,
    },
    promptSub: {
      color: C.textSecondary,
      fontSize: tv.type.xs,
      lineHeight: 17,
    },
  });
}
