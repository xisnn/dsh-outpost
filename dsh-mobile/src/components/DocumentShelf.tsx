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
  type GestureResponderEvent,
} from 'react-native';

import { registerShelfLayout } from '../core/useDocumentViewer';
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
  SHELF_LONG_PRESS_SLOP,
  shelfHitIndex,
  shelfBookTop,
  shelfContentHeight,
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
  const visibleHeight = Math.min(shelfContentHeight(Math.max(1, count)), shelfVisibleHeight());
  const contentHeight = shelfContentHeight(count);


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
  const bubbleY = useRef(new Animated.Value(0)).current;
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollRef = useRef<ScrollView>(null);
  const scrollY = useRef(0);
  const scrollStart = useRef(0);
  const moving = useRef<'scroll' | 'drag' | null>(null);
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

  useEffect(() => registerShelfLayout(index => {
    const rect = { ...baseRectRef.current, y: finalYRef.current };
    const height = Math.min(shelfVisibleHeight(), shelfContentHeight(Math.max(entriesRef.current.length, index + 1)));
    const top = shelfBookTop(index);
    const next = Math.max(0, Math.min(top - SHELF_PADDING,
      Math.max(scrollY.current, top + SHELF_BOOK_HEIGHT + SHELF_PADDING - height)));
    scrollY.current = next;
    scrollRef.current?.scrollTo({ y: next, animated: false });
    return bookRectInShelf(rect, index, next);
  }), []);

  const panResponder = useMemo(() => {
    const point = (event: GestureResponderEvent) => {
      const locationX = event.nativeEvent.pageX - baseRectRef.current.x;
      const locationY = event.nativeEvent.pageY - finalYRef.current;
      const index = shelfHitIndex(locationX, locationY, baseRectRef.current.height,
        scrollY.current, entriesRef.current.length);
      return { index, y: locationY, outside: index === null,
        name: index === null ? null : entriesRef.current[index].name };
    };
    const open = (index: number) => onOpenRef.current(entriesRef.current[index],
      bookRectInShelf({ ...baseRectRef.current, y: finalYRef.current }, index, scrollY.current));
    const reset = () => {
      clearLongPressTimer();
      gesture.current = initialShelfGesture;
      moving.current = null;
      setHover(null);
      setDragging(false);
      dragX.setValue(0);
      dragY.setValue(0);
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: event => {
        reset();
        gesture.current = { ...initialShelfGesture, phase: 'pressing' };
        scrollStart.current = scrollY.current;
        const hit = point(event);
        longPressTimer.current = setTimeout(() => {
          gesture.current = { ...enterShelfLongPress(gesture.current, 0), hoverIndex: hit.index };
          bubbleY.setValue(Math.max(0, Math.min(hit.y - 20, baseRectRef.current.height - 34)));
          setHover(hit);
          haptic('longPress');
        }, SHELF_LONG_PRESS_MS);
      },
      onPanResponderMove: (event, g) => {
        if (gesture.current.phase === 'longpress') {
          const hit = point(event);
          if (hit.index !== null && hit.index !== gesture.current.hoverIndex) haptic('tick');
          bubbleY.setValue(Math.max(0, Math.min(hit.y - 20, baseRectRef.current.height - 34)));
          if (hit.index !== gesture.current.hoverIndex || hit.outside !== gesture.current.outside) setHover(hit);
          gesture.current = { ...gesture.current, hoverIndex: hit.index, outside: hit.outside };
          return;
        }
        if (!moving.current) {
          if (Math.hypot(g.dx, g.dy) <= SHELF_LONG_PRESS_SLOP) return;
          clearLongPressTimer();
          const overflow = shelfContentHeight(entriesRef.current.length) > baseRectRef.current.height;
          moving.current = overflow && Math.abs(g.dy) > Math.abs(g.dx) ? 'scroll' : 'drag';
          if (moving.current === 'drag') setDragging(true);
        }
        if (moving.current === 'scroll') {
          const max = shelfContentHeight(entriesRef.current.length) - baseRectRef.current.height;
          scrollY.current = Math.min(max, Math.max(0, scrollStart.current - g.dy));
          scrollRef.current?.scrollTo({ y: scrollY.current, animated: false });
        } else {
          dragX.setValue(g.dx);
          dragY.setValue(g.dy);
        }
      },
      onPanResponderRelease: (event, g) => {
        if (moving.current === 'drag') {
          const snapped = snapShelf({ x: baseRectRef.current.x + g.dx, y: finalYRef.current + g.dy,
            startSide: sideRef.current, viewport: viewportRef.current });
          onPlacementRef.current(snapped.side, Math.max(0, snapped.rect.y - Math.max(10, viewportRef.current.top + 10)));
          haptic('tick');
        } else if (moving.current === null) {
          const { index } = point(event);
          if (index !== null) open(index);
        }
        reset();
      },
      onPanResponderTerminate: reset,
    });
  }, [clearLongPressTimer, dragX, dragY]);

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
      accessibilityLabel={`小书架，已收纳 ${count} 份文档`}
    >
      <View style={styles.touchArea}>
        <ScrollView
          ref={scrollRef}
          style={styles.scroll}
          contentContainerStyle={{ height: contentHeight }}
          showsVerticalScrollIndicator={false}
          scrollEnabled={false}

        >
          {entries.map((entry, index) => {
            const isHover = hover?.index === index;
            const isActive = activeKey != null && entry.key === activeKey;
            return (
              <View
                key={entry.key}
                style={[
                  styles.bookSlot,
                  isHover && !reduceMotion ? { transform: [{ translateX: side === 'end' ? -4 : 4 }] } : null,
                  { top: shelfBookTop(index), height: SHELF_BOOK_HEIGHT },
                  index === count - 1 ? { marginBottom: 0 } : null,
                ]}
                accessible
                accessibilityRole="button"
                accessibilityLabel={`书架文档 ${entry.name}`}
                onAccessibilityTap={() => onOpen(entry, bookRectInShelf({ ...baseRect, y: finalY }, index, scrollY.current))}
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
        <View {...panResponder.panHandlers} style={StyleSheet.absoluteFill} accessible={false} collapsable={false} />
      </View>

      {/* 长按文件名气泡：跟随手指，不挡手指（放在架子内侧） */}
      {hover && hover.name ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.bubble,
            side === 'end' ? styles.bubbleEnd : styles.bubbleStart,
            { width: Math.min(210, viewport.width - SHELF_WIDTH - 30),
              top: 0, transform: [{translateY: bubbleY}] },
          ]}
          accessibilityLiveRegion="polite"
        >
          <Text style={styles.bubbleText} numberOfLines={1} ellipsizeMode="middle">
            {hover.name}
          </Text>
        </Animated.View>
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
