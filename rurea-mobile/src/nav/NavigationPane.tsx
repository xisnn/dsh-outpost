import React, { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef } from 'react';
import { Animated, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import { decelerate, MOTION } from '../design/motion';
import { useTheme } from '../design/theme';

const NavigationInput = createContext<() => boolean>(() => true);

export function useNavigationInput() {
  return useContext(NavigationInput);
}

export function navigationTiming(offset: Animated.Value, toValue: number, duration: number = MOTION.navigation) {
  return Animated.timing(offset, { toValue, duration, easing: decelerate, useNativeDriver: true });
}

export function NavigationPane({ active, acceptsInput, width, offset, coverOffset, layoutStyle, testID, children }: {
  active: boolean;
  acceptsInput?: () => boolean;
  width: number;
  offset?: Animated.Value;
  coverOffset?: Animated.Value;
  layoutStyle?: StyleProp<ViewStyle>;
  testID?: string;
  children: React.ReactNode;
}) {
  const tv = useTheme();
  const parentAcceptsInput = useNavigationInput();
  const input = useRef({active, parentAcceptsInput, acceptsInput});
  useLayoutEffect(() => {
    input.current = {active, parentAcceptsInput, acceptsInput};
    return () => { input.current.active = false; };
  }, [active, parentAcceptsInput, acceptsInput]);
  const ownsInput = useCallback(() => {
    const current = input.current;
    return current.active && current.parentAcceptsInput() && (current.acceptsInput?.() ?? true);
  }, []);
  const translateX = useMemo(() => {
    const safeWidth = Math.max(width, 1);
    if (coverOffset) {
      return coverOffset.interpolate({ inputRange: [0, 1], outputRange: [-Math.min(safeWidth * 0.08, 24), 0], extrapolate: 'clamp' });
    }
    return offset ? offset.interpolate({ inputRange: [0, 1], outputRange: [0, safeWidth] }) : 0;
  }, [coverOffset, offset, width]);
  return (
    <Animated.View
      style={[StyleSheet.absoluteFillObject, { backgroundColor: tv.colors.bg, transform: [{ translateX }] }, layoutStyle]}
      pointerEvents={active ? 'auto' : 'none'}
      onStartShouldSetResponderCapture={() => !ownsInput()}
      accessibilityElementsHidden={!active}
      importantForAccessibility={active ? 'auto' : 'no-hide-descendants'}
      testID={testID}
    >
      <NavigationInput.Provider value={ownsInput}>{children}</NavigationInput.Provider>
    </Animated.View>
  );
}
