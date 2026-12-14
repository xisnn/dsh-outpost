import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  Modal,
  PanResponder,
  ScrollView,
  StyleSheet,
  type ColorValue,
  type LayoutChangeEvent,
  type ModalProps,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewProps,
  type ViewProps,
} from 'react-native';
import {
  canStartSheetDrag,
  SHEET_DRAG_START_DY,
  sheetDragOffset,
  sheetScrimOpacity,
  shouldDismissSheet,
} from '../core/gesturePhysics';
import { haptic } from '../design/haptics';
import { continuity, MOTION, useMotionPreference } from '../design/motion';

type MotionModalProps = ModalProps & { sheet?: boolean; onAfterClose?: () => void };

interface SheetDragState {
  dragY: Animated.Value;
  scrimFactor: Animated.Value;
  requestClose: () => void;
}

const SheetProgress = React.createContext<Animated.Value | null>(null);
const SheetDragContext = React.createContext<SheetDragState | null>(null);
const NestedScrollOffset = React.createContext<React.MutableRefObject<number | null> | null>(null);

function usePanelStyle(dialog = false) {
  const progress = React.useContext(SheetProgress);
  const drag = React.useContext(SheetDragContext);
  const reduced = useMotionPreference();
  if (!progress) return undefined;
  if (reduced) {
    const opacity =
      !dialog && drag && typeof Animated.multiply === 'function'
        ? Animated.multiply(progress, drag.scrimFactor)
        : progress;
    return { opacity, transform: [] };
  }
  if (dialog) {
    return {
      opacity: progress,
      transform: [{ scale: progress.interpolate({ inputRange: [0, 1], outputRange: [0.95, 1] }) }],
    };
  }
  const enterY = progress.interpolate({ inputRange: [0, 1], outputRange: [28, 0] });
  const translateY =
    drag && typeof Animated.add === 'function' ? Animated.add(enterY, drag.dragY) : enterY;
  return {
    opacity: progress,
    transform: [
      { translateY },
      { scale: progress.interpolate({ inputRange: [0, 1], outputRange: [0.97, 1] }) },
    ],
  };
}

