/**
 * 后台副屏全屏实时查看与安全可控直接交互弹窗：
 * - 默认「缩放查看」模式：1–6× 双指捏合无级缩放 + 单指平移看清边角小字 + 双击复位 1×，
 *   同时提供无障碍友好的离散倍率按钮（− / 1× / ＋）；
 * - 可选「直接操控」模式（仅当后台虚拟屏已连接可用时开放）：
 *   画面按 1× 精准适配并换算真实归一化坐标，将轻点、滑动与「返回」键安全注入至后台虚拟屏；
 *   底层由 BackgroundDirectInputPolicy + Android 虚拟屏双层硬拒兜底，支付/银行/密码框页面即时拦截并提示。
 * - 全主题自适应与 Reduce Motion 对齐，零系统原生弹窗与原生开关。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  Modal,
  PanResponder,
  Platform,
  StatusBar,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { MotionPressable as Pressable } from './MotionPressable';
import { AgentTouchFeedbackOverlay } from './AgentTouchFeedbackOverlay';
import { StableFrameImage } from './StableFrameImage';
import { agentClient, type BackgroundDirectInputResult } from '../core/agent';
import { useAgentTouchFeedback } from '../core/agentTouchFeedback';
import {
  SCREEN_ZOOM_MAX,
  SCREEN_ZOOM_MIN,
  clampScreenPan,
  clampScreenZoom,
  mapPreviewPointToNormalized,
  pinchDistance,
  stepScreenZoom,
} from '../core/pipPhysics';
import { haptic } from '../design/haptics';
import { useTheme } from '../design/theme';

export interface BackgroundScreenFullscreenModalProps {
  visible: boolean;
  connected: boolean;
  displayId: number;
  frame: string | null;
  foregroundLabel?: string | null;
  onClose: () => void;
}

type FullscreenInteractionMode = 'zoom' | 'control';

const DOUBLE_TAP_WINDOW_MS = 280;
const CONTROL_TOUCH_SLOP = 10;

export function BackgroundScreenFullscreenModal({
  visible,
  connected,
  displayId,
  frame,
  foregroundLabel,
  onClose,
}: BackgroundScreenFullscreenModalProps) {
  const tv = useTheme();
  const topInset = Platform.OS === 'android' ? Math.max(StatusBar.currentHeight ?? 24, 12) : 44;
  const bottomInset = 18;
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const touchEvents = useAgentTouchFeedback(displayId);

  const [mode, setMode] = useState<FullscreenInteractionMode>('zoom');
  const [zoomScale, setZoomScale] = useState(1);
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });
  const [frameSize, setFrameSize] = useState({ width: 0, height: 0 });
  const [controlBusy, setControlBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const scaleAnim = useRef(new Animated.Value(1)).current;
  const panX = useRef(new Animated.Value(0)).current;
  const panY = useRef(new Animated.Value(0)).current;
  const feedbackTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const zoomState = useRef({
    scale: 1,
    offsetX: 0,
    offsetY: 0,
    pinching: false,
    pinchStartDist: 0,
    pinchStartScale: 1,
    panStartX: 0,
    panStartY: 0,
    lastTapAt: 0,
    moved: false,
  });

  const controlGesture = useRef({
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    startAt: 0,
    displayId: -1,
    moved: false,
    multiTouch: false,
  });

  const showFeedback = useCallback((ok: boolean, text: string) => {
    if (feedbackTimer.current) clearTimeout(feedbackTimer.current);
    setFeedback({ ok, text });
    feedbackTimer.current = setTimeout(() => setFeedback(null), ok ? 1800 : 3600);
  }, []);

  const resetZoom = useCallback(() => {
    zoomState.current.scale = 1;
    zoomState.current.offsetX = 0;
    zoomState.current.offsetY = 0;
    scaleAnim.setValue(1);
    panX.setValue(0);
    panY.setValue(0);
    setZoomScale(1);
  }, [panX, panY, scaleAnim]);

  const applyZoom = useCallback(
    (nextScaleRaw: number, nextOffsetX = zoomState.current.offsetX, nextOffsetY = zoomState.current.offsetY) => {
      const nextScale = clampScreenZoom(nextScaleRaw);
      const clampedPan = clampScreenPan(nextOffsetX, nextOffsetY, nextScale, stageSize.width, stageSize.height);
      zoomState.current.scale = nextScale;
      zoomState.current.offsetX = clampedPan.x;
      zoomState.current.offsetY = clampedPan.y;
      scaleAnim.setValue(nextScale);
      panX.setValue(clampedPan.x);
      panY.setValue(clampedPan.y);
      setZoomScale(nextScale);
    },
    [panX, panY, scaleAnim, stageSize.height, stageSize.width],
  );

  useEffect(() => {
    if (!visible) {
      resetZoom();
      setMode('zoom');
      setFeedback(null);
      return;
    }
    return () => {
      if (feedbackTimer.current) clearTimeout(feedbackTimer.current);
    };
  }, [visible, resetZoom]);

  useEffect(() => {
    if ((!connected || !frame) && mode === 'control') {
      setMode('zoom');
    }
  }, [connected, frame, mode]);

  const performControl = useCallback(
    async (action: () => Promise<BackgroundDirectInputResult>) => {
      if (controlBusy || !frame || !connected || displayId <= 0) return;
      setControlBusy(true);
      try {
        const result = await action();
        if (result.ok) {
          haptic('tick');
          showFeedback(true, result.message || '已发送操作');
        } else {
          showFeedback(false, result.message || '当前页面不支持直接操控');
        }
      } catch (failure) {
        showFeedback(false, String((failure as Error)?.message ?? failure));
      } finally {
        setControlBusy(false);
      }
    },
    [connected, controlBusy, displayId, frame, showFeedback],
  );

  const latestRef = useRef({
    mode,
    stageSize,
    frameSize,
    displayId,
    frame,
    connected,
    controlBusy,
    applyZoom,
    resetZoom,
    performControl,
    showFeedback,
  });
  latestRef.current = {
    mode,
    stageSize,
    frameSize,
    displayId,
    frame,
    connected,
    controlBusy,
    applyZoom,
    resetZoom,
    performControl,
    showFeedback,
  };

  const stagePan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (evt) => {
        const cur = latestRef.current;
        const touches = evt.nativeEvent.touches;
        if (cur.mode === 'control') {
          controlGesture.current = {
            startX: evt.nativeEvent.locationX,
            startY: evt.nativeEvent.locationY,
            lastX: evt.nativeEvent.locationX,
            lastY: evt.nativeEvent.locationY,
            startAt: Date.now(),
            displayId: cur.displayId,
            moved: false,
            multiTouch: Boolean(touches && touches.length > 1),
          };
          return;
        }
        zoomState.current.pinching = false;
        zoomState.current.moved = false;
        zoomState.current.panStartX = zoomState.current.offsetX;
        zoomState.current.panStartY = zoomState.current.offsetY;
        if (touches && touches.length >= 2) {
          zoomState.current.pinching = true;
          zoomState.current.pinchStartDist = Math.max(pinchDistance(touches[0], touches[1]), 1);
          zoomState.current.pinchStartScale = zoomState.current.scale;
        }
      },
      onPanResponderMove: (evt, g) => {
        const cur = latestRef.current;
        const touches = evt.nativeEvent.touches;

        if (cur.mode === 'control') {
          if (touches && touches.length > 1) {
            controlGesture.current.multiTouch = true;
            return;
          }
          controlGesture.current.lastX = evt.nativeEvent.locationX;
          controlGesture.current.lastY = evt.nativeEvent.locationY;
          if (Math.hypot(g.dx, g.dy) > CONTROL_TOUCH_SLOP) {
            controlGesture.current.moved = true;
          }
          return;
        }

        if (touches && touches.length >= 2) {
          const dist = pinchDistance(touches[0], touches[1]);
          if (!zoomState.current.pinching) {
            zoomState.current.pinching = true;
            zoomState.current.pinchStartDist = Math.max(dist, 1);
            zoomState.current.pinchStartScale = zoomState.current.scale;
          }
          const nextScale = clampScreenZoom(
            zoomState.current.pinchStartScale * (dist / Math.max(zoomState.current.pinchStartDist, 1)),
          );
          const clampedPan = clampScreenPan(
            zoomState.current.offsetX,
            zoomState.current.offsetY,
            nextScale,
            cur.stageSize.width,
            cur.stageSize.height,
          );
          zoomState.current.scale = nextScale;
          zoomState.current.offsetX = clampedPan.x;
          zoomState.current.offsetY = clampedPan.y;
          zoomState.current.moved = true;
          scaleAnim.setValue(nextScale);
          panX.setValue(clampedPan.x);
          panY.setValue(clampedPan.y);
          return;
        }

        if (zoomState.current.pinching) return;

        if (Math.hypot(g.dx, g.dy) > 4) {
          zoomState.current.moved = true;
        }
        if (zoomState.current.scale > 1.001) {
          const clamped = clampScreenPan(
            zoomState.current.panStartX + g.dx,
            zoomState.current.panStartY + g.dy,
            zoomState.current.scale,
            cur.stageSize.width,
            cur.stageSize.height,
          );
          zoomState.current.offsetX = clamped.x;
          zoomState.current.offsetY = clamped.y;
          panX.setValue(clamped.x);
          panY.setValue(clamped.y);
        }
      },
      onPanResponderRelease: () => {
        const cur = latestRef.current;

        if (cur.mode === 'control') {
          const cg = controlGesture.current;
          if (cg.multiTouch || cur.controlBusy || !cur.connected || !cur.frame || cg.displayId !== cur.displayId) return;
          const startNorm = mapPreviewPointToNormalized(
            cg.startX,
            cg.startY,
            cur.stageSize.width,
            cur.stageSize.height,
            cur.frameSize.width,
            cur.frameSize.height,
          );
          if (!startNorm) return;
          if (!cg.moved) {
            void cur.performControl(() => agentClient.backgroundInjectTap(startNorm.x, startNorm.y, cg.displayId));
            return;
          }
          const endNorm = mapPreviewPointToNormalized(
            cg.lastX,
            cg.lastY,
            cur.stageSize.width,
            cur.stageSize.height,
            cur.frameSize.width,
            cur.frameSize.height,
          );
          if (!endNorm) return;
          const elapsed = Math.max(250, Math.min(1500, Date.now() - cg.startAt));
          void cur.performControl(() =>
            agentClient.backgroundInjectSwipe(startNorm.x, startNorm.y, endNorm.x, endNorm.y, elapsed, cg.displayId),
          );
          return;
        }

        const wasPinching = zoomState.current.pinching;
        zoomState.current.pinching = false;
        setZoomScale(zoomState.current.scale);

        if (!wasPinching && !zoomState.current.moved) {
          const now = Date.now();
          if (now - zoomState.current.lastTapAt <= DOUBLE_TAP_WINDOW_MS) {
            zoomState.current.lastTapAt = 0;
            haptic('tick');
            cur.resetZoom();
          } else {
            zoomState.current.lastTapAt = now;
          }
        }
      },
      onPanResponderTerminate: () => {
        zoomState.current.pinching = false;
      },
    }),
  ).current;

  if (!visible) return null;

  const canDirectControl = connected && displayId > 0 && Boolean(frame);
  const scaleLabel = `${zoomScale.toFixed(zoomScale >= 1.95 ? 1 : 1)}×`;

  const switchMode = (next: FullscreenInteractionMode) => {
    if (next === 'control' && !canDirectControl) return;
    haptic('tick');
    resetZoom();
    setMode(next);
    setFeedback(null);
  };

  return (
    <Modal
      visible={visible}
      transparent={false}
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View style={[styles.root, { paddingTop: topInset, paddingBottom: bottomInset }]}>
        {/* 顶栏：关闭、当前应用名、查看缩放 / 直接操控切换 */}
        <View style={styles.topBar}>
          <Pressable
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel="关闭全屏查看"
            hitSlop={8}
            style={styles.closeBtn}
          >
            <Text style={styles.closeBtnText}>✕</Text>
          </Pressable>

          <View style={styles.titleWrap}>
            <Text style={styles.titleText} numberOfLines={1}>
              {foregroundLabel ? `后台屏 · ${foregroundLabel}` : '后台屏实时查看'}
            </Text>
            <Text style={styles.subtitleText} numberOfLines={1}>
              {mode === 'control'
                ? '直接操控中 · 轻点或滑动操作后台屏'
                : '双指捏合 1–6× 缩放 · 双击复位 1×'}
            </Text>
          </View>

          <View style={styles.modeSwitch}>
            <Pressable
              onPress={() => switchMode('zoom')}
              accessibilityRole="button"
              accessibilityLabel="切换到缩放查看模式"
              style={[styles.modeChip, mode === 'zoom' ? styles.modeChipActive : null]}
            >
              <Text style={[styles.modeChipText, mode === 'zoom' ? styles.modeChipTextActive : null]}>
                缩放
              </Text>
            </Pressable>
            <Pressable
              onPress={() => switchMode('control')}
              disabled={!canDirectControl}
              accessibilityRole="button"
              accessibilityLabel="切换到直接操控模式"
              style={[
                styles.modeChip,
                mode === 'control' ? styles.modeChipActive : null,
                !canDirectControl ? styles.muted : null,
              ]}
            >
              <Text style={[styles.modeChipText, mode === 'control' ? styles.modeChipTextActive : null]}>
                操控
              </Text>
            </Pressable>
          </View>
        </View>

        {/* 主画布：1–6× 捏合缩放/平移 或 1× 直接点击/滑动注入 */}
        <View
          style={styles.stage}
          onLayout={({ nativeEvent: { layout } }) =>
            setStageSize((prev) =>
              prev.width === layout.width && prev.height === layout.height
                ? prev
                : { width: layout.width, height: layout.height },
            )
          }
          {...stagePan.panHandlers}
        >
          {frame ? (
            <Animated.View
              pointerEvents="none"
              style={[
                styles.frameLayer,
                {
                  transform: [
                    { translateX: panX },
                    { translateY: panY },
                    { scale: scaleAnim },
                  ],
                },
              ]}
            >
              <StableFrameImage
                frame={frame}
                style={styles.frameImage}
                resizeMode="contain"
                accessibilityLabel="后台副屏全屏实时画面"
                onLoad={(event) => {
                  const src = event?.nativeEvent?.source;
                  if (src && src.width > 0 && src.height > 0) {
                    setFrameSize((prev) =>
                      prev.width === src.width && prev.height === src.height
                        ? prev
                        : { width: src.width, height: src.height },
                    );
                  }
                }}
              />
              <AgentTouchFeedbackOverlay
                events={touchEvents}
                width={stageSize.width}
                height={stageSize.height}
              />
            </Animated.View>
          ) : (
            <View style={styles.emptyStage}>
              <ActivityIndicator color={tv.colors.brand} />
              <Text style={styles.emptyStageText}>
                {connected ? '正在同步后台屏画面…' : '后台副屏未连接'}
              </Text>
            </View>
          )}
        </View>

        {/* 安全提示或操控回执条 */}
        {feedback ? (
          <View
            accessibilityLiveRegion="polite"
            style={[
              styles.feedbackBanner,
              feedback.ok ? styles.feedbackOk : styles.feedbackWarn,
            ]}
          >
            <Text style={[styles.feedbackText, feedback.ok ? styles.feedbackOkText : styles.feedbackWarnText]}>
              {feedback.text}
            </Text>
          </View>
        ) : null}

        {/* 底栏：缩放模式下为 1–6× 精准倍率微调；直接操控模式下为真实返回键 + 安全护栏说明 */}
        <View style={styles.bottomBar}>
          {mode === 'zoom' ? (
            <View style={styles.zoomControls}>
              <Pressable
                onPress={() => applyZoom(stepScreenZoom(zoomScale, 1 / 1.4))}
                disabled={zoomScale <= SCREEN_ZOOM_MIN + 0.01}
                accessibilityRole="button"
                accessibilityLabel="缩小画面倍率"
                style={[styles.ctrlBtn, zoomScale <= SCREEN_ZOOM_MIN + 0.01 ? styles.muted : null]}
              >
                <Text style={styles.ctrlBtnText}>−</Text>
              </Pressable>
              <Pressable
                onPress={resetZoom}
                accessibilityRole="button"
                accessibilityLabel="复位为 1 倍查看"
                style={styles.scalePill}
              >
                <Text style={styles.scalePillText}>{scaleLabel}</Text>
              </Pressable>
              <Pressable
                onPress={() => applyZoom(stepScreenZoom(zoomScale, 1.4))}
                disabled={zoomScale >= SCREEN_ZOOM_MAX - 0.01}
                accessibilityRole="button"
                accessibilityLabel="放大画面倍率"
                style={[styles.ctrlBtn, zoomScale >= SCREEN_ZOOM_MAX - 0.01 ? styles.muted : null]}
              >
                <Text style={styles.ctrlBtnText}>＋</Text>
              </Pressable>
            </View>
          ) : (
            <View style={styles.controlBar}>
              <Pressable
                onPress={() => void performControl(() => agentClient.backgroundInjectKey('back', displayId))}
                disabled={controlBusy || !canDirectControl}
                accessibilityRole="button"
                accessibilityLabel="向后台屏发送返回键"
                style={[styles.backKeyBtn, controlBusy ? styles.muted : null]}
              >
                <Text style={styles.backKeyText}>‹ 返回上一页</Text>
              </Pressable>
              <Text style={styles.safetyHint} numberOfLines={2}>
                仅作用于后台虚拟屏；支付、银行与密码页自动拦截保护
              </Text>
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  return StyleSheet.create({
    root: {
      flex: 1,
      backgroundColor: C.bg,
    },
    topBar: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 14,
      paddingBottom: 10,
      gap: 10,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: C.border,
    },
    closeBtn: {
      width: 44,
      height: 44,
      borderRadius: 22,
      backgroundColor: C.fillControl,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    closeBtnText: {
      color: C.text,
      fontSize: 16,
      fontWeight: '600',
    },
    titleWrap: {
      flex: 1,
      minWidth: 0,
    },
    titleText: {
      color: C.text,
      fontSize: tv.type.base,
      fontWeight: '600',
    },
    subtitleText: {
      color: C.textTertiary,
      fontSize: tv.type.xs,
      marginTop: 1,
    },
    modeSwitch: {
      flexDirection: 'row',
      padding: 3,
      borderRadius: tv.radius.pill,
      backgroundColor: C.fillControl,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      gap: 2,
    },
    modeChip: {
      minHeight: 34,
      paddingHorizontal: 12,
      borderRadius: tv.radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
    },
    modeChipActive: {
      backgroundColor: C.brand,
    },
    modeChipText: {
      color: C.textSecondary,
      fontSize: tv.type.xs,
      fontWeight: '600',
    },
    modeChipTextActive: {
      color: C.onBrand,
    },
    stage: {
      flex: 1,
      overflow: 'hidden',
      backgroundColor: C.bgRaised,
      alignItems: 'center',
      justifyContent: 'center',
    },
    frameLayer: {
      width: '100%',
      height: '100%',
      padding: 8,
      alignItems: 'center',
      justifyContent: 'center',
    },
    frameImage: {
      width: '100%',
      height: '100%',
    },
    emptyStage: {
      alignItems: 'center',
      justifyContent: 'center',
      gap: 10,
    },
    emptyStageText: {
      color: C.textSecondary,
      fontSize: tv.type.sm,
    },
    feedbackBanner: {
      marginHorizontal: 16,
      marginBottom: 8,
      paddingHorizontal: 14,
      paddingVertical: 9,
      borderRadius: tv.radius.md,
    },
    feedbackOk: {
      backgroundColor: C.successWash,
    },
    feedbackWarn: {
      backgroundColor: C.warningWash,
    },
    feedbackText: {
      fontSize: tv.type.xs,
      fontWeight: '600',
      textAlign: 'center',
    },
    feedbackOkText: {
      color: C.success,
    },
    feedbackWarnText: {
      color: C.warning,
    },
    bottomBar: {
      paddingHorizontal: 16,
      paddingTop: 10,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: C.border,
    },
    zoomControls: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 12,
    },
    ctrlBtn: {
      width: 44,
      height: 44,
      borderRadius: 22,
      backgroundColor: C.fillControl,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      alignItems: 'center',
      justifyContent: 'center',
    },
    ctrlBtnText: {
      color: C.text,
      fontSize: 18,
      fontWeight: '600',
      includeFontPadding: false,
    },
    scalePill: {
      minWidth: 74,
      minHeight: 44,
      paddingHorizontal: 16,
      borderRadius: tv.radius.pill,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      alignItems: 'center',
      justifyContent: 'center',
    },
    scalePillText: {
      color: C.text,
      fontSize: tv.type.sm,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    controlBar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
    },
    backKeyBtn: {
      minHeight: 44,
      paddingHorizontal: 16,
      borderRadius: tv.radius.pill,
      backgroundColor: C.fillControl,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      alignItems: 'center',
      justifyContent: 'center',
    },
    backKeyText: {
      color: C.text,
      fontSize: tv.type.sm,
      fontWeight: '600',
    },
    safetyHint: {
      flex: 1,
      color: C.textTertiary,
      fontSize: tv.type.xs,
      lineHeight: tv.type.xs * 1.45,
    },
    muted: {
      opacity: 0.42,
    },
  });
}
