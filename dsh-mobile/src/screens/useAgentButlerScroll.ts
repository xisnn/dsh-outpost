import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AppState,
  Dimensions,
  Keyboard,
  Platform,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollView,
} from 'react-native';
import {
  computeViewportShrinkScrollAction,
  resolveNextNearBottom,
} from '../core/chatKeyboardLift';
import {
  distanceFromBottom,
  NEAR_BOTTOM_PX,
  RETURN_TO_BOTTOM_PX,
  shouldShowJumpToBottom,
} from '../core/scrollFollow';

export interface ButlerScrollUiState {
  showJumpFab: boolean;
  hasNewBelow: boolean;
  reading: boolean;
}

const isAppForeground = () => AppState.currentState === 'active';

export function useAgentButlerScroll(params: {
  visible: boolean;
  reduceMotion: boolean;
  hasAndroidImeInsets: boolean;
  showWelcome: boolean;
  searchWindowActive: boolean;
  clearSearchWindow: () => void;
  onKeyboardHeightChange: (height: number) => void;
  followDeps: readonly unknown[];
}) {
  const {
    visible,
    reduceMotion,
    hasAndroidImeInsets,
    showWelcome,
    searchWindowActive,
    clearSearchWindow,
    onKeyboardHeightChange,
    followDeps,
  } = params;

  const [scrollUi, setScrollUi] = useState<ButlerScrollUiState>({
    showJumpFab: false,
    hasNewBelow: false,
    reading: false,
  });

  const scrollRef = useRef<ScrollView>(null);
  const nearBottomRef = useRef(true);
  const scrollOffsetRef = useRef(0);
  const scrollContentHeightRef = useRef(0);
  const scrollViewportHeightRef = useRef(0);
  const userDraggingRef = useRef(false);
  const userMomentumRef = useRef(false);
  const kbLiftTimersRef = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const attentionCardYRef = useRef({ approval: 0, handoff: 0 });

  const setFollowing = useCallback((follow: boolean) => {
    if (nearBottomRef.current === follow) return;
    nearBottomRef.current = follow;
    setScrollUi((prev) => (prev.reading === !follow ? prev : { ...prev, reading: !follow }));
  }, []);

  const resetScrollForSessionSwitch = useCallback(() => {
    setFollowing(true);
    userDraggingRef.current = false;
    userMomentumRef.current = false;
    setScrollUi((prev) => ({ ...prev, hasNewBelow: false, showJumpFab: false }));
  }, [setFollowing]);

  const markFollowingStartOfSend = useCallback(() => {
    setFollowing(true);
    setScrollUi((prev) => ({ ...prev, hasNewBelow: false, showJumpFab: false }));
  }, [setFollowing]);

  const handleStreamAdvance = useCallback(() => {
    if (!nearBottomRef.current) {
      setScrollUi((prev) => (prev.hasNewBelow ? prev : { ...prev, hasNewBelow: true }));
    }
  }, []);

  const scrollToHighlight = useCallback(
    (y: number) => scrollRef.current?.scrollTo({ y: Math.max(0, y - 16), animated: false }),
    [],
  );

  const jumpToBottom = useCallback(() => {
    clearSearchWindow();
    setFollowing(true);
    setScrollUi((prev) => ({ ...prev, hasNewBelow: false, showJumpFab: false }));
    if (!searchWindowActive) scrollRef.current?.scrollToEnd({ animated: !reduceMotion });
  }, [clearSearchWindow, reduceMotion, searchWindowActive, setFollowing]);

  useEffect(() => {
    if (!visible || searchWindowActive) return;
    if (nearBottomRef.current) {
      const timer = setTimeout(() => {
        if (isAppForeground() && nearBottomRef.current) {
          scrollRef.current?.scrollToEnd({ animated: !reduceMotion });
        }
      }, 60);
      return () => clearTimeout(timer);
    }
    setScrollUi((prev) => (prev.hasNewBelow ? prev : { ...prev, hasNewBelow: true }));
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, searchWindowActive, reduceMotion, ...followDeps]);

  const clearKbLiftTimers = useCallback(() => {
    for (const t of kbLiftTimersRef.current) clearTimeout(t);
    kbLiftTimersRef.current = [];
  }, []);

  useEffect(() => {
    if (!visible) {
      clearKbLiftTimers();
      if (Platform.OS !== 'android') onKeyboardHeightChange(0);
      return;
    }
    let alive = true;
    if (Platform.OS !== 'android') {
      onKeyboardHeightChange(Math.max(0, Keyboard.metrics?.()?.height ?? 0));
    }
    const onShow = Keyboard.addListener('keyboardDidShow', (event) => {
      if (!alive) return;
      if (Platform.OS !== 'android') {
        onKeyboardHeightChange(Math.max(0, event.endCoordinates?.height ?? 0));
      }
      if (!hasAndroidImeInsets && nearBottomRef.current && !searchWindowActive) {
        clearKbLiftTimers();
        kbLiftTimersRef.current = [
          setTimeout(() => {
            if (alive && nearBottomRef.current) {
              scrollRef.current?.scrollToEnd({ animated: !reduceMotion });
            }
          }, 40),
          setTimeout(() => {
            if (alive && nearBottomRef.current) scrollRef.current?.scrollToEnd({ animated: false });
          }, 150),
        ];
      }
    });
    const onHide = Keyboard.addListener('keyboardDidHide', () => {
      if (!alive) return;
      clearKbLiftTimers();
      if (Platform.OS !== 'android') onKeyboardHeightChange(0);
      if (!hasAndroidImeInsets && nearBottomRef.current && !searchWindowActive) {
        kbLiftTimersRef.current = [
          setTimeout(() => {
            if (alive && nearBottomRef.current) scrollRef.current?.scrollToEnd({ animated: false });
          }, 40),
        ];
      }
    });
    let screen = Dimensions.get('screen');
    let windowWidth = Dimensions.get('window').width;
    const dimSub =
      Platform.OS === 'android'
        ? Dimensions.addEventListener('change', (next) => {
            const resized =
              next.screen.width !== screen.width ||
              next.screen.height !== screen.height ||
              next.window.width !== windowWidth;
            screen = next.screen;
            windowWidth = next.window.width;
            if (resized && alive && Keyboard.isVisible()) Keyboard.dismiss();
          })
        : undefined;
    return () => {
      alive = false;
      clearKbLiftTimers();
      onShow.remove();
      onHide.remove();
      dimSub?.remove();
    };
  }, [clearKbLiftTimers, hasAndroidImeInsets, onKeyboardHeightChange, reduceMotion, searchWindowActive, visible]);

  const handleViewportLayout = useCallback(
    (nextViewportHeight: number) => {
      const prevViewportHeight = scrollViewportHeightRef.current;
      scrollViewportHeightRef.current = nextViewportHeight;
      if (showWelcome || searchWindowActive || prevViewportHeight <= 0) return;
      const action = computeViewportShrinkScrollAction({
        prevViewportHeight,
        nextViewportHeight,
        contentHeight: scrollContentHeightRef.current,
        offsetY: scrollOffsetRef.current,
        nearBottom: nearBottomRef.current,
        preserveFirstVisible: true,
        userDragging: userDraggingRef.current || userMomentumRef.current,
      });
      if (action.kind === 'scrollToEnd') {
        scrollOffsetRef.current = action.targetY;
        scrollRef.current?.scrollToEnd({ animated: !hasAndroidImeInsets && !reduceMotion });
      } else if (action.kind === 'compensate') {
        scrollOffsetRef.current = action.targetY;
        scrollRef.current?.scrollTo({ y: action.targetY, animated: false });
      }
    },
    [hasAndroidImeInsets, reduceMotion, searchWindowActive, showWelcome],
  );

  const onScrollBeginDrag = useCallback(() => {
    userDraggingRef.current = true;
    userMomentumRef.current = false;
  }, []);

  const onScrollEndDrag = useCallback(() => {
    userDraggingRef.current = false;
  }, []);

  const onMomentumScrollBegin = useCallback(() => {
    userMomentumRef.current = !nearBottomRef.current;
  }, []);

  const onMomentumScrollEnd = useCallback(() => {
    userMomentumRef.current = false;
  }, []);

  const onScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const { contentSize, contentOffset, layoutMeasurement } = event.nativeEvent;
      const stableLayout =
        Math.abs(scrollContentHeightRef.current - contentSize.height) < 1 &&
        Math.abs(scrollViewportHeightRef.current - layoutMeasurement.height) < 1;
      scrollOffsetRef.current = contentOffset.y;
      scrollContentHeightRef.current = contentSize.height;
      scrollViewportHeightRef.current = layoutMeasurement.height;
      const dist = distanceFromBottom({
        contentHeight: contentSize.height,
        offsetY: contentOffset.y,
        viewportHeight: layoutMeasurement.height,
      });
      const nextNearBottom = resolveNextNearBottom({
        distance: dist,
        nearBottomThreshold: NEAR_BOTTOM_PX,
        prevNearBottom: nearBottomRef.current,
        userInteracting: userDraggingRef.current || userMomentumRef.current || stableLayout,
      });
      setFollowing(nextNearBottom);
      setScrollUi((prev) => {
        const nextJumpFab = shouldShowJumpToBottom(dist, prev.showJumpFab);
        const nextNewBelow = dist < RETURN_TO_BOTTOM_PX ? false : prev.hasNewBelow;
        if (prev.showJumpFab === nextJumpFab && prev.hasNewBelow === nextNewBelow) return prev;
        return { ...prev, showJumpFab: nextJumpFab, hasNewBelow: nextNewBelow };
      });
    },
    [setFollowing],
  );

  const onContentSizeChange = useCallback(
    (_w: number, contentHeight: number) => {
      scrollContentHeightRef.current = contentHeight;
      if (visible && !searchWindowActive && nearBottomRef.current && isAppForeground()) {
        scrollRef.current?.scrollToEnd({ animated: false });
      }
    },
    [searchWindowActive, visible],
  );

  return {
    scrollUi,
    scrollRef,
    scrollOffsetRef,
    attentionCardYRef,
    setFollowing,
    resetScrollForSessionSwitch,
    markFollowingStartOfSend,
    handleStreamAdvance,
    scrollToHighlight,
    jumpToBottom,
    handleViewportLayout,
    onScrollBeginDrag,
    onScrollEndDrag,
    onMomentumScrollBegin,
    onMomentumScrollEnd,
    onScroll,
    onContentSizeChange,
  };
}