function useSheetDragGesture(scrollOffsetRef: React.RefObject<number | null>, captureTopZone = false) {
  const drag = React.useContext(SheetDragContext);
  const reduced = useMotionPreference();
  const sheetHeightRef = useRef(360);
  const panelTopRef = useRef(0);
  const panelWidthRef = useRef(0);
  const dragRef = useRef(drag);
  dragRef.current = drag;
  const reducedRef = useRef(reduced);
  reducedRef.current = reduced;
  const activeRef = useRef(false);
  const handleStartRef = useRef(false);
  const lastDyRef = useRef(0);
  const runningRef = useRef<Animated.CompositeAnimation | null>(null);

  useEffect(
    () => () => {
      runningRef.current?.stop();
    },
    [],
  );

  const pan = useMemo(() => {
    if (!PanResponder?.create) return null;
    return PanResponder.create({
      // 冒泡阶段接管空白区/拉手起手，确保 Android Modal 内非交互拉手区也能稳定收到后续 MOVE 事件；
      // 子级 Pressable / TextInput / ScrollView 仍优先响应点击与输入。
      onStartShouldSetPanResponder: (event?: { nativeEvent: { locationY: number; pageX?: number } }) => {
        if (!dragRef.current) return false;
        const locationY = event?.nativeEvent.locationY ?? 999;
        const pageX = event?.nativeEvent.pageX ?? 0;
        const handleStart = captureTopZone && locationY <= 64 &&
          (panelWidthRef.current <= 0 || pageX <= panelWidthRef.current - 56);
        handleStartRef.current = handleStart;
        return handleStart || scrollOffsetRef.current === null;
      },
      onStartShouldSetPanResponderCapture: () => false,
      onMoveShouldSetPanResponderCapture: (evt, g) => {
        if (!dragRef.current) return false;
        if (handleStartRef.current) return canStartSheetDrag(g.dx, g.dy, 0);
        const offset = scrollOffsetRef.current ?? 0;
        if (captureTopZone) {
          const startY = evt.nativeEvent.pageY - g.dy;
          const inHandleZone =
            panelTopRef.current > 0
              ? startY <= panelTopRef.current + 64
              : (evt.nativeEvent.locationY ?? 999) <= 64;
          if (inHandleZone && Math.abs(g.dy) >= SHEET_DRAG_START_DY && Math.abs(g.dy) > Math.abs(g.dx) * 1.25) {
            handleStartRef.current = true;
            activeRef.current = true;
            return true;
          }
        }
        if (offset > 0) return false;
        return canStartSheetDrag(g.dx, g.dy, offset);
      },
      onMoveShouldSetPanResponder: (_evt, g) => {
        if (!dragRef.current) return false;
        if (handleStartRef.current) return canStartSheetDrag(g.dx, g.dy, 0);
        const offset = scrollOffsetRef.current ?? 0;
        if (scrollOffsetRef.current === null && g.dy < -SHEET_DRAG_START_DY && Math.abs(g.dy) > Math.abs(g.dx) * 1.25) {
          return true;
        }
        return canStartSheetDrag(g.dx, g.dy, offset);
      },
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        runningRef.current?.stop();
        if (!handleStartRef.current) activeRef.current = true;
        lastDyRef.current = 0;
      },
      onPanResponderMove: (_evt, g) => {
        const currentDrag = dragRef.current;
        if (!currentDrag) return;
        if (handleStartRef.current) {
          if (!canStartSheetDrag(g.dx, g.dy, 0)) return;
          activeRef.current = true;
        }
        if (!activeRef.current) return;
        const offset = sheetDragOffset(g.dy, sheetHeightRef.current);
        lastDyRef.current = offset;
        if (!reducedRef.current) {
          currentDrag.dragY.setValue(offset);
        }
        currentDrag.scrimFactor.setValue(sheetScrimOpacity(offset, sheetHeightRef.current));
      },
      onPanResponderRelease: (_evt, g) => {
        const currentDrag = dragRef.current;
        if (!currentDrag) return;
        if (!activeRef.current) {
          handleStartRef.current = false;
          return;
        }
        activeRef.current = false;
        const handleStart = handleStartRef.current;
        handleStartRef.current = false;
        if (handleStart && !canStartSheetDrag(g.dx, g.dy, 0)) {
          currentDrag.dragY.setValue(0);
          currentDrag.scrimFactor.setValue(1);
          return;
        }
        const height = sheetHeightRef.current;
        if (shouldDismissSheet(lastDyRef.current, g.vy, height)) {
          haptic('tick');
          if (reducedRef.current) {
            currentDrag.scrimFactor.setValue(0);
            currentDrag.requestClose();
            return;
          }
          const anim = Animated.parallel([
            Animated.timing(currentDrag.dragY, {
              toValue: height + 48,
              duration: MOTION.sheetExit,
              easing: continuity,
              useNativeDriver: true,
            }),
            Animated.timing(currentDrag.scrimFactor, {
              toValue: 0,
              duration: MOTION.sheetExit,
              easing: continuity,
              useNativeDriver: true,
            }),
          ]);
          runningRef.current = anim;
          anim.start(({ finished }) => {
            if (finished) currentDrag.requestClose();
          });
          return;
        }

        if (Math.abs(lastDyRef.current) < 0.5) {
          currentDrag.dragY.setValue(0);
          currentDrag.scrimFactor.setValue(1);
          return;
        }
        if (reducedRef.current) {
          currentDrag.dragY.setValue(0);
          currentDrag.scrimFactor.setValue(1);
          return;
        }
        const snap = Animated.parallel([
          Animated.spring(currentDrag.dragY, {
            toValue: 0,
            stiffness: 360,
            damping: 34,
            mass: 0.85,
            overshootClamping: true,
            useNativeDriver: true,
          }),
          Animated.timing(currentDrag.scrimFactor, {
            toValue: 1,
            duration: 160,
            easing: continuity,
            useNativeDriver: true,
          }),
        ]);
        runningRef.current = snap;
        snap.start();
      },
      onPanResponderTerminate: () => {
        const currentDrag = dragRef.current;
        if (!activeRef.current || !currentDrag) return;
        activeRef.current = false;
        handleStartRef.current = false;
        if (Math.abs(lastDyRef.current) < 0.5) {
          currentDrag.dragY.setValue(0);
          currentDrag.scrimFactor.setValue(1);
          return;
        }
        if (reducedRef.current) {
          currentDrag.dragY.setValue(0);
          currentDrag.scrimFactor.setValue(1);
          return;
        }
        const snap = Animated.parallel([
          Animated.spring(currentDrag.dragY, {
            toValue: 0,
            stiffness: 360,
            damping: 34,
            mass: 0.85,
            overshootClamping: true,
            useNativeDriver: true,
          }),
          Animated.timing(currentDrag.scrimFactor, {
            toValue: 1,
            duration: 160,
            easing: continuity,
            useNativeDriver: true,
          }),
        ]);
        runningRef.current = snap;
        snap.start();
      },
    });
  }, [captureTopZone, scrollOffsetRef]);

  const onMeasureLayout = (event: LayoutChangeEvent) => {
    const { height, y, width } = event.nativeEvent.layout;
    if (height > 0) sheetHeightRef.current = height;
    if (width > 0) panelWidthRef.current = width;
    if (y >= 0) panelTopRef.current = y;
  };

  return { panHandlers: pan?.panHandlers, onMeasureLayout };
}

