/**
 * R26.3 右侧竖排可拖动「小书架」。
 *
 * 行为：
 *   - 跨对话共用，只在聊天页显示；未收纳任何文档时零占位（返回 null，不拦截任何触摸）；
 *   - 默认靠屏幕右侧竖排，可上下及跨边拖动、松手吸边并记住位置；
 *   - 给输入框 / 键盘（viewport.bottom）、顶栏（viewport.top）、侧栏返回手势（左缘）与副屏小窗让位；
 *   - 书本是矢量图标；小屏同时露出 5 本，第六本起在架内滚动找到，绝不淘汰已收纳的文档；
 *   - 长按报文件名；按住上下划过多本时书脊向内微弹 + 轻触感 + 气泡切换当前书名；
 *     抬手落在某本上才打开；滑出架子覆盖区域再松手彻底取消，普通触碰同样容错。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  PanResponder,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
} from 'react-native';

import { BookSpineGlyph } from './VectorGlyphs';
import { useTheme } from '../design/theme';
import { haptic } from '../design/haptics';
import { useMotionPreference } from '../design/motion';
import {
  SHELF_BOOK_GAP,
  SHELF_BOOK_HEIGHT,
  SHELF_BOOK_WIDTH,
  SHELF_LONG_PRESS_MS,
  SHELF_PADDING,
  SHELF_WIDTH,
  bookRectInShelf,
  enterShelfLongPress,
  initialShelfGesture,
  moveShelfGesture,
  settleShelfGesture,
  shelfBookTop,
  shelfContentHeight,
  shelfIndexAtY,
  shelfNeedsScroll,
  shelfVisibleHeight,
  snapShelf,
  type ShelfEntry,
  type ShelfGestureState,
  type ShelfRect,
  type ShelfSide,
  type ShelfViewport,
} from '../core/documentShelf';

export interface DocumentShelfProps {
  entries: readonly ShelfEntry[];
  viewport: ShelfViewport;
  side: ShelfSide;
  /** 记住的纵向偏移（dp，相对可用范围顶部） */
  offsetY: number;
  onOpen: (entry: ShelfEntry, from: ShelfRect) => void;
  /** 用户主动把架子拖到另一边或换了高度 */
  onPlacementChange: (side: ShelfSide, offsetY: number) => void;
  /** 当前打开中的文档 key（在架上高亮） */
  activeKey?: string | null;
  /** 副屏小窗当前占位：架子让位，不与它重叠 */
  avoidRect?: { x: number; y: number; width: number; height: number } | null;
}

