/**
 * Rurea R26.2 副屏悬浮小窗（PiP）与右下角毛玻璃关闭胶囊：
 * - 收起态（96dp）：纯画面、0 按钮、0 文字角标、大圆角柔影、零黑边，仅以极细边缘光表达状态
 *   （运行中温润绿光、需接管/审批暖橙呼吸光晕、连接建立中柔和脉动）；
 * - 默认停靠于右下角输入栏正上方，1:1 原生驱动即时拖拽（无长按等待、零每帧整树 setState），
 *   松手按甩动速度投射落点，以临界阻尼弹簧吸附至视口四角最近处；
 * - 轻点平滑展开至 220dp + 全屏 12% 柔雾暗幕（轻点暗幕任意处立即缩回），支持双指捏合无级缩放，
 *   仅展开后露出极简真实控件（隐藏为胶囊 / 全屏查看 / 真实静音（原生可用时）/ 停止后台屏 / 收起）；
 * - 关闭小窗后在右下角输入栏正上方收为毛玻璃圆角胶囊「显示画面」（暂停轮询省电）；
 *   若出现审批/人工接管，胶囊即刻亮起暖橙呼吸圆点并切换为「等你处理」，轻点直达待处理卡片。
 * - 全面适配 Rurea / Hotaru 双品牌 × 浅/暖/暗主题 × Reduce Motion。
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  Easing,
  PanResponder,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { MotionPressable as Pressable } from './MotionPressable';
import { AgentTouchFeedbackOverlay } from './AgentTouchFeedbackOverlay';
import { StableFrameImage } from './StableFrameImage';
import {
  COMPACT_PIP_WIDTH,
  EXPANDED_PIP_WIDTH,
  LANDSCAPE_COMPACT_PIP_WIDTH,
  LANDSCAPE_EXPANDED_PIP_WIDTH,
  PIP_EDGE_MARGIN,
  clampPipAspectRatio,
  clampPipScale,
  fitPipSize,
  framePipAspectRatio,
  type AgentPipSizeMode,
  type AgentPipViewModel,
  type PipCorner,
  type PipRect,
  type PipViewport,
} from '../core/agentPip';
import {
  CLOSED_CAPSULE_DEFAULT_HEIGHT,
  CLOSED_CAPSULE_DEFAULT_WIDTH,
  cornerPosition,
  pinchDistance,
  pipGlowState,
  resolveClosedCapsuleBounds,
  resolveClosedPipCapsule,
  restingInsets,
  snapCorner,
  softenEdge,
  type PipBounds,
} from '../core/pipPhysics';
import { useAgentTouchFeedback } from '../core/agentTouchFeedback';
import { haptic } from '../design/haptics';
import { MOTION, useMotionPreference } from '../design/motion';
import { useTheme } from '../design/theme';

export interface AgentFloatingPipProps {
  model: AgentPipViewModel;
  frame: string | null;
  busy?: boolean;
  attention?: 'approval' | 'handoff' | null;
  onOpenAttention?: () => void;
  onChangeMode: (nextMode: AgentPipSizeMode) => void;
  onOpenSettings: () => void;
  onOpenFullscreen?: () => void;
  onStop: () => void;
  /** 仅当 Android 原生支持对当前后台副屏应用静音/恢复时为 true，绝不伪造按钮。 */
  audioSupported?: boolean;
  audioMuted?: boolean;
  onToggleAudio?: () => void;
  viewport?: PipViewport;
  safeInsets?: { top: number; bottom: number };
  corner?: PipCorner;
  onChangeCorner?: (corner: PipCorner) => void;
  /** 保留兼容回调（向后兼容旧调用方） */
  rect?: PipRect | null;
  onChangeRect?: (rect: PipRect) => void;
}

const TOUCH_SLOP = 8;
const THIN_BORDER = 1.5;

function CloseGlyph({ size, color, stroke = 1.6 }: { size: number; color: string; stroke?: number }) {
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <View
        style={{
          position: 'absolute',
          width: size,
          height: stroke,
          borderRadius: stroke / 2,
          backgroundColor: color,
          transform: [{ rotate: '45deg' }],
        }}
      />
      <View
        style={{
          position: 'absolute',
          width: size,
          height: stroke,
          borderRadius: stroke / 2,
          backgroundColor: color,
          transform: [{ rotate: '-45deg' }],
        }}
      />
    </View>
  );
}

function HideGlyph({ size, color }: { size: number; color: string }) {
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <View
        style={{
          width: size * 0.9,
          height: 1.8,
          borderRadius: 0.9,
          backgroundColor: color,
        }}
      />
    </View>
  );
}