export function SheetPanel({ style, onLayout, children, ...props }: ViewProps) {
  const panelStyle = usePanelStyle();
  const scrollOffset = useRef<number | null>(null);
  const { panHandlers, onMeasureLayout } = useSheetDragGesture(scrollOffset, true);
  return (
    <Animated.View
      {...props}
      {...panHandlers}
      onLayout={(event) => {
        onMeasureLayout(event);
        onLayout?.(event);
      }}
      style={[style, panelStyle]}
    >
      <NestedScrollOffset.Provider value={scrollOffset}>{children}</NestedScrollOffset.Provider>
    </Animated.View>
  );
}

export function SheetContentScrollView({ onScroll, scrollEventThrottle = 16, ...props }: ScrollViewProps) {
  const offset = React.useContext(NestedScrollOffset);
  React.useLayoutEffect(() => {
    if (!offset) return;
    offset.current = 0;
    return () => { offset.current = null; };
  }, [offset]);
  return <ScrollView {...props} scrollEventThrottle={scrollEventThrottle} onScroll={event => {
    if (offset) offset.current = event.nativeEvent.contentOffset.y;
    onScroll?.(event);
  }} />;
}

export function DialogPanel({ style, ...props }: ViewProps) {
  return <Animated.View {...props} style={[style, usePanelStyle(true)]} />;
}

export function SheetScrollPanel({
  style,
  onLayout,
  onScroll,
  scrollEventThrottle,
  ...props
}: ScrollViewProps) {
  const scrollOffsetRef = useRef(0);
  const panelStyle = usePanelStyle();
  const { panHandlers, onMeasureLayout } = useSheetDragGesture(scrollOffsetRef, false);
  return (
    <Animated.ScrollView
      {...props}
      {...panHandlers}
      scrollEventThrottle={scrollEventThrottle ?? 16}
      onLayout={(event) => {
        onMeasureLayout(event);
        onLayout?.(event);
      }}
      onScroll={(event: NativeSyntheticEvent<NativeScrollEvent>) => {
        scrollOffsetRef.current = event.nativeEvent.contentOffset.y;
        onScroll?.(event);
      }}
      style={[style, panelStyle]}
    />
  );
}

export function SheetScrim({ color }: { color?: ColorValue }) {
  const progress = React.useContext(SheetProgress);
  const drag = React.useContext(SheetDragContext);
  const opacity =
    progress && drag && typeof Animated.multiply === 'function'
      ? Animated.multiply(progress, drag.scrimFactor)
      : (progress ?? 1);
  return (
    <Animated.View
      pointerEvents="none"
      accessible={false}
      style={[StyleSheet.absoluteFill, { backgroundColor: color, opacity }]}
    />
  );
}