export function DocumentShelf({
  entries,
  viewport,
  side,
  offsetY,
  onOpen,
  onPlacementChange,
  activeKey,
  avoidRect,
}: DocumentShelfProps) {
  const tv = useTheme();
  const reduceMotion = useMotionPreference();
  const styles = useMemo(() => makeStyles(tv), [tv]);

  const count = entries.length;
  const visibleHeight = shelfVisibleHeight();
  const contentHeight = shelfContentHeight(count);
  const scrollable = shelfNeedsScroll(count);

  // ── 位置：跟随停靠边 + 记住的偏移；拖拽期间用 Animated 驱动，零每帧 setState ──
  const baseRect = useMemo<ShelfRect>(() => {
    const range = {
      top: Math.max(10, viewport.top + 10),
      bottom: Math.max(0, viewport.height - viewport.bottom - 10),
    };
    const height = Math.min(visibleHeight, Math.max(0, range.bottom - range.top));
    const y = Math.min(Math.max(range.top + offsetY, range.top), Math.max(range.top, range.bottom - height));
    const x = side === 'start' ? 10 : Math.max(10, viewport.width - SHELF_WIDTH - 10);
    return { x, y, width: SHELF_WIDTH, height };
  }, [offsetY, side, viewport.bottom, viewport.height, viewport.top, viewport.width, visibleHeight]);

  const dragX = useRef(new Animated.Value(0)).current;
  const dragY = useRef(new Animated.Value(0)).current;
  const [dragging, setDragging] = useState(false);

  // 架子与副屏小窗同侧且纵向重叠时，纵向让位（把小窗下方的空间留给小窗）。
  const finalY = useMemo(() => {
    if (!avoidRect) return baseRect.y;
    const shelfLeft = baseRect.x;
    const shelfRight = baseRect.x + baseRect.width;
    const horizontalOverlap = shelfLeft < avoidRect.x + avoidRect.width && shelfRight > avoidRect.x;
    if (!horizontalOverlap) return baseRect.y;
    const shelfTop = baseRect.y;
    const shelfBottom = baseRect.y + baseRect.height;
    const verticalOverlap = shelfTop < avoidRect.y + avoidRect.height && shelfBottom > avoidRect.y;
    if (!verticalOverlap) return baseRect.y;
    // 向上让位；若上方空间不够就向下让位。
    const up = avoidRect.y - baseRect.height - 8;
    const down = avoidRect.y + avoidRect.height + 8;
    const rangeTop = Math.max(10, viewport.top + 10);
    const rangeBottom = Math.max(rangeTop, viewport.height - viewport.bottom - 10);
    if (up >= rangeTop) return up;
    if (down + baseRect.height <= rangeBottom) return down;
    return baseRect.y;
  }, [avoidRect, baseRect, viewport.bottom, viewport.height, viewport.top]);

  // ── 长按 + 竖向滑选状态 ──
  const gesture = useRef<ShelfGestureState>(initialShelfGesture);
  const [hover, setHover] = useState<{ index: number | null; y: number; outside: boolean; name: string | null } | null>(null);
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollRef = useRef<ScrollView>(null);
  const scrollY = useRef(0);
  const shelfTopRef = useRef(0);
  const shelfLeftRef = useRef(0);
  const baseRectRef = useRef(baseRect);
  baseRectRef.current = baseRect;
  const finalYRef = useRef(finalY);
  finalYRef.current = finalY;
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const sideRef = useRef(side);
  sideRef.current = side;
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const reduceMotionRef = useRef(reduceMotion);
  reduceMotionRef.current = reduceMotion;
  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;
  const onPlacementRef = useRef(onPlacementChange);
  onPlacementRef.current = onPlacementChange;

  const clearLongPressTimer = useCallback(() => {
    if (longPressTimer.current) {
      clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  }, []);

  useEffect(() => clearLongPressTimer, [clearLongPressTimer]);

  // 拖拽 + 长按共用一个 PanResponder：纵向/横向大幅移动是拖架子，
  // 按住不动超过阈值进入长按滑选。
  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: (_e, g) => {
          // 已经进入长按滑选时接管全部移动；否则只有明显位移才算拖架子。
          if (gesture.current.phase === 'longpress') return true;
          return Math.hypot(g.dx, g.dy) > 10;
        },
        onPanResponderGrant: (event) => {
          clearLongPressTimer();
          gesture.current = { ...initialShelfGesture, phase: 'pressing', pointerY: 0 };
          const { locationX, locationY } = event.nativeEvent;
          longPressTimer.current = setTimeout(() => {
            longPressTimer.current = null;
            if (gesture.current.phase !== 'pressing') return;
            gesture.current = enterShelfLongPress(gesture.current, 0);
            const index = shelfIndexAtY(locationY + scrollY.current, entriesRef.current.length);
            const name = index !== null ? entriesRef.current[index]?.name ?? null : null;
            setHover({ index, y: locationY, outside: false, name });
            haptic('longPress');
          }, SHELF_LONG_PRESS_MS);
        },
        onPanResponderMove: (event, g) => {
          const phase = gesture.current.phase;
          if (phase === 'longpress') {
            const localY = event.nativeEvent.locationY;
            const localX = event.nativeEvent.locationX;
            const next = moveShelfGesture(gesture.current, {
              localY,
              localX,
              dx: g.dx,
              dy: g.dy,
              scrollY: scrollY.current,
            });
            const prevIndex = gesture.current.hoverIndex;
            gesture.current = next;
            const index = next.hoverIndex;
            if (index !== prevIndex && index !== null) haptic('tick');
            const name = index !== null ? entriesRef.current[index]?.name ?? null : null;
            setHover({ index, y: localY, outside: next.outside, name });
            return;
          }
          if (phase === 'pressing') {
            const next = moveShelfGesture(gesture.current, {
              localY: event.nativeEvent.locationY,
              localX: event.nativeEvent.locationX,
              dx: g.dx,
              dy: g.dy,
              scrollY: scrollY.current,
            });
            gesture.current = next;
            if (next.phase === 'cancel') clearLongPressTimer();
            return;
          }
          // cancel：这是拖架子。
          if (!dragging) setDragging(true);
          dragX.setValue(g.dx);
          dragY.setValue(g.dy);
        },
        onPanResponderRelease: (event, g) => {
          clearLongPressTimer();
          const state = gesture.current;
          gesture.current = initialShelfGesture;

          if (state.phase === 'longpress') {
            const settled = settleShelfGesture(state);
            setHover(null);
            if (settled.openIndex !== null) {
              const entry = entriesRef.current[settled.openIndex];
              if (entry) {
                onOpenRef.current(
                  entry,
                  bookRectInShelf(
                    { ...baseRectRef.current, y: finalYRef.current },
                    settled.openIndex,
                    scrollY.current,
                  ),
                );
              }
            } else if (settled.cancelled) {
              // 滑出架子再松手：彻底取消，当作无事发生。
              haptic('reject');
            }
            return;
          }

          if (state.phase === 'pressing') {
            // 短按：点原书脊打开。
            const settled = settleShelfGesture(state);
            if (settled.tap) {
              const index = shelfIndexAtY(event.nativeEvent.locationY + scrollY.current, entriesRef.current.length);
              const entry = index !== null ? entriesRef.current[index] : null;
              if (entry && index !== null) {
                onOpenRef.current(
                  entry,
                  bookRectInShelf({ ...baseRectRef.current, y: finalYRef.current }, index, scrollY.current),
                );
              }
            }
            return;
          }

          // 拖架子：吸边 + 记住位置。
          const start = { ...baseRectRef.current, y: finalYRef.current };
          const snapped = snapShelf({
            x: start.x + g.dx,
            y: start.y + g.dy,
            startSide: sideRef.current,
            viewport: viewportRef.current,
          });
          const rangeTop = Math.max(10, viewportRef.current.top + 10);
          setDragging(false);
          dragX.setValue(0);
          dragY.setValue(0);
          onPlacementRef.current(snapped.side, Math.max(0, snapped.rect.y - rangeTop));
          haptic('tick');
        },
        onPanResponderTerminate: () => {
          clearLongPressTimer();
          gesture.current = initialShelfGesture;
          setHover(null);
          setDragging(false);
          dragX.setValue(0);
          dragY.setValue(0);
        },
      }),
    [clearLongPressTimer, dragX, dragY],
  );

  const onShelfLayout = useCallback((event: LayoutChangeEvent) => {
    shelfTopRef.current = event.nativeEvent.layout.y;
    shelfLeftRef.current = event.nativeEvent.layout.x;
  }, []);

  if (count === 0) return null;

  return (
    <Animated.View
      style={[
        styles.shelf,
        {
          left: baseRect.x,
          top: finalY,
          width: baseRect.width,
          height: baseRect.height,
          transform: [{ translateX: dragX }, { translateY: dragY }],
        },
        dragging ? styles.shelfDragging : null,
      ]}
      onLayout={onShelfLayout}
      accessibilityLabel={`小书架，已收纳 ${count} 份文档`}
    >
      <View {...panResponder.panHandlers} style={styles.touchArea} collapsable={false}>
        <ScrollView
          ref={scrollRef}
          style={styles.scroll}
          contentContainerStyle={{ height: contentHeight }}
          showsVerticalScrollIndicator={false}
          scrollEnabled={scrollable && gesture.current.phase !== 'longpress'}
          scrollEventThrottle={16}
          onScroll={(event) => {
            scrollY.current = event.nativeEvent.contentOffset.y;
          }}
        >
          {entries.map((entry, index) => {
            const isHover = hover?.index === index;
            const isActive = activeKey != null && entry.key === activeKey;
            return (
              <View
                key={entry.key}
                style={[
                  styles.bookSlot,
                  { top: shelfBookTop(index), height: SHELF_BOOK_HEIGHT },
                  index === count - 1 ? { marginBottom: 0 } : null,
                ]}
                accessible
                accessibilityRole="button"
                accessibilityLabel={`书架文档 ${entry.name}`}
                accessibilityHint="轻点打开，长按后上下滑动可在多本之间选择"
              >
                <BookSpineGlyph
                  width={SHELF_BOOK_WIDTH}
                  height={SHELF_BOOK_HEIGHT}
                  color={isActive ? tv.colors.brand : tv.colors.textSecondary}
                  spineColor={isActive ? tv.colors.brandWash : tv.colors.surfaceElevated}
                  accent={isActive || isHover ? tv.colors.gold : tv.colors.brand}
                  active={isHover}
                />
              </View>
            );
          })}
        </ScrollView>
      </View>

      {/* 长按文件名气泡：跟随手指，不挡手指（放在架子内侧） */}
      {hover && hover.name ? (
        <View
          pointerEvents="none"
          style={[
            styles.bubble,
            side === 'end' ? styles.bubbleEnd : styles.bubbleStart,
            { top: Math.max(0, Math.min(hover.y - 20, baseRect.height - 34)) },
          ]}
          accessibilityLiveRegion="polite"
        >
          <Text style={styles.bubbleText} numberOfLines={1} ellipsizeMode="middle">
            {hover.name}
          </Text>
        </View>
      ) : null}
    </Animated.View>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  return StyleSheet.create({
    shelf: {
      position: 'absolute',
      borderRadius: 14,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      elevation: tv.isDark ? 0 : 2,
      shadowColor: tv.isDark ? '#09070E' : '#2E243B',
      shadowOpacity: tv.isDark ? 0 : 0.08,
      shadowRadius: 10,
      shadowOffset: { width: 0, height: 3 },
      overflow: 'visible',
    },
    shelfDragging: {
      shadowOpacity: tv.isDark ? 0.18 : 0.18,
      elevation: 6,
    },
    touchArea: { flex: 1 },
    scroll: { flex: 1 },
    bookSlot: {
      position: 'absolute',
      left: SHELF_PADDING,
      width: SHELF_BOOK_WIDTH,
      height: SHELF_BOOK_HEIGHT,
      justifyContent: 'center',
      alignItems: 'center',
    },
    bubble: {
      position: 'absolute',
      maxWidth: 210,
      minHeight: 32,
      paddingHorizontal: 12,
      paddingVertical: 7,
      borderRadius: 10,
      backgroundColor: C.bgCard,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      justifyContent: 'center',
    },
    // 气泡放在架子内侧，不遮住手指所在的书脊。
    bubbleEnd: { right: SHELF_WIDTH + 8 },
    bubbleStart: { left: SHELF_WIDTH + 8 },
    bubbleText: { color: C.text, fontSize: 12, fontWeight: '600' },
  });
}

export { SHELF_BOOK_GAP };