function FullscreenGlyph({ size, color }: { size: number; color: string }) {
  const stroke = 1.6;
  const arm = Math.max(4, Math.round(size * 0.42));
  return (
    <View style={{ width: size, height: size }}>
      <View
        style={{
          position: 'absolute',
          top: 0,
          right: 0,
          width: arm,
          height: arm,
          borderTopWidth: stroke,
          borderRightWidth: stroke,
          borderColor: color,
          borderTopRightRadius: 1.5,
        }}
      />
      <View
        style={{
          position: 'absolute',
          bottom: 0,
          left: 0,
          width: arm,
          height: arm,
          borderBottomWidth: stroke,
          borderLeftWidth: stroke,
          borderColor: color,
          borderBottomLeftRadius: 1.5,
        }}
      />
    </View>
  );
}

function StopGlyph({ size, color }: { size: number; color: string }) {
  const side = Math.max(7, Math.round(size * 0.68));
  return (
    <View
      style={{
        width: side,
        height: side,
        borderRadius: 2,
        backgroundColor: color,
      }}
    />
  );
}

function ScreenMiniGlyph({ size, color }: { size: number; color: string }) {
  return (
    <View
      style={{
        width: size,
        height: Math.round(size * 0.8),
        borderRadius: 2.5,
        borderWidth: THIN_BORDER,
        borderColor: color,
        alignItems: 'center',
        justifyContent: 'flex-end',
        paddingBottom: 1.5,
      }}
    >
      <View
        style={{
          width: Math.max(4, Math.round(size * 0.42)),
          height: 1.5,
          borderRadius: 1,
          backgroundColor: color,
        }}
      />
    </View>
  );
}

function AudioGlyph({ muted, size, color }: { muted: boolean; size: number; color: string }) {
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <Text
        style={{
          color,
          fontSize: size,
          lineHeight: size + 2,
          fontWeight: '600',
          includeFontPadding: false,
        }}
      >
        {muted ? '🔇' : '🔊'}
      </Text>
    </View>
  );
}

