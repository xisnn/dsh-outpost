/**
 * 聊天界面右上角无边框悬浮副屏小窗（PiP）与主题对齐侧边隐藏栏：
 * - 零外框/零黑边：直接以圆角柔光浮影呈现副屏实时画面，并随副屏实际像素比例贴合；
 * - 极简主题毛玻璃微控件（暖白宣纸瓷感 / 纯白素面 / 暮夜墨紫自适应）；
 * - 隐藏态化为与 Rurea 顶栏视觉一致的贴边书签胶囊（紫藤左折角 + 光晕状态点 + 萤火微金活跃徽标）。
 * - 平时纯聊天完全隐藏；仅当 Agent 按需唤醒副屏或副屏处于活动连接时浮出。
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  Image,
  StyleSheet,
  Text,
  View,
  PanResponder,
} from 'react-native';

import { MotionPressable as Pressable } from './MotionPressable';
import { useTheme } from '../design/theme';
import {
  clampPipAspectRatio,
  framePipAspectRatio,
  nextPipModeOnToggleZoom,
  type AgentPipSizeMode,
  type AgentPipViewModel,
  type PipRect,
  type PipViewport,
  clampPipRect,
  dragPip,
  resizePip,
  defaultPipRect,
} from '../core/agentPip';
import { AgentTouchFeedbackOverlay } from './AgentTouchFeedbackOverlay';
import { useAgentTouchFeedback } from '../core/agentTouchFeedback';
import { pipLight, softenEdge, springProgress, springRect } from '../core/pipPhysics';
import { useMotionPreference } from '../design/motion';
import { haptic } from '../design/haptics';

export interface AgentFloatingPipProps {
  model: AgentPipViewModel;
  frame: string | null;
  busy?: boolean;
  attention?: 'approval' | 'handoff' | null;
  onOpenAttention?: () => void;
  onChangeMode: (nextMode: AgentPipSizeMode) => void;
  onOpenSettings: () => void;
  onStop: () => void;
  viewport?: PipViewport;
  rect?: PipRect | null;
  onChangeRect?: (rect: PipRect) => void;
}

function CloseGlyph({
  size,
  color,
  stroke = 1.6,
}: {
  size: number;
  color: string;
  stroke?: number;
}) {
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

function ZoomGlyph({
  expanded,
  size,
  color,
}: {
  expanded: boolean;
  size: number;
  color: string;
}) {
  const stroke = 1.6;
  if (expanded) {
    // 缩小：向内聚拢的对角折角（四角留出清晰间距，避免中心粘连成十字）
    const arm = 4.5;
    return (
      <View style={{ width: size, height: size }}>
        <View
          style={{
            position: 'absolute',
            top: 0,
            right: 0,
            width: arm,
            height: arm,
            borderBottomWidth: stroke,
            borderLeftWidth: stroke,
            borderColor: color,
            borderBottomLeftRadius: 1,
          }}
        />
        <View
          style={{
            position: 'absolute',
            bottom: 0,
            left: 0,
            width: arm,
            height: arm,
            borderTopWidth: stroke,
            borderRightWidth: stroke,
            borderColor: color,
            borderTopRightRadius: 1,
          }}
        />
      </View>
    );
  }
  const arm = Math.max(3.5, Math.round(size * 0.42));
  // 放大：向外展开的对角折角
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
          borderTopRightRadius: 1,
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
          borderBottomLeftRadius: 1,
        }}
      />
    </View>
  );
}

function HideGlyph({ width, color }: { width: number; color: string }) {
  return (
    <View
      style={{
        width,
        height: 1.8,
        borderRadius: 0.9,
        backgroundColor: color,
      }}
    />
  );
}

function ChevronLeftGlyph({ size, color }: { size: number; color: string }) {
  return (
    <View
      style={{
        width: size,
        height: size,
        marginLeft: 2,
        borderTopWidth: 1.7,
        borderLeftWidth: 1.7,
        borderColor: color,
        transform: [{ rotate: '-45deg' }],
      }}
    />
  );
}

export function AgentFloatingPip({
  model,
  frame,
  busy = false,
  attention, onOpenAttention,
  onChangeMode,
  onOpenSettings,
  onStop,
  viewport,
  rect: savedRect,
  onChangeRect,
}: AgentFloatingPipProps) {
  const tv = useTheme();
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const [frameAspect, setFrameAspect] = useState<number | null>(null);
  const touchEvents = useAgentTouchFeedback(model.displayId);
  const dragX = useRef(new Animated.Value(0)).current;
  const dragY = useRef(new Animated.Value(0)).current;
  const dragOpacity = useRef(new Animated.Value(1)).current;
  const dragAnim = useRef<Animated.CompositeAnimation | null>(null);
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const gesture = useRef({ active: false, moved: false, startX: 0, startY: 0, corner: 'topRight' as 'bottomLeft' | 'topRight', rect: savedRect ?? { x: 0, y: 0, width: 0, height: 0 } });
  const bounds = viewport ?? { width: 390, height: 844, top: 0, bottom: 100 };
  const liveDimensions = {
    ...model.dimensions,
    viewportHeight: Math.round(model.dimensions.cardWidth * (frameAspect ?? clampPipAspectRatio())),
  };
  const target = savedRect && savedRect.width > 0 ? clampPipRect({ ...savedRect, height: frameAspect ? savedRect.width * frameAspect : savedRect.height }, bounds) : defaultPipRect(liveDimensions, bounds);
  const [transient, setTransient] = useState<PipRect | null>(null);
  const rect = transient ?? target;
  const baseRect = useRef(rect);
  baseRect.current = rect;
  const displayed = useRef(rect);
  displayed.current = rect;
  const present = (value: PipRect) => { displayed.current = value; setTransient(value); };
  const reduce = useMotionPreference();
  const raf = useRef<number | null>(null);
  const interrupt = () => {
    if (raf.current !== null) cancelAnimationFrame(raf.current);
    raf.current = null;
    dragAnim.current?.stop();
    dragAnim.current = null;
  };
  const latest = useRef({ bounds, frameAspect, onChangeRect, onChangeMode, mode: model.mode, reduce });
  latest.current = { bounds, frameAspect, onChangeRect, onChangeMode, mode: model.mode, reduce };
  const settle = (destination: PipRect) => {
    interrupt();
    latest.current.onChangeRect?.(destination);
    if (latest.current.reduce) {
      dragX.setValue(0);
      dragY.setValue(0);
      dragOpacity.setValue(1);
      setTransient(null);
      return;
    }
    const from = displayed.current;
    present(from);
    const start = performance.now();
    const tick = () => {
      const seconds = (performance.now() - start) / 1000;
      if (springProgress(seconds) >= 0.999) { raf.current = null; setTransient(null); return; }
      present(springRect(from, destination, seconds));
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
  };
  const settleDrag = (destination: PipRect) => {
    interrupt();
    displayed.current = destination;
    if (latest.current.reduce || typeof Animated.spring !== 'function') {
      dragX.setValue(0);
      dragY.setValue(0);
      dragOpacity.setValue(1);
      latest.current.onChangeRect?.(destination);
      return;
    }
    const origin = baseRect.current;
    const anim = Animated.parallel([
      Animated.spring(dragX, { toValue: destination.x - origin.x, stiffness: 360, damping: 32, mass: 0.85, overshootClamping: true, useNativeDriver: true }),
      Animated.spring(dragY, { toValue: destination.y - origin.y, stiffness: 360, damping: 32, mass: 0.85, overshootClamping: true, useNativeDriver: true }),
      Animated.timing(dragOpacity, { toValue: 1, duration: 130, useNativeDriver: true }),
    ]);
    dragAnim.current = anim;
    anim.start(({ finished }) => {
      if (!finished) return;
      dragAnim.current = null;
      dragX.setValue(0);
      dragY.setValue(0);
      latest.current.onChangeRect?.(destination);
    });
  };
  const zoom = () => {
    const next = nextPipModeOnToggleZoom(latest.current.mode);
    const current = displayed.current;
    if (current.width > 0) {
      const width = next === 'expanded' ? 232 : 118;
      settle(clampPipRect({ ...current, width, height: width * current.height / current.width }, latest.current.bounds));
    }
    latest.current.onChangeMode(next);
  };
  useEffect(() => {
    interrupt();
    dragX.setValue(0);
    dragY.setValue(0);
    dragOpacity.setValue(1);
    setTransient(null);
    return () => { interrupt(); if (longPressTimer.current) clearTimeout(longPressTimer.current); };
  }, [reduce, model.visible, bounds.width, bounds.height, frameAspect, dragX, dragY, dragOpacity]);
  const light = pipLight(model.isAgentOperating, attention === 'approval', attention === 'handoff');
  const pulse = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (reduce || light !== 'attention' || !model.visible) { pulse.setValue(1); return; }
    const breathe = Animated.loop(Animated.sequence([0.42, 1].map(toValue => Animated.timing(pulse, { toValue, duration: 900, useNativeDriver: true, isInteraction: false }))));
    breathe.start();
    return () => breathe.stop();
  }, [light, model.visible, pulse, reduce]);
  const movePan = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderGrant: event => {
      interrupt();
      gesture.current.active = false;
      gesture.current.moved = false;
      const startX = event.nativeEvent.pageX;
      const startY = event.nativeEvent.pageY;
      longPressTimer.current = setTimeout(() => {
        gesture.current = { active: true, moved: false, startX, startY, corner: 'topRight', rect: displayed.current };
        dragOpacity.setValue(0.92);
        haptic('longPress');
      }, 220);
    },
    onPanResponderMove: event => {
      if (!gesture.current.active) return;
      gesture.current.moved = true;
      const current = gesture.current;
      const dx = event.nativeEvent.pageX - current.startX;
      const dy = event.nativeEvent.pageY - current.startY;
      const edge = dragPip(current.rect, dx, dy, latest.current.bounds);
      const nextRect = latest.current.reduce
        ? edge
        : { ...edge, x: softenEdge(current.rect.x + dx, edge.x), y: softenEdge(current.rect.y + dy, edge.y) };
      displayed.current = nextRect;
      dragX.setValue(nextRect.x - baseRect.current.x);
      dragY.setValue(nextRect.y - baseRect.current.y);
    },
    onPanResponderRelease: () => {
      const wasMoving = gesture.current.active;
      if (longPressTimer.current) clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
      gesture.current.active = false;
      if (wasMoving) settleDrag(clampPipRect(displayed.current, latest.current.bounds));
      else if (!gesture.current.moved) zoom();
    },
    onPanResponderTerminate: () => {
      if (longPressTimer.current) clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
      const wasMoving = gesture.current.active;
      gesture.current.active = false;
      if (wasMoving) settleDrag(clampPipRect(displayed.current, latest.current.bounds));
      else dragOpacity.setValue(1);
    },
  })).current;
  const createResizePan = (corner: 'bottomLeft' | 'topRight') => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderGrant: event => {
      interrupt();
      gesture.current = { active: true, moved: false, startX: event.nativeEvent.pageX, startY: event.nativeEvent.pageY, corner, rect: displayed.current };
    },
    onPanResponderMove: event => {
      const current = gesture.current;
      const result = resizePip(current.rect, current.corner, event.nativeEvent.pageX - current.startX, event.nativeEvent.pageY - current.startY,
        latest.current.frameAspect ?? current.rect.height / current.rect.width, latest.current.bounds);
      present(result.rect);
      if (result.limited && !gesture.current.moved) haptic('tick');
      gesture.current.moved = result.limited;
    },
    onPanResponderRelease: () => { gesture.current.active = false; settle(displayed.current); },
    onPanResponderTerminate: () => { gesture.current.active = false; settle(displayed.current); },
  });
  const resizePans = useRef({ bottomLeft: createResizePan('bottomLeft'), topRight: createResizePan('topRight') }).current;

  if (!model.visible) {
    return null;
  }

  const dotColor = light === 'attention' ? tv.colors.warning : model.connecting
    ? tv.colors.warning
    : model.isAgentOperating
      ? tv.colors.brand
      : tv.colors.success;

  const dotHaloColor = light === 'attention' ? tv.colors.warningWash : model.connecting
    ? tv.colors.warningWash
    : model.isAgentOperating
      ? tv.colors.goldWash
      : tv.colors.successWash;

  const glyphColor = tv.colors.text;

  // 1. 隐藏态：与 Rurea 主题同源的右侧贴边书签胶囊（宣纸瓷白 / 暮夜墨紫自适应）
  if (model.mode === 'hidden') {
    return (
      <View style={styles.floatingAnchorHidden} pointerEvents="box-none">
        <Pressable
          onPress={() => attention ? onOpenAttention?.() : onChangeMode('compact')}
          accessibilityRole="button"
          accessibilityLabel={attention ? '等你处理，查看待办' : '展开副屏悬浮窗'}
          style={[
            styles.hiddenEdgeTab,
            light !== 'idle' && { borderColor: dotColor },
          ]}
        >
          <ChevronLeftGlyph size={6.5} color={tv.colors.brand} />
          <View style={[styles.statusHalo, { backgroundColor: dotHaloColor }]}>
            <Animated.View style={[styles.statusDot, { backgroundColor: dotColor, opacity: pulse }]} />
          </View>
          <Text style={styles.hiddenTabTitle} numberOfLines={1}>
            {attention ? '等你处理' : model.connected ? '副屏' : '启动中'}
          </Text>
          {!attention && model.isAgentOperating ? (
            <View style={styles.hiddenTabLivePill}>
              <Text style={styles.hiddenTabLive}>工作中</Text>
            </View>
          ) : null}
        </Pressable>
      </View>
    );
  }

  const isExpanded = model.mode === 'expanded';
  const cornerRadius = isExpanded ? 22 : 18;
  const inset = isExpanded ? 10 : 7;
  return (
    <>
    {isExpanded && <Pressable accessibilityRole="button" accessibilityLabel="收起放大预览" onPress={zoom} style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(0,0,0,0.12)', zIndex: 9 }]} />}
    <Animated.View
      style={[
        styles.floatingAnchor,
        {
          top: rect.y,
          left: rect.x,
          right: undefined,
          opacity: dragOpacity,
          transform: [{ translateX: dragX }, { translateY: dragY }],
        },
      ]}
      pointerEvents="box-none"
    >
      {/* 外层纯粹负责圆角柔和浮影（零padding、零外框线） */}
      <View
        style={[
          styles.pipShadowWrap,
          {
            width: rect.width,
            height: rect.height,
            borderRadius: cornerRadius,
          },
        ]}
      >
        {/* 内层无边框圆角裁切视口：画面全铺 edge-to-edge */}
        <View
          style={[
            styles.pipClipSurface,
            { borderRadius: cornerRadius },
          ]}
        >
          <View {...movePan.panHandlers} style={styles.viewportFill} accessibilityRole="button"
            accessibilityLabel={isExpanded ? '点击缩小副屏画面，长按拖动' : '点击放大副屏画面，长按拖动'}>
            {frame ? (
              <Image
                source={{ uri: `data:image/png;base64,${frame}` }}
                style={[styles.viewportImage, { borderRadius: cornerRadius }]}
                resizeMode="contain"
                accessibilityLabel="后台副屏实时预览"
                onLoad={(event) => {
                  const src = event?.nativeEvent?.source;
                  if (src && src.width > 0 && src.height > 0) {
                    const nextRatio = framePipAspectRatio(src.width, src.height);
                    setFrameAspect((prev) => (prev === nextRatio ? prev : nextRatio));
                    if (!savedRect && onChangeRect) onChangeRect(defaultPipRect({ ...model.dimensions, viewportHeight: model.dimensions.cardWidth * nextRatio }, bounds));
                  }
                }}
              />
            ) : (
              <View style={styles.viewportEmpty}>
                <ActivityIndicator size="small" color={tv.colors.brand} />
                <Text style={styles.viewportEmptyText}>
                  {model.connecting ? '正在唤醒副屏…' : '同步画面中…'}
                </Text>
              </View>
            )}
          <AgentTouchFeedbackOverlay events={touchEvents} width={rect.width} height={rect.height} />
          </View>

          {light !== 'idle' && <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderWidth: 2, borderColor: dotColor, opacity: pulse, borderRadius: cornerRadius }]} />}
          {/* 放大态顶部居中的紫藤微调握持条 */}
          {isExpanded ? <View style={styles.topGrabber} pointerEvents="none" /> : null}

          {/* 左上角主题自适应半透明关闭小圆钮 */}
          <Pressable
            onPress={onStop}
            disabled={busy}
            accessibilityRole="button"
            accessibilityLabel="关闭并释放副屏"
            hitSlop={6}
            style={[
              styles.cornerCloseBtn,
              {
                top: inset,
                left: inset,
                width: isExpanded ? 28 : 22,
                height: isExpanded ? 28 : 22,
              },
              busy ? styles.muted : null,
            ]}
          >
            <CloseGlyph
              size={isExpanded ? 10 : 8}
              color={glyphColor}
              stroke={isExpanded ? 1.7 : 1.5}
            />
          </Pressable>

          {/* 右上角主题自适应毛玻璃微胶囊：放大/缩小 + 收起隐藏 */}
          <View
            style={[
              styles.cornerGlassCapsule,
              {
                top: inset,
                right: inset + 30,
                paddingHorizontal: isExpanded ? 4 : 3,
                paddingVertical: isExpanded ? 3 : 2,
                gap: isExpanded ? 4 : 2,
              },
            ]}
          >
            <Pressable
              onPress={() => onChangeMode('hidden')}
              accessibilityRole="button"
              accessibilityLabel="隐藏副屏小窗"
              hitSlop={6}
              style={[
                styles.capsuleIconBtn,
                {
                  width: isExpanded ? 24 : 20,
                  height: isExpanded ? 22 : 18,
                },
              ]}
            >
              <HideGlyph width={isExpanded ? 10 : 8} color={glyphColor} />
            </Pressable>
          </View>
          <View accessibilityLabel="左下角缩放副屏" {...resizePans.bottomLeft.panHandlers} hitSlop={12} style={[styles.resizeHandle, { left: -4, bottom: -4, borderLeftWidth: 2, borderBottomWidth: 2 }]} />
          <View accessibilityLabel="右上角缩放副屏" {...resizePans.topRight.panHandlers} hitSlop={12} style={[styles.resizeHandle, { right: -4, top: -4, borderRightWidth: 2, borderTopWidth: 2 }]} />

          {/* 左下角：仅 Agent 操作副屏时显示半透明状态微胶囊，平时 100% 干净无字 */}
          {!attention && model.isAgentOperating ? (
            <View
              pointerEvents="none"
              style={[styles.liveBadge, { bottom: inset, left: inset }]}
            >
              <View style={[styles.liveBadgeDot, { backgroundColor: dotColor }]} />
              <Text style={styles.liveBadgeText} numberOfLines={1}>
                Agent 操作中
              </Text>
            </View>
          ) : null}

          {/* 右下角：仅放大态显示轻巧主题设置胶囊，保持小窗纯净无文字 */}
          {isExpanded ? (
            <Pressable
              onPress={onOpenSettings}
              accessibilityRole="button"
              accessibilityLabel="进入副屏详细设置"
              hitSlop={6}
              style={styles.expandedSettingsPill}
            >
              <View style={[styles.settingsDot, { backgroundColor: dotColor }]} />
              <Text style={styles.expandedSettingsText} numberOfLines={1}>
                {model.title} · 设置
              </Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    </Animated.View>
    </>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  const isDark = Boolean(tv.isDark || C.bg === '#131118');
  const isWarm = tv.resolvedMode === 'warm' || C.bg === '#FAF6F5';
  const glassBg = isDark
    ? 'rgba(31, 28, 42, 0.84)'
    : isWarm
      ? 'rgba(252, 249, 248, 0.88)'
      : 'rgba(255, 255, 255, 0.88)';
  const glassActiveBg = isDark
    ? 'rgba(31, 28, 42, 0.90)'
    : isWarm
      ? 'rgba(252, 249, 248, 0.94)'
      : 'rgba(255, 255, 255, 0.94)';
  const shadowColor = isDark ? '#0B0912' : '#2E243B';

  return StyleSheet.create({
    floatingAnchor: {
      position: 'absolute',
      top: 10,
      right: 12,
      zIndex: 28,
      alignItems: 'flex-end',
    },
    floatingAnchorHidden: {
      position: 'absolute',
      top: 14,
      right: 0,
      zIndex: 28,
      alignItems: 'flex-end',
    },
    hiddenEdgeTab: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      minHeight: 36,
      paddingLeft: 11,
      paddingRight: 12,
      paddingVertical: 6,
      borderTopLeftRadius: tv.radius.pill,
      borderBottomLeftRadius: tv.radius.pill,
      borderTopRightRadius: 0,
      borderBottomRightRadius: 0,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderLeftWidth: StyleSheet.hairlineWidth,
      borderRightWidth: 0,
      borderColor: C.bubbleUserBorder,
      backgroundColor: C.surfaceElevated,
      elevation: 8,
      shadowColor,
      shadowOpacity: isDark ? 0.34 : 0.12,
      shadowRadius: 12,
      shadowOffset: { width: -2, height: 4 },
    },
    statusHalo: {
      width: 14,
      height: 14,
      borderRadius: 7,
      alignItems: 'center',
      justifyContent: 'center',
    },
    statusDot: {
      width: 6,
      height: 6,
      borderRadius: 3,
    },
    hiddenTabTitle: {
      color: C.text,
      fontSize: tv.type.xs,
      fontWeight: '600',
    },
    hiddenTabLivePill: {
      paddingHorizontal: 6,
      paddingVertical: 1.5,
      borderRadius: tv.radius.pill,
      backgroundColor: C.goldWash,
    },
    hiddenTabLive: {
      color: C.gold,
      fontSize: tv.type.micro - 0.5,
      fontWeight: '700',
    },
    hiddenEdgeAccentBar: {
      width: 2.5,
      height: 13,
      borderRadius: 1.25,
      marginLeft: 1,
      opacity: 0.72,
    },
    pipShadowWrap: {
      padding: 0,
      borderWidth: 0,
      backgroundColor: C.surfaceElevated,
      elevation: 16,
      shadowColor,
      shadowOpacity: isDark ? 0.42 : 0.18,
      shadowRadius: 18,
      shadowOffset: { width: 0, height: 8 },
    },
    pipClipSurface: {
      flex: 1,
      overflow: 'hidden',
      backgroundColor: C.bgCard,
      borderWidth: 0,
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
      paddingHorizontal: 10,
      gap: 6,
      backgroundColor: C.bgCard,
    },
    viewportEmptyText: {
      color: C.textSecondary,
      fontSize: 10,
      textAlign: 'center',
    },
    topGrabber: {
      position: 'absolute',
      top: 6,
      alignSelf: 'center',
      width: 28,
      height: 3,
      borderRadius: 1.5,
      backgroundColor: C.accentDim,
    },
    resizeHandle: {
      position: 'absolute', width: 24, height: 24, borderColor: tv.colors.brand,
      borderRadius: 8, backgroundColor: 'transparent', zIndex: 40,
    },
    cornerCloseBtn: {
      position: 'absolute',
      borderRadius: tv.radius.pill,
      backgroundColor: glassBg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.bubbleUserBorder,
      alignItems: 'center',
      justifyContent: 'center',
    },
    cornerGlassCapsule: {
      position: 'absolute',
      flexDirection: 'row',
      alignItems: 'center',
      borderRadius: tv.radius.pill,
      backgroundColor: glassBg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.bubbleUserBorder,
    },
    capsuleIconBtn: {
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: tv.radius.pill,
    },
    capsuleDivider: {
      width: StyleSheet.hairlineWidth,
      height: 10,
      backgroundColor: C.borderStrong,
    },
    liveBadge: {
      position: 'absolute',
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingHorizontal: 8,
      paddingVertical: 3.5,
      borderRadius: tv.radius.pill,
      backgroundColor: glassActiveBg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.bubbleUserBorder,
    },
    liveBadgeDot: {
      width: 5.5,
      height: 5.5,
      borderRadius: 2.75,
    },
    liveBadgeText: {
      color: C.text,
      fontSize: 9.5,
      fontWeight: '600',
    },
    expandedSettingsPill: {
      position: 'absolute',
      bottom: 10,
      right: 10,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      paddingHorizontal: 10,
      paddingVertical: 4.5,
      borderRadius: tv.radius.pill,
      backgroundColor: glassActiveBg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.bubbleUserBorder,
    },
    settingsDot: {
      width: 6,
      height: 6,
      borderRadius: 3,
    },
    expandedSettingsText: {
      color: C.text,
      fontSize: 10.5,
      fontWeight: '600',
    },
    muted: {
      opacity: 0.45,
    },
  });
}
