import React, { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Modal, StyleSheet, type ViewProps, type ScrollViewProps, type ColorValue, type ModalProps } from 'react-native';
import { continuity, MOTION, useMotionPreference } from '../design/motion';

type MotionModalProps = ModalProps & { sheet?: boolean; onAfterClose?: () => void };
const SheetProgress = React.createContext<Animated.Value | null>(null);

function usePanelStyle(dialog = false) {
  const progress = React.useContext(SheetProgress);
  const reduced = useMotionPreference();
  if (!progress) return undefined;
  return { opacity: progress, transform: reduced ? [] : dialog ? [
    { scale: progress.interpolate({ inputRange: [0, 1], outputRange: [0.95, 1] }) },
  ] : [
    { translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [28, 0] }) },
    { scale: progress.interpolate({ inputRange: [0, 1], outputRange: [0.97, 1] }) },
  ] };
}

export function SheetPanel({ style, ...props }: ViewProps) {
  return <Animated.View {...props} style={[style, usePanelStyle()]} />;
}

export function DialogPanel({ style, ...props }: ViewProps) {
  return <Animated.View {...props} style={[style, usePanelStyle(true)]} />;
}

export function SheetScrollPanel({ style, ...props }: ScrollViewProps) {
  return <Animated.ScrollView {...props} style={[style, usePanelStyle()]} />;
}

export function SheetScrim({ color }: { color?: ColorValue }) {
  const progress = React.useContext(SheetProgress);
  return <Animated.View pointerEvents="none" accessible={false} style={[StyleSheet.absoluteFill, { backgroundColor: color, opacity: progress ?? 1 }]} />;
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
  const shown = useRef(false);
  const requested = useRef(visible);
  const generation = useRef(0);
  const running = useRef<Animated.CompositeAnimation | null>(null);
  const retained = useRef(children);
  const reducedRef = useRef(reduced);
  reducedRef.current = reduced;
  requested.current = visible;
  if (visible) retained.current = children;

  const enter = () => {
    running.current?.stop();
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
  }, [visible, reduced, opacity, sheet]);

  useEffect(() => {
    if (!presented && !visible) onAfterClose?.();
  }, [presented, visible, onAfterClose]);

  if (!presented) return null;
  return (
    <Modal
      {...props}
      visible
      animationType="none"
      onRequestClose={event => { if (requested.current) onRequestClose?.(event); }}
      onShow={event => {
        shown.current = true;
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
        {sheet ? <SheetProgress.Provider value={opacity}>{visible ? children : retained.current}</SheetProgress.Provider> : visible ? children : retained.current}
      </Animated.View>
    </Modal>
  );
}