export function AgentFloatingPip({
  model,
  frame,
  busy = false,
  attention = null,
  onOpenAttention,
  onChangeMode,
  onOpenSettings,
  onOpenFullscreen,
  onStop,
  audioSupported = false,
  audioMuted = false,
  onToggleAudio,
  viewport,
  safeInsets,
  corner: controlledCorner,
  onChangeCorner,
  onChangeRect,
}: AgentFloatingPipProps) {
  const tv = useTheme();
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const reduce = useMotionPreference();
  const touchEvents = useAgentTouchFeedback(model.displayId);

  const [frameAspect, setFrameAspect] = useState<number | null>(null);
  const [internalCorner, setInternalCorner] = useState<PipCorner>('bottomEnd');
  const [expandedScale, setExpandedScale] = useState(1);
  const [capsuleSize, setCapsuleSize] = useState<{ width: number; height: number }>({
    width: CLOSED_CAPSULE_DEFAULT_WIDTH,
    height: CLOSED_CAPSULE_DEFAULT_HEIGHT,
  });

  const corner = controlledCorner ?? internalCorner;
  const setCorner = (next: PipCorner) => {
    setInternalCorner(next);
    onChangeCorner?.(next);
  };

  const boundsViewport = viewport ?? { width: 390, height: 844, top: 64, bottom: 112 };
  const safeTop = safeInsets?.top ?? Math.min(boundsViewport.top, 24);
  const safeBottom = safeInsets?.bottom ?? 16;

  const isExpanded = model.mode === 'expanded';
  const closedCapsule = resolveClosedPipCapsule({
    pipVisible: model.visible,
    pipMode: model.mode,
    attention,
  });
  const aspect = frameAspect ?? clampPipAspectRatio();
  const isLandscape = aspect < 1;

  const collapsedInsets = restingInsets(
    boundsViewport.top,
    boundsViewport.bottom,
    safeTop,
    safeBottom,
    1,
  );
  const insets = restingInsets(
    boundsViewport.top,
    boundsViewport.bottom,
    safeTop,
    safeBottom,
    isExpanded ? 0 : 1,
  );

  const availableWidth = Math.max(120, boundsViewport.width - PIP_EDGE_MARGIN * 2);
  const availableHeight = Math.max(120, boundsViewport.height - insets.top - insets.bottom - PIP_EDGE_MARGIN * 2);
  const framePadding = isExpanded ? 6 : 4;
  const baseWidth = isLandscape
    ? isExpanded
      ? LANDSCAPE_EXPANDED_PIP_WIDTH
      : LANDSCAPE_COMPACT_PIP_WIDTH
    : isExpanded
      ? EXPANDED_PIP_WIDTH
      : COMPACT_PIP_WIDTH;
  const requestedWidth = isExpanded ? baseWidth * clampPipScale(expandedScale) : baseWidth;
  const fitted = fitPipSize(requestedWidth, aspect, availableWidth, availableHeight, framePadding);
  const pipWidth = Math.round(fitted.width);
  const pipHeight = Math.round(fitted.height);

  const pipBounds: PipBounds = useMemo(
    () => ({
      width: boundsViewport.width,
      height: boundsViewport.height,
      pipWidth,
      pipHeight,
      margin: PIP_EDGE_MARGIN,
      top: insets.top,
      bottom: insets.bottom,
    }),
    [boundsViewport.width, boundsViewport.height, pipWidth, pipHeight, insets.top, insets.bottom],
  );

  const capsuleBounds: PipBounds = useMemo(
    () =>
      resolveClosedCapsuleBounds({
        viewportWidth: boundsViewport.width,
        viewportHeight: boundsViewport.height,
        top: collapsedInsets.top,
        bottom: collapsedInsets.bottom,
        margin: PIP_EDGE_MARGIN,
        capsuleWidth: capsuleSize.width,
        capsuleHeight: capsuleSize.height,
      }),
    [boundsViewport.width, boundsViewport.height, collapsedInsets.top, collapsedInsets.bottom, capsuleSize.width, capsuleSize.height],
  );

  const activeBounds = closedCapsule.visible ? capsuleBounds : pipBounds;
  const anchor = cornerPosition(corner, activeBounds);

  // 原生驱动绝对位移 / 缩放 / 暗幕 / 光晕，拖拽与捏合过程零每帧全树 setState 且四角落位零跳帧
  const dragX = useRef(new Animated.Value(anchor.x)).current;
  const dragY = useRef(new Animated.Value(anchor.y)).current;
  const pinchScale = useRef(new Animated.Value(1)).current;
  const modeAnim = useRef(new Animated.Value(isExpanded ? 1 : 0)).current;
  const scaleAnim = useRef(new Animated.Value(1)).current;
  const dragSpringRef = useRef<Animated.CompositeAnimation | null>(null);
  const pulse = useRef(new Animated.Value(1)).current;
  const haloOpacity = useMemo(
    () =>
      pulse.interpolate({
        inputRange: [0.45, 1],
        outputRange: [0.16, 0.34],
      }),
    [pulse],
  );

  const glow = pipGlowState(model.connecting, model.isAgentOperating || model.connected, Boolean(attention));

  const latest = useRef({
    pipBounds,
    activeBounds,
    anchor,
    corner,
    isExpanded,
    closedCapsule,
    expandedScale,
    reduce,
    attention,
    onOpenAttention,
    onChangeMode,
    onChangeCorner,
    onChangeRect,
  });
  latest.current = {
    pipBounds,
    activeBounds,
    anchor,
    corner,
    isExpanded,
    closedCapsule,
    expandedScale,
    reduce,
    attention,
    onOpenAttention,
    onChangeMode,
    onChangeCorner,
    onChangeRect,
  };

  // 模式在 compact / expanded / hidden 间切换时停止残余弹簧并立即原位对齐共享锚点
  const prevModeRef = useRef(model.mode);
  useEffect(() => {
    if (prevModeRef.current !== model.mode) {
      prevModeRef.current = model.mode;
      dragSpringRef.current?.stop();
      dragSpringRef.current = null;
      gestureState.current.dragging = false;
      gestureState.current.pinching = false;
      dragX.setValue(anchor.x);
      dragY.setValue(anchor.y);
    }
  }, [model.mode, anchor.x, anchor.y, dragX, dragY]);

  // 展开/收起 350ms 丝滑过渡（backdrop + 轻微弹性缩放，Reduce Motion 降为快速淡入）
  const prevExpandedRef = useRef(isExpanded);
  useEffect(() => {
    const prev = prevExpandedRef.current;
    prevExpandedRef.current = isExpanded;
    if (prev !== isExpanded) {
      dragSpringRef.current?.stop();
      dragSpringRef.current = null;
      pinchScale.setValue(1);
    }
    const duration = reduce ? (MOTION.reducedFade ?? 120) : 350;
    const pipEase =
      typeof Easing.bezier === 'function'
        ? Easing.bezier(0.2, 0.8, 0.2, 1)
        : Easing.out(Easing.cubic);
    const easing = reduce ? Easing.out(Easing.cubic) : pipEase;
    const anims: Animated.CompositeAnimation[] = [
      Animated.timing(modeAnim, {
        toValue: isExpanded ? 1 : 0,
        duration,
        easing,
        useNativeDriver: true,
      }),
    ];
    if (prev !== isExpanded && !reduce) {
      scaleAnim.setValue(isExpanded ? 0.82 : 1.08);
      anims.push(
        Animated.timing(scaleAnim, {
          toValue: 1,
          duration: 350,
          easing: pipEase,
          useNativeDriver: true,
        }),
      );
    } else {
      scaleAnim.setValue(1);
    }
    const parallel = Animated.parallel(anims);
    parallel.start();
    return () => parallel.stop();
  }, [isExpanded, modeAnim, scaleAnim, reduce, pinchScale]);

  // 当窗口尺寸、安全区或角落锚点变化时（非拖拽/弹簧进行中）同步原生坐标
  useEffect(() => {
    if (gestureState.current.dragging || dragSpringRef.current) return;
    dragX.setValue(anchor.x);
    dragY.setValue(anchor.y);
  }, [anchor.x, anchor.y, dragX, dragY]);

  // 状态边光与关闭胶囊呼吸动效（仅暖橙「等你处理」或连接建立中柔和呼吸；Reduce Motion 下常亮）
  useEffect(() => {
    if (reduce || !model.visible || (glow !== 'attention' && glow !== 'connecting')) {
      pulse.setValue(1);
      return;
    }
    const minOpacity = glow === 'attention' ? 0.45 : 0.55;
    const halfCycle = glow === 'attention' ? 1000 : 1200;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: minOpacity, duration: halfCycle, useNativeDriver: true, isInteraction: false }),
        Animated.timing(pulse, { toValue: 1, duration: halfCycle, useNativeDriver: true, isInteraction: false }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [glow, model.visible, pulse, reduce]);

  // 同步矩形给可选旧监听者（不触发内部拖拽重渲染）
  useEffect(() => {
    if (!model.visible || model.mode === 'hidden') return;
    onChangeRect?.({ x: anchor.x, y: anchor.y, width: pipWidth, height: pipHeight });
  }, [anchor.x, anchor.y, pipWidth, pipHeight, model.visible, model.mode, onChangeRect]);

  const gestureState = useRef({
    dragging: false,
    pinching: false,
    pinchStartDist: 0,
    pinchLiveRatio: 1,
    lastDx: 0,
    lastDy: 0,
  });

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        dragSpringRef.current?.stop();
        dragSpringRef.current = null;
        gestureState.current = {
          dragging: false,
          pinching: false,
          pinchStartDist: 0,
          pinchLiveRatio: 1,
          lastDx: 0,
          lastDy: 0,
        };
      },
      onPanResponderMove: (evt, g) => {
        const touches = evt.nativeEvent.touches;
        const cur = latest.current;

        // 展开态双指捏合无级缩放
        if (cur.isExpanded && touches && touches.length >= 2) {
          const dist = pinchDistance(touches[0], touches[1]);
          if (!gestureState.current.pinching) {
            gestureState.current.pinching = true;
            gestureState.current.dragging = false;
            gestureState.current.pinchStartDist = Math.max(dist, 1);
            dragX.setValue(cur.anchor.x);
            dragY.setValue(cur.anchor.y);
          }
          const rawRatio = dist / Math.max(gestureState.current.pinchStartDist, 1);
          const nextScale = clampPipScale(cur.expandedScale * rawRatio);
          const visualRatio = nextScale / Math.max(cur.expandedScale, 0.01);
          gestureState.current.pinchLiveRatio = visualRatio;
          pinchScale.setValue(visualRatio);
          return;
        }

        // 一旦进入捏合态，剩余单指抬起前不误触发拖动或点击
        if (gestureState.current.pinching) return;

        const distMoved = Math.hypot(g.dx, g.dy);
        if (!gestureState.current.dragging && distMoved > TOUCH_SLOP) {
          gestureState.current.dragging = true;
          haptic('tick');
        }
        if (gestureState.current.dragging) {
          const b = cur.pipBounds;
          const minX = b.margin;
          const maxX = Math.max(minX, b.width - b.pipWidth - b.margin);
          const minY = b.top + b.margin;
          const maxY = Math.max(minY, b.height - b.pipHeight - b.bottom - b.margin);
          const rawX = cur.anchor.x + g.dx;
          const rawY = cur.anchor.y + g.dy;
          const clampedX = Math.min(maxX, Math.max(minX, rawX));
          const clampedY = Math.min(maxY, Math.max(minY, rawY));
          const displayX = cur.reduce ? clampedX : softenEdge(rawX, clampedX);
          const displayY = cur.reduce ? clampedY : softenEdge(rawY, clampedY);
          gestureState.current.lastDx = displayX - cur.anchor.x;
          gestureState.current.lastDy = displayY - cur.anchor.y;
          dragX.setValue(displayX);
          dragY.setValue(displayY);
        }
      },
      onPanResponderRelease: (_evt, g) => {
        const cur = latest.current;
        const gs = gestureState.current;

        if (gs.pinching) {
          const committed = clampPipScale(cur.expandedScale * gs.pinchLiveRatio);
          pinchScale.setValue(1);
          setExpandedScale(committed);
          gs.pinching = false;
          return;
        }

        if (gs.dragging) {
          gs.dragging = false;
          const releaseX = cur.anchor.x + gs.lastDx;
          const releaseY = cur.anchor.y + gs.lastDy;
          const vxDpSec = (g?.vx ?? 0) * 1000;
          const vyDpSec = (g?.vy ?? 0) * 1000;
          const targetCorner = snapCorner(releaseX, releaseY, vxDpSec, vyDpSec, cur.pipBounds);
          const targetPos = cornerPosition(targetCorner, cur.pipBounds);

          if (cur.reduce || typeof Animated.spring !== 'function') {
            dragX.setValue(targetPos.x);
            dragY.setValue(targetPos.y);
            setCorner(targetCorner);
            return;
          }

          const anim = Animated.parallel([
            Animated.spring(dragX, {
              toValue: targetPos.x,
              velocity: g?.vx ?? 0,
              stiffness: 300,
              damping: 32,
              mass: 0.9,
              overshootClamping: true,
              useNativeDriver: true,
            }),
            Animated.spring(dragY, {
              toValue: targetPos.y,
              velocity: g?.vy ?? 0,
              stiffness: 300,
              damping: 32,
              mass: 0.9,
              overshootClamping: true,
              useNativeDriver: true,
            }),
          ]);
          dragSpringRef.current = anim;
          anim.start(({ finished }) => {
            if (!finished) return;
            dragSpringRef.current = null;
            setCorner(targetCorner);
          });
          return;
        }

        // 未拖动且未捏合 -> 轻点语义
        if (cur.attention) {
          cur.onOpenAttention?.();
        } else if (!cur.isExpanded) {
          cur.onChangeMode('expanded');
        }
      },
      onPanResponderTerminate: () => {
        const cur = latest.current;
        gestureState.current.dragging = false;
        gestureState.current.pinching = false;
        pinchScale.setValue(1);
        dragX.setValue(cur.anchor.x);
        dragY.setValue(cur.anchor.y);
      },
    }),
  ).current;

  const capsulePanResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => false,
      onMoveShouldSetPanResponder: (_evt, g) => Math.hypot(g.dx, g.dy) > TOUCH_SLOP,
      onMoveShouldSetPanResponderCapture: (_evt, g) => Math.hypot(g.dx, g.dy) > TOUCH_SLOP,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        dragSpringRef.current?.stop();
        dragSpringRef.current = null;
        gestureState.current = {
          dragging: true,
          pinching: false,
          pinchStartDist: 0,
          pinchLiveRatio: 1,
          lastDx: 0,
          lastDy: 0,
        };
        haptic('tick');
      },
      onPanResponderMove: (_evt, g) => {
        const cur = latest.current;
        const b = cur.activeBounds;
        const minX = b.margin;
        const maxX = Math.max(minX, b.width - b.pipWidth - b.margin);
        const minY = b.top + b.margin;
        const maxY = Math.max(minY, b.height - b.pipHeight - b.bottom - b.margin);
        const rawX = cur.anchor.x + g.dx;
        const rawY = cur.anchor.y + g.dy;
        const clampedX = Math.min(maxX, Math.max(minX, rawX));
        const clampedY = Math.min(maxY, Math.max(minY, rawY));
        const displayX = cur.reduce ? clampedX : softenEdge(rawX, clampedX);
        const displayY = cur.reduce ? clampedY : softenEdge(rawY, clampedY);
        gestureState.current.lastDx = displayX - cur.anchor.x;
        gestureState.current.lastDy = displayY - cur.anchor.y;
        dragX.setValue(displayX);
        dragY.setValue(displayY);
      },
      onPanResponderRelease: (_evt, g) => {
        const cur = latest.current;
        const gs = gestureState.current;
        gs.dragging = false;
        const releaseX = cur.anchor.x + gs.lastDx;
        const releaseY = cur.anchor.y + gs.lastDy;
        const vxDpSec = (g?.vx ?? 0) * 1000;
        const vyDpSec = (g?.vy ?? 0) * 1000;
        const targetCorner = snapCorner(releaseX, releaseY, vxDpSec, vyDpSec, cur.activeBounds);
        const targetPos = cornerPosition(targetCorner, cur.activeBounds);

        if (cur.reduce || typeof Animated.spring !== 'function') {
          dragX.setValue(targetPos.x);
          dragY.setValue(targetPos.y);
          setCorner(targetCorner);
          return;
        }

        const anim = Animated.parallel([
          Animated.spring(dragX, {
            toValue: targetPos.x,
            velocity: g?.vx ?? 0,
            stiffness: 300,
            damping: 32,
            mass: 0.9,
            overshootClamping: true,
            useNativeDriver: true,
          }),
          Animated.spring(dragY, {
            toValue: targetPos.y,
            velocity: g?.vy ?? 0,
            stiffness: 300,
            damping: 32,
            mass: 0.9,
            overshootClamping: true,
            useNativeDriver: true,
          }),
        ]);
        dragSpringRef.current = anim;
        anim.start(({ finished }) => {
          if (!finished) return;
          dragSpringRef.current = null;
          setCorner(targetCorner);
        });
      },
      onPanResponderTerminate: () => {
        const cur = latest.current;
        gestureState.current.dragging = false;
        dragX.setValue(cur.anchor.x);
        dragY.setValue(cur.anchor.y);
      },
    }),
  ).current;

  if (!model.visible) {
    return null;
  }

  // 1. 关闭态（hidden）：与 96dp/220dp 小窗共享同一四角可拖动锚点的毛玻璃胶囊（「显示画面」/「等你处理」）
  if (closedCapsule.visible) {
    return (
      <Animated.View
        {...capsulePanResponder.panHandlers}
        testID="pip-closed-capsule-anchor"
        onLayout={(event) => {
          const w = Math.round(event.nativeEvent.layout.width);
          const h = Math.round(event.nativeEvent.layout.height);
          if (w > 0 && h > 0) {
            setCapsuleSize((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
          }
        }}
        style={[
          styles.floatingAnchor,
          {
            top: 0,
            left: 0,
            transform: [
              { translateX: dragX },
              { translateY: dragY },
            ],
          },
        ]}
        pointerEvents="box-none"
      >
        <Pressable
          onPress={() => {
            if (gestureState.current.dragging) return;
            if (closedCapsule.needsYou) onOpenAttention?.();
            else onChangeMode('compact');
          }}
          accessibilityRole="button"
          accessibilityLabel={closedCapsule.accessibilityLabel}
          accessibilityHint="轻点展开副屏小窗，拖动可吸附到任意角落"
          hitSlop={4}
          style={[
            styles.closedCapsule,
            closedCapsule.needsYou
              ? { borderColor: tv.colors.warning, borderWidth: THIN_BORDER }
              : null,
          ]}
        >
          {closedCapsule.needsYou ? (
            <Animated.View
              style={[
                styles.closedWarnDot,
                { backgroundColor: tv.colors.warning, opacity: pulse },
              ]}
            />
          ) : (
            <ScreenMiniGlyph size={14} color={tv.colors.textSecondary} />
          )}
          <Text
            style={[
              styles.closedCapsuleText,
              closedCapsule.needsYou ? { color: tv.colors.warning } : null,
            ]}
            numberOfLines={1}
          >
            {closedCapsule.label}
          </Text>
        </Pressable>
      </Animated.View>
    );
  }

  const cornerRadius = isExpanded ? 20 : 16;
  const innerRadius = isExpanded ? 16 : 13;
  const glowColor =
    glow === 'attention'
      ? tv.colors.warning
      : glow === 'running'
        ? tv.colors.success
        : glow === 'connecting'
          ? tv.colors.brand
          : null;
  const glyphColor = tv.colors.text;

  const openFullscreen = () => {
    if (onOpenFullscreen) onOpenFullscreen();
    else onOpenSettings();
  };

  return (
    <>
      {/* 展开态全屏 12% 柔雾暗幕：轻点任意空白处立即缩回 96dp 小窗 */}
      {isExpanded ? (
        <Animated.View
          style={[
            styles.backdropWrap,
            { opacity: modeAnim },
          ]}
          pointerEvents="auto"
        >
          <Pressable
            feedback="none"
            accessibilityRole="button"
            accessibilityLabel="收起放大预览"
            onPress={() => onChangeMode('compact')}
            style={styles.backdropTouch}
          />
        </Animated.View>
      ) : null}

      <Animated.View
        style={[
          styles.floatingAnchor,
          {
            top: 0,
            left: 0,
            transform: [
              { translateX: dragX },
              { translateY: dragY },
              { scale: scaleAnim },
              { scale: pinchScale },
            ],
          },
        ]}
        pointerEvents="box-none"
      >
        {/* 暖橙呼吸外光晕（仅需要用户接管/审批时柔和透出） */}
        {glow === 'attention' ? (
          <Animated.View
            pointerEvents="none"
            style={[
              styles.attentionHalo,
              {
                width: pipWidth + 10,
                height: pipHeight + 10,
                borderRadius: cornerRadius + 4,
                backgroundColor: tv.colors.warning,
                opacity: haloOpacity,
              },
            ]}
          />
        ) : null}

        <View
          style={[
            styles.pipGlassShell,
            {
              width: pipWidth,
              height: pipHeight,
              borderRadius: cornerRadius,
              padding: framePadding / 2,
            },
          ]}
        >
          <View style={[styles.pipClipSurface, { borderRadius: innerRadius }]}>
            <View
              {...panResponder.panHandlers}
              style={styles.viewportFill}
              accessibilityRole="button"
              accessibilityLabel={
                attention
                  ? '后台屏等你处理，轻点查看待处理卡片'
                  : isExpanded
                    ? '副屏放大画面，双指捏合缩放或拖动吸附'
                    : '副屏小窗，轻点展开或拖动吸附到四角'
              }
            >
              {frame ? (
                <StableFrameImage
                  frame={frame}
                  style={[styles.viewportImage, { borderRadius: innerRadius }]}
                  resizeMode="contain"
                  accessibilityLabel="后台副屏实时预览"
                  onLoad={(event) => {
                    const src = event?.nativeEvent?.source;
                    if (src && src.width > 0 && src.height > 0) {
                      const nextRatio = framePipAspectRatio(src.width, src.height);
                      setFrameAspect((prev) => (prev === nextRatio ? prev : nextRatio));
                    }
                  }}
                />
              ) : (
                <View style={styles.viewportEmpty}>
                  <ActivityIndicator size="small" color={tv.colors.brand} />
                  {isExpanded ? (
                    <Text style={styles.viewportEmptyText}>
                      {model.connecting ? '正在唤醒副屏…' : '同步画面中…'}
                    </Text>
                  ) : null}
                </View>
              )}
              <AgentTouchFeedbackOverlay
                events={touchEvents}
                width={pipWidth - framePadding}
                height={pipHeight - framePadding}
              />
            </View>

            {/* 仅展开态露出极简真实控件；收起态 96dp 画面 0 按钮、0 文字角标 */}
            {isExpanded ? (
              <>
                <View style={styles.expandedTopLeftRow}>
                  <Pressable
                    onPress={() => onChangeMode('hidden')}
                    accessibilityRole="button"
                    accessibilityLabel="关闭小窗"
                    hitSlop={8}
                    style={styles.expandedIconBtn}
                  >
                    <HideGlyph size={12} color={glyphColor} />
                  </Pressable>
                  <Pressable
                    onPress={openFullscreen}
                    accessibilityRole="button"
                    accessibilityLabel="全屏查看后台屏"
                    hitSlop={8}
                    style={styles.expandedIconBtn}
                  >
                    <FullscreenGlyph size={11} color={glyphColor} />
                  </Pressable>
                  {audioSupported && onToggleAudio ? (
                    <Pressable
                      onPress={onToggleAudio}
                      accessibilityRole="button"
                      accessibilityLabel={audioMuted ? '恢复副屏声音' : '静音副屏'}
                      hitSlop={8}
                      style={styles.expandedIconBtn}
                    >
                      <AudioGlyph muted={audioMuted} size={11} color={glyphColor} />
                    </Pressable>
                  ) : null}
                  <Pressable
                    onPress={onStop}
                    disabled={busy}
                    accessibilityRole="button"
                    accessibilityLabel="停止后台屏"
                    hitSlop={8}
                    style={[styles.expandedIconBtn, busy ? styles.muted : null]}
                  >
                    <StopGlyph size={12} color={tv.colors.danger} />
                  </Pressable>
                </View>

                <Pressable
                  onPress={() => onChangeMode('compact')}
                  accessibilityRole="button"
                  accessibilityLabel="收起小窗"
                  hitSlop={8}
                  style={styles.expandedCollapseBtn}
                >
                  <CloseGlyph size={10} color={glyphColor} stroke={1.7} />
                </Pressable>

                {attention && onOpenAttention ? (
                  <Pressable
                    onPress={onOpenAttention}
                    accessibilityRole="button"
                    accessibilityLabel="查看待处理卡片"
                    hitSlop={6}
                    style={styles.expandedAttentionPill}
                  >
                    <View style={[styles.attentionDotSmall, { backgroundColor: tv.colors.warning }]} />
                    <Text style={styles.expandedAttentionText}>去处理</Text>
                  </Pressable>
                ) : (
                  <View style={styles.expandedZoomRow}>
                    <Pressable
                      onPress={() => setExpandedScale((s) => clampPipScale(s / 1.2))}
                      accessibilityRole="button"
                      accessibilityLabel="缩小小窗"
                      hitSlop={6}
                      style={styles.zoomStepBtn}
                    >
                      <Text style={styles.zoomStepText}>−</Text>
                    </Pressable>
                    <Pressable
                      onPress={() => setExpandedScale((s) => clampPipScale(s * 1.2))}
                      accessibilityRole="button"
                      accessibilityLabel="放大小窗"
                      hitSlop={6}
                      style={styles.zoomStepBtn}
                    >
                      <Text style={styles.zoomStepText}>＋</Text>
                    </Pressable>
                    {Math.abs(expandedScale - 1) > 0.04 ? (
                      <Pressable
                        onPress={() => setExpandedScale(1)}
                        accessibilityRole="button"
                        accessibilityLabel="重置小窗尺寸"
                        hitSlop={6}
                        style={styles.zoomStepBtn}
                      >
                        <Text style={styles.zoomStepText}>↺</Text>
                      </Pressable>
                    ) : null}
                  </View>
                )}
              </>
            ) : null}
          </View>

          {/* 极细状态边缘光：画在玻璃外沿，零侵入画面 */}
          {glowColor ? (
            <Animated.View
              pointerEvents="none"
              style={[
                StyleSheet.absoluteFill,
                {
                  borderRadius: cornerRadius,
                  borderWidth: glow === 'attention' ? 2 : THIN_BORDER,
                  borderColor: glowColor,
                  opacity: glow === 'attention' || glow === 'connecting' ? pulse : 0.92,
                },
              ]}
            />
          ) : null}
        </View>
      </Animated.View>
    </>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  const isDark = Boolean(tv.isDark);
  const isWarm = tv.resolvedMode === 'warm';
  const glassBg = isDark
    ? 'rgba(31, 28, 42, 0.88)'
    : isWarm
      ? 'rgba(252, 249, 248, 0.90)'
      : 'rgba(255, 255, 255, 0.90)';
  const shadowColor = isDark ? '#09070E' : '#2E243B';

  return StyleSheet.create({
    backdropWrap: {
      ...StyleSheet.absoluteFillObject,
      backgroundColor: 'rgba(0, 0, 0, 0.12)',
      zIndex: 24,
    },
    backdropTouch: {
      flex: 1,
    },
    floatingAnchor: {
      position: 'absolute',
      zIndex: 28,
    },
    closedAnchor: {
      position: 'absolute',
      zIndex: 28,
      alignItems: 'flex-end',
    },
    closedCapsule: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
      minHeight: 38,
      paddingHorizontal: 13,
      paddingVertical: 8,
      borderRadius: tv.radius.pill,
      backgroundColor: glassBg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      elevation: 10,
      shadowColor,
      shadowOpacity: isDark ? 0.36 : 0.14,
      shadowRadius: 14,
      shadowOffset: { width: 0, height: 5 },
    },
    closedWarnDot: {
      width: 7,
      height: 7,
      borderRadius: 3.5,
    },
    closedCapsuleText: {
      color: C.text,
      fontSize: tv.type.xs,
      fontWeight: '600',
    },
    attentionHalo: {
      position: 'absolute',
      top: -5,
      left: -5,
    },
    pipGlassShell: {
      backgroundColor: glassBg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      elevation: 16,
      shadowColor,
      shadowOpacity: isDark ? 0.44 : 0.18,
      shadowRadius: 18,
      shadowOffset: { width: 0, height: 8 },
    },
    pipClipSurface: {
      flex: 1,
      overflow: 'hidden',
      backgroundColor: C.bgCard,
    },
    viewportFill: {
      flex: 1,
    },
    viewportImage: {
      width: '100%',
      height: '100%',
    },
    viewportEmpty: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 8,
      gap: 6,
      backgroundColor: C.bgCard,
    },
    viewportEmptyText: {
      color: C.textSecondary,
      fontSize: 10,
      textAlign: 'center',
    },
    expandedTopLeftRow: {
      position: 'absolute',
      top: 7,
      left: 7,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    expandedIconBtn: {
      width: 28,
      height: 28,
      borderRadius: 14,
      backgroundColor: glassBg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      alignItems: 'center',
      justifyContent: 'center',
      elevation: 4,
      shadowColor,
      shadowOpacity: isDark ? 0.3 : 0.12,
      shadowRadius: 6,
      shadowOffset: { width: 0, height: 2 },
    },
    expandedCollapseBtn: {
      position: 'absolute',
      top: 7,
      right: 7,
      width: 28,
      height: 28,
      borderRadius: 14,
      backgroundColor: glassBg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      alignItems: 'center',
      justifyContent: 'center',
      elevation: 4,
      shadowColor,
      shadowOpacity: isDark ? 0.3 : 0.12,
      shadowRadius: 6,
      shadowOffset: { width: 0, height: 2 },
    },
    expandedZoomRow: {
      position: 'absolute',
      bottom: 7,
      right: 7,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
    },
    zoomStepBtn: {
      width: 26,
      height: 26,
      borderRadius: 13,
      backgroundColor: glassBg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      alignItems: 'center',
      justifyContent: 'center',
    },
    zoomStepText: {
      color: C.text,
      fontSize: 12,
      fontWeight: '600',
      includeFontPadding: false,
    },
    expandedAttentionPill: {
      position: 'absolute',
      bottom: 8,
      alignSelf: 'center',
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 12,
      paddingVertical: 5,
      borderRadius: tv.radius.pill,
      backgroundColor: glassBg,
      borderWidth: THIN_BORDER,
      borderColor: C.warning,
    },
    attentionDotSmall: {
      width: 6,
      height: 6,
      borderRadius: 3,
    },
    expandedAttentionText: {
      color: C.warning,
      fontSize: tv.type.xs,
      fontWeight: '700',
    },
    muted: {
      opacity: 0.45,
    },
  });
}