/** Full-screen viewers retain native presentation; overlays share a reversible fade. */
export function MotionModal({ sheet, onAfterClose, ...props }: MotionModalProps) {
  const reduced = useMotionPreference();
  if (props.transparent && props.animationType !== 'none') return <FadingModal sheet={sheet} onAfterClose={onAfterClose} {...props} />;
  return <Modal {...props} animationType={reduced ? 'none' : props.animationType} />;
}

function FadingModal({ sheet, visible = true, children, onShow, onRequestClose, onAfterClose, ...props }: MotionModalProps) {
  const reduced = useMotionPreference();
  const [presented, setPresented] = useState(visible);
  const opacity = useRef(new Animated.Value(0)).current;
  const dragY = useRef(new Animated.Value(0)).current;
  const scrimFactor = useRef(new Animated.Value(1)).current;
  const shown = useRef(false);
  const presentedOnce = useRef(false);
  const closeNotified = useRef(false);
  const requested = useRef(visible);
  const generation = useRef(0);
  const running = useRef<Animated.CompositeAnimation | null>(null);
  const retained = useRef(children);
  const reducedRef = useRef(reduced);
  reducedRef.current = reduced;
  const closeRef = useRef(onRequestClose);
  closeRef.current = onRequestClose;
  requested.current = visible;
  if (visible) retained.current = children;
  if (visible) presentedOnce.current = true;

  const dragContext = useMemo<SheetDragState>(
    () => ({
      dragY,
      scrimFactor,
      requestClose: () => {
        if (requested.current) closeRef.current?.({} as never);
      },
    }),
    [dragY, scrimFactor],
  );

  const enter = () => {
    running.current?.stop();
    dragY.setValue(0);
    scrimFactor.setValue(1);
    if (reducedRef.current && !sheet) { opacity.setValue(1); return; }
    running.current = Animated.timing(opacity, {
      toValue: 1, duration: reducedRef.current ? MOTION.reducedFade : sheet ? MOTION.sheetEnter : MOTION.enter, easing: sheet ? continuity : Easing.out(Easing.cubic), useNativeDriver: true,
    });
    running.current.start();
  };

  useEffect(() => {
    const current = ++generation.current;
    running.current?.stop();
    if (visible) {
      setPresented(true);
      if (shown.current) enter();
    } else {
      const finish = () => {
        if (generation.current !== current || requested.current) return;
        shown.current = false;
        setPresented(false);
        opacity.setValue(0);
        dragY.setValue(0);
        scrimFactor.setValue(1);
      };
      if ((reduced && !sheet) || !shown.current) finish();
      else {
        running.current = Animated.timing(opacity, {
          toValue: 0, duration: reduced ? MOTION.reducedFade : sheet ? MOTION.sheetExit : MOTION.exit, easing: sheet ? continuity : Easing.in(Easing.cubic), useNativeDriver: true,
        });
        running.current.start(({ finished }) => { if (finished) finish(); });
      }
    }
    return () => { generation.current += 1; running.current?.stop(); };
  }, [visible, reduced, opacity, sheet, dragY, scrimFactor]);

  useEffect(() => {
    if (presented || visible || !presentedOnce.current || closeNotified.current) return;
    closeNotified.current = true;
    onAfterClose?.();
  }, [presented, visible, onAfterClose]);

  if (!presented) return null;
  const content = visible ? children : retained.current;
  return (
    <Modal
      {...props}
      visible
      animationType="none"
      onRequestClose={event => { if (requested.current) onRequestClose?.(event); }}
      onShow={event => {
        shown.current = true;
        presentedOnce.current = true;
        closeNotified.current = false;
        if (requested.current) { enter(); onShow?.(event); }
        else { shown.current = false; setPresented(false); }
      }}
    >
      <Animated.View
        style={{ flex: 1, opacity: sheet ? 1 : opacity }}
        pointerEvents={visible ? 'auto' : 'none'}
        importantForAccessibility={visible ? 'auto' : 'no-hide-descendants'}
        accessibilityElementsHidden={!visible}
      >
        {sheet ? (
          <SheetProgress.Provider value={opacity}>
            <SheetDragContext.Provider value={dragContext}>
              {content}
            </SheetDragContext.Provider>
          </SheetProgress.Provider>
        ) : (
          content
        )}
      </Animated.View>
    </Modal>
  );
}
