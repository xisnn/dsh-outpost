/**
 * R26.3 悬浮光晕文档查看器（R27.9.9 全格式流畅滚动 + 排版连续多页滑动 + HIG 分段切换）。
 *
 * 与 R25 起的 DocumentViewer 共用同一套真实文件类型处理（md / 文本 / docx / 表格），
 * 并为支持排版的 Office 文档（docx / xlsx / pptx）提供连续纵向多页排版预览：
 *   - 悬浮态约 90% 宽 × 78% 高居中展开，四边带随双品牌 × 亮暗联动的柔光边框，全屏态自动收起；
 *   - 顶栏固定「⋯ + ✕」：点卡片外任意空白处折叠收纳进小书架，✕ 彻底移除引用（源文件不动）；
 *   - 外层浮卡不拦截滚动手势（内部背景盾与内容兄弟分层），确保全格式单指丝滑滚动且点卡片空白不穿透遮罩；
 *   - 排版预览首帧即展示第 1 页、后台顺序加载其余页、支持按真实宽高比自适应、单页重试与每文件缓存；
 *   - 完整遵循 Reduce Motion。
 */
import { useDialog } from './RureaDialog';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  Dimensions,
  Easing,
  Image,
  Modal,
  Pressable as RNPressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type ImageLoadEventData,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { MotionPressable as Pressable } from './MotionPressable';
import { useTheme } from '../design/theme';
import { useMotionPreference } from '../design/motion';
import { haptic } from '../design/haptics';
import { MarkdownView } from './MarkdownView';
import { FileActionSheet, type MoreAction } from './FileActionSheet';
import { docKindOf } from '../core/docx';
import {
  floatingCardRect,
  fullscreenCardRect,
  shelfKeyOf,
  viewerBackAction,
  viewerMenuItems,
  type ShelfRect,
} from '../core/documentShelf';
import { DocxBlocksView, SheetView } from './DocumentPreviewContent';
import { readDocumentPreview, type PreviewState } from '../core/documentPreview';
import {
  BoundedDocumentCache,
  DEFAULT_LAYOUT_ASPECT_RATIO,
  MultiPageLayoutLoader,
  resolveCurrentVisiblePage,
  type LayoutDocumentState,
  type LayoutPageResponse,
  type LayoutPageSlot,
  type PageFrame,
} from '../core/documentLayoutPreview';

type ViewMode = 'layout' | 'text';
type LoadState = PreviewState | { phase: 'layout'; layout: LayoutDocumentState };

// 每文件状态缓存（有界 LRU），排版/正文切换与重开同文档时不闪白、不重复解析。
const layoutDocumentCache = new BoundedDocumentCache<LayoutDocumentState>();
const previewDocumentCache = new BoundedDocumentCache<PreviewState>();

export interface FloatingDocumentViewerProps {
  visible: boolean;
  /** 文件名和本地缓存路径。传入 readBytes 时，uri 用来标识预览来源。 */
  file: { uri: string; name: string } | null;
  /** 可选的 Office 文件 base64 读取器，调用方需保持引用稳定。 */
  readBytes?: () => Promise<string>;
  readLayout?: (page: number) => Promise<LayoutPageResponse>;
  /** ✕：从查看器与书架彻底移除该引用，源文件保留。 */
  onDismiss: () => void;
  /** 折页收纳进小书架（点卡片外空白处触发）。 */
  onStow?: () => void;
  /** 转发（交给系统分享面板）。不传则不显示该项 */
  onShare?: () => void;
  /** 保存到手机。不传则不显示该项 */
  onSave?: () => void;
  /** 读取失败时，由文件卡片重新下载、校验并打开。 */
  onRetry?: () => void;
  /** 展开起点（实际点击位置的屏幕矩形）；不传则从卡片中心淡入。 */
  originRect?: ShelfRect | null;
  /** 当前文档是否已在书架上（已在架上时菜单不再给「收纳到书架」） */
  shelved?: boolean;
  /** 打开 / 全屏切换时通知外部（用于小书架高亮与让位） */
  onFullscreenChange?: (fullscreen: boolean) => void;
}

export function FloatingDocumentViewer({
  visible,
  file,
  readBytes,
  readLayout,
  onDismiss,
  onStow,
  onShare,
  onSave,
  onRetry,
  originRect,
  shelved = false,
  onFullscreenChange,
}: FloatingDocumentViewerProps) {
  const tv = useTheme();
  const dialog = useDialog();
  const insets = useSafeAreaInsets();
  const reduceMotion = useMotionPreference();
  const styles = useMemo(() => makeStyles(tv), [tv]);

  const [state, setState] = useState<LoadState>({ phase: 'loading' });
  const [viewMode, setViewMode] = useState<ViewMode>('layout');
  const [currentPage, setCurrentPage] = useState(1);
  const [sheetIndex, setSheetIndex] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);

  const kind = file ? docKindOf(file.name) : 'unsupported';
  const fsPath = file?.uri.replace(/^file:\/\//, '') ?? '';
  const fileKey = file ? shelfKeyOf(file.uri, file.name) || fsPath : '';
  const canSwitchLayoutMode = Boolean(readLayout && (kind === 'docx' || kind === 'sheet'));
  const useLayoutMode = Boolean(readLayout && (viewMode === 'layout' || !canSwitchLayoutMode));

  const layoutLoaderRef = useRef<MultiPageLayoutLoader | null>(null);
  const pageFramesRef = useRef<Record<number, PageFrame>>({});
  const layoutViewportHeightRef = useRef(0);

  // 切换文档或重新打开时回到默认模式与第 1 页。
  useEffect(() => {
    setViewMode('layout');
    setCurrentPage(1);
    setSheetIndex(0);
    pageFramesRef.current = {};
  }, [fileKey, visible]);

  // ── 内容加载：排版走多页顺序加载器，正文与非 Office 走统一 readDocumentPreview ──
  useEffect(() => {
    if (!visible || !fsPath) return;
    let alive = true;

    if (useLayoutMode && readLayout) {
      pageFramesRef.current = {};
      setCurrentPage(1);
      const loader = new MultiPageLayoutLoader({
        fileKey,
        readLayout,
        cache: layoutDocumentCache,
        onChange: (nextLayout) => {
          if (!alive) return;
          if (nextLayout.status === 'loading') {
            setState({ phase: 'loading' });
          } else if (nextLayout.status === 'error') {
            setState({ phase: 'error', message: nextLayout.error ?? '排版预览加载失败' });
          } else {
            setState({ phase: 'layout', layout: nextLayout });
          }
        },
      });
      layoutLoaderRef.current = loader;
      void loader.start();

      return () => {
        alive = false;
        loader.cancel();
        if (layoutLoaderRef.current === loader) layoutLoaderRef.current = null;
      };
    }

    layoutLoaderRef.current = null;
    const cachedPreview = fileKey ? previewDocumentCache.get(fileKey) : undefined;
    if (cachedPreview && cachedPreview.phase !== 'loading' && cachedPreview.phase !== 'error') {
      setState(cachedPreview);
      return () => {
        alive = false;
      };
    }

    setState({ phase: 'loading' });
    setSheetIndex(0);

    void (async () => {
      try {
        const preview = await readDocumentPreview(kind, fsPath, readBytes, () => alive);
        if (alive && preview) {
          if (fileKey && preview.phase !== 'loading' && preview.phase !== 'error') {
            previewDocumentCache.set(fileKey, preview);
          }
          setState(preview);
        }
      } catch (e) {
        if (alive) {
          setState({ phase: 'error', message: e instanceof Error ? e.message : '读取失败' });
        }
      }
    })();

    return () => {
      alive = false;
    };
  }, [visible, fsPath, fileKey, kind, readBytes, readLayout, useLayoutMode]);

  const handleModeChange = useCallback((next: ViewMode) => {
    setViewMode((prev) => {
      if (prev === next) return prev;
      haptic('tick');
      return next;
    });
  }, []);

  const handlePageImageLoad = useCallback((pageNum: number, e: NativeSyntheticEvent<ImageLoadEventData>) => {
    const src = e.nativeEvent?.source;
    if (src?.width && src?.height) {
      layoutLoaderRef.current?.recordPageAspectRatio(pageNum, src.width, src.height);
    }
  }, []);

  const handlePageLayout = useCallback((pageNum: number, e: LayoutChangeEvent) => {
    const { y, height } = e.nativeEvent.layout;
    pageFramesRef.current[pageNum] = { y, height };
  }, []);

  const handleLayoutScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const loader = layoutLoaderRef.current;
    const totalPages = loader?.getState().totalPages ?? 1;
    const { contentOffset, layoutMeasurement, contentSize } = e.nativeEvent;
    const viewportH = layoutMeasurement.height || layoutViewportHeightRef.current;
    const nextPage = resolveCurrentVisiblePage({
      scrollY: contentOffset.y,
      viewportHeight: viewportH,
      contentHeight: contentSize.height,
      pageFrames: pageFramesRef.current,
      totalPages,
    });
    setCurrentPage((prev) => (prev === nextPage ? prev : nextPage));
    loader?.extendForVisiblePage(nextPage);
  }, []);

  const handleRetryPage = useCallback((pageNum: number) => {
    haptic('tick');
    void layoutLoaderRef.current?.retryPage(pageNum);
  }, []);

  const handleRetryDocument = useCallback(() => {
    if (fileKey) {
      layoutDocumentCache.delete(fileKey);
      previewDocumentCache.delete(fileKey);
    }
    if (useLayoutMode && layoutLoaderRef.current) {
      void layoutLoaderRef.current.start();
      return;
    }
    onRetry?.();
  }, [fileKey, onRetry, useLayoutMode]);

  // ── 展开 / 折叠动画：从点击位置拓开到屏幕正中 ──
  const windowDims = Dimensions.get('window');
  const floatRect = useMemo(
    () => floatingCardRect({ width: windowDims.width, height: windowDims.height }, { top: insets.top, bottom: insets.bottom }),
    [windowDims.height, windowDims.width, insets.bottom, insets.top],
  );
  const fullRect = useMemo(
    () => fullscreenCardRect({ width: windowDims.width, height: windowDims.height }),
    [windowDims.height, windowDims.width],
  );
  const targetRect = fullscreen ? fullRect : floatRect;

  const progress = useRef(new Animated.Value(0)).current;
  const fullscreenProgress = useRef(new Animated.Value(0)).current;
  const [rendered, setRendered] = useState(visible);

  useEffect(() => {
    if (visible) {
      setRendered(true);
      if (reduceMotion) {
        progress.setValue(1);
        return;
      }
      progress.setValue(0);
      Animated.timing(progress, {
        toValue: 1,
        duration: 260,
        easing: Easing.bezier(0.32, 0.72, 0, 1),
        useNativeDriver: true,
      }).start();
      return;
    }
    if (!rendered) return;
    if (reduceMotion) {
      progress.setValue(0);
      setRendered(false);
      setState({ phase: 'loading' });
      return;
    }
    const closing = Animated.timing(progress, {
      toValue: 0,
      duration: 200,
      easing: Easing.bezier(0.32, 0.72, 0, 1),
      useNativeDriver: true,
    });
    closing.start(({ finished }) => {
      if (finished) {
        setRendered(false);
        setState({ phase: 'loading' });
      }
    });
    return () => closing.stop();
  }, [progress, reduceMotion, rendered, visible]);

  useEffect(() => {
    if (reduceMotion) {
      fullscreenProgress.setValue(fullscreen ? 1 : 0);
      return;
    }
    Animated.timing(fullscreenProgress, {
      toValue: fullscreen ? 1 : 0,
      duration: 240,
      easing: Easing.bezier(0.32, 0.72, 0, 1),
      useNativeDriver: true,
    }).start();
  }, [fullscreen, fullscreenProgress, reduceMotion]);

  // 打开新文档时回到悬浮态
  useEffect(() => {
    if (!visible) return;
    setFullscreen(false);
    setMenuOpen(false);
  }, [visible, fsPath]);

  useEffect(() => {
    onFullscreenChange?.(fullscreen);
  }, [fullscreen, onFullscreenChange]);

  const setFullscreenMode = useCallback((next: boolean) => {
    setFullscreen(next);
    haptic('tick');
  }, []);

  // 从点击位置拓开：起点是 originRect，终点是 targetRect。
  const fromRect = originRect ?? {
    x: targetRect.x + targetRect.width / 2 - 24,
    y: targetRect.y + targetRect.height / 2 - 24,
    width: 48,
    height: 48,
  };

  const cardScaleX = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [Math.max(0.08, fromRect.width / Math.max(1, targetRect.width)), 1],
  });
  const cardScaleY = progress.interpolate({
    inputRange: [0, 1],
    outputRange: [Math.max(0.08, fromRect.height / Math.max(1, targetRect.height)), 1],
  });
  // 以目标矩形中心为锚点缩放；起点中心相对目标中心的偏移用 translate 补偿。
  const centerDx = (fromRect.x + fromRect.width / 2) - (targetRect.x + targetRect.width / 2);
  const centerDy = (fromRect.y + fromRect.height / 2) - (targetRect.y + targetRect.height / 2);
  const cardTranslateX = progress.interpolate({ inputRange: [0, 1], outputRange: [centerDx, 0] });
  const cardTranslateY = progress.interpolate({ inputRange: [0, 1], outputRange: [centerDy, 0] });
  const cardOpacity = progress.interpolate({ inputRange: [0, 0.5, 1], outputRange: [0, 0.85, 1] });
  const scrimOpacity = progress.interpolate({ inputRange: [0, 1], outputRange: [0, 1] });
  // 全屏态自动收起光晕。
  const glowOpacity = fullscreenProgress.interpolate({ inputRange: [0, 1], outputRange: [1, 0] });

  const title = file?.name ?? '';

  const menuActions: MoreAction[] = useMemo(() => {
    const items = viewerMenuItems({
      fullscreen,
      hasShare: Boolean(onShare),
      hasSave: Boolean(onSave),
      shelved,
    });
    return items.map((item) => ({
      key: item.key,
      label: item.label,
      hint: item.hint,
      icon:
        item.key === 'fullscreen' ? '⤢'
          : item.key === 'exitFullscreen' ? '⤡'
            : item.key === 'shelve' ? '▤'
              : item.key === 'share' ? '↗'
                : '⤓',
    }));
  }, [fullscreen, onSave, onShare, shelved]);

  const onPickMenu = useCallback((key: string) => {
    setMenuOpen(false);
    if (key === 'fullscreen') setFullscreenMode(true);
    else if (key === 'exitFullscreen') setFullscreenMode(false);
    else if (key === 'shelve') onStow?.();
    else if (key === 'share' || key === 'save') {
      const action = key === 'share' ? onShare : onSave;
      void Promise.resolve().then(() => action?.()).catch(error => dialog('文档操作失败', String(error)));
    }
  }, [dialog, onSave, onShare, onStow, setFullscreenMode]);

  // 点卡片外空白处：折页折叠收进小书架（悬浮态）；全屏态先退回悬浮态。
  const onBackdropPress = useCallback(() => {
    if (fullscreen) {
      setFullscreenMode(false);
      return;
    }
    if (onStow) onStow();
    else onDismiss();
  }, [fullscreen, onDismiss, onStow, setFullscreenMode]);

  if (!file || !rendered) return null;

  const bottomPadding = (fullscreen ? insets.bottom : 0) + 24;

  return (
    <Modal
      visible={rendered}
      transparent
      animationType="none"
      statusBarTranslucent
      onRequestClose={() => {
        if (viewerBackAction(fullscreen) === 'exitFullscreen') setFullscreenMode(false);
        else onBackdropPress();
      }}
    >
      <View style={styles.root}>
        {/* 背景柔和压暗：点它折叠收纳 */}
        <RNPressable
          style={StyleSheet.absoluteFill}
          onPress={onBackdropPress}
          accessibilityRole="button"
          accessibilityLabel={fullscreen ? '退出全屏' : '收纳到书架'}
        >
          <Animated.View
            pointerEvents="none"
            style={[StyleSheet.absoluteFill, { backgroundColor: tv.colors.scrim, opacity: scrimOpacity }]}
          />
        </RNPressable>

        {/* 浮卡本体：不声明父级 responder，避免抢占内部 ScrollView 滚动手势 */}
        <Animated.View
          style={[
            styles.card,
            {
              left: targetRect.x,
              top: targetRect.y,
              width: targetRect.width,
              height: targetRect.height,
              borderRadius: fullscreen ? 0 : tv.radius.xl,
              opacity: cardOpacity,
              transform: [{ translateX: cardTranslateX }, { translateY: cardTranslateY }, { scaleX: cardScaleX }, { scaleY: cardScaleY }],
            },
          ]}
        >
          {/* 卡片底层静态防穿透盾（与内容兄弟分层，绝不拦截 ScrollView / SheetView 手势） */}
          <RNPressable
            style={StyleSheet.absoluteFill}
            onPress={() => {}}
            accessible={false}
          />

          {/* 标题行：文件名 + 「⋯ + ✕」 */}
          <View style={[styles.topBar, { paddingTop: fullscreen ? insets.top + 6 : 10 }]}>
            <Text style={styles.title} numberOfLines={1} ellipsizeMode="middle" accessibilityLabel={title}>
              {title}
            </Text>
            <Pressable
              onPress={() => setMenuOpen(true)}
              hitSlop={12}
              style={styles.topBtn}
              accessibilityRole="button"
              accessibilityLabel="更多文档操作"
            >
              <Text style={styles.moreText}>⋯</Text>
            </Pressable>
            <Pressable
              onPress={onDismiss}
              hitSlop={12}
              style={styles.topBtn}
              accessibilityRole="button"
              accessibilityLabel="关闭并从书架移除"
            >
              <Text style={styles.closeText}>✕</Text>
            </Pressable>
          </View>

          {canSwitchLayoutMode ? (
            <DocumentViewModeToggle mode={viewMode} onChange={handleModeChange} styles={styles} />
          ) : null}

          {/* 内容 */}
          {state.phase === 'loading' ? (
            <View style={styles.center}>
              <ActivityIndicator size="large" color={tv.colors.accent} />
              <Text style={styles.hint} accessibilityLiveRegion="polite">正在打开…</Text>
            </View>
          ) : state.phase === 'error' ? (
            <View style={styles.center}>
              <Text style={styles.errorIcon}>⚠</Text>
              <Text style={styles.errorText} role="alert" accessibilityLiveRegion="assertive">{state.message}</Text>
              {onRetry || useLayoutMode ? (
                <Pressable
                  onPress={handleRetryDocument}
                  accessibilityRole="button"
                  accessibilityLabel={useLayoutMode ? '重新加载排版预览' : '重新下载并打开文档'}
                  style={styles.retryBtn}
                >
                  <Text style={styles.retryText}>{useLayoutMode ? '重新加载排版' : '重新下载并打开'}</Text>
                </Pressable>
              ) : null}
            </View>
          ) : state.phase === 'layout' ? (
            <LayoutPagesView
              layout={state.layout}
              currentPage={currentPage}
              bottomPadding={bottomPadding}
              indicatorBottom={Math.max(12, (fullscreen ? insets.bottom : 0) + 10)}
              accentColor={tv.colors.accent}
              styles={styles}
              onViewportHeight={(h) => { layoutViewportHeightRef.current = h; }}
              onScroll={handleLayoutScroll}
              onPageLayout={handlePageLayout}
              onPageImageLoad={handlePageImageLoad}
              onRetryPage={handleRetryPage}
              onRequestPage={(p) => layoutLoaderRef.current?.extendForVisiblePage(p)}
            />
          ) : state.phase === 'md' ? (
            <ScrollView
              style={styles.scroll}
              nestedScrollEnabled
              showsVerticalScrollIndicator
              contentContainerStyle={{ paddingBottom: bottomPadding }}
            >
              <MarkdownView text={state.text} />
            </ScrollView>
          ) : state.phase === 'text' ? (
            <ScrollView
              style={styles.scroll}
              nestedScrollEnabled
              showsVerticalScrollIndicator
              contentContainerStyle={{ padding: tv.layout.screenPadding, paddingBottom: bottomPadding }}
            >
              <Text accessible accessibilityLabel={state.text || '文件为空'} selectable style={styles.mono}>
                {state.text || '文件为空'}
              </Text>
            </ScrollView>
          ) : state.phase === 'docx' ? (
            <ScrollView
              style={styles.scroll}
              nestedScrollEnabled
              showsVerticalScrollIndicator
              contentContainerStyle={{ paddingBottom: bottomPadding }}
            >
              <DocxBlocksView blocks={state.blocks} />
            </ScrollView>
          ) : (
            <SheetView
              sheets={state.sheets}
              index={sheetIndex}
              onIndex={setSheetIndex}
              bottomInset={fullscreen ? insets.bottom : 0}
            />
          )}

          {/* 四边柔光：置于内容之上（pointerEvents="none"），保证四边圆角描边连续不断裂，全屏态自动收起 */}
          {!fullscreen ? (
            <Animated.View
              pointerEvents="none"
              style={[
                styles.glow,
                {
                  borderColor: tv.colors.brand,
                  shadowColor: tv.colors.brand,
                  opacity: glowOpacity,
                },
              ]}
            />
          ) : null}
        </Animated.View>

        {/* 「⋯」圆角轻浮层 */}
        <FileActionSheet
          visible={menuOpen}
          title={title}
          actions={menuActions}
          onPick={onPickMenu}
          onClose={() => setMenuOpen(false)}
        />
      </View>
    </Modal>
  );
}

const MODE_OPTIONS: ReadonlyArray<{ value: ViewMode; label: string; accessibilityLabel: string }> = [
  { value: 'layout', label: '排版', accessibilityLabel: '切换到排版预览' },
  { value: 'text', label: '正文', accessibilityLabel: '切换到正文视图' },
];

function DocumentViewModeToggle({
  mode,
  onChange,
  styles,
}: {
  mode: ViewMode;
  onChange: (next: ViewMode) => void;
  styles: ReturnType<typeof makeStyles>;
}) {
  return (
    <View style={styles.modeBar}>
      <View style={styles.modeTrack} accessibilityRole="tablist">
        {MODE_OPTIONS.map((opt) => {
          const selected = mode === opt.value;
          return (
            <Pressable
              key={opt.value}
              onPress={() => onChange(opt.value)}
              hitSlop={4}
              accessibilityRole="tab"
              accessibilityLabel={opt.accessibilityLabel}
              accessibilityState={{ selected }}
              style={[styles.modeSegment, selected ? styles.modeSegmentActive : null]}
            >
              <Text
                style={[styles.modeSegmentText, selected ? styles.modeSegmentTextActive : null]}
                numberOfLines={1}
              >
                {opt.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

function LayoutPagesView({
  layout,
  currentPage,
  bottomPadding,
  indicatorBottom,
  accentColor,
  styles,
  onViewportHeight,
  onScroll,
  onPageLayout,
  onPageImageLoad,
  onRetryPage,
  onRequestPage,
}: {
  layout: LayoutDocumentState;
  currentPage: number;
  bottomPadding: number;
  indicatorBottom: number;
  accentColor: string;
  styles: ReturnType<typeof makeStyles>;
  onViewportHeight: (height: number) => void;
  onScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) => void;
  onPageLayout: (page: number, e: LayoutChangeEvent) => void;
  onPageImageLoad: (page: number, e: NativeSyntheticEvent<ImageLoadEventData>) => void;
  onRetryPage: (page: number) => void;
  onRequestPage: (page: number) => void;
}) {
  return (
    <View
      style={styles.layoutStage}
      onLayout={(e) => onViewportHeight(e.nativeEvent.layout.height)}
    >
      <ScrollView
        style={styles.scroll}
        nestedScrollEnabled
        showsVerticalScrollIndicator
        scrollEventThrottle={64}
        onScroll={onScroll}
        contentContainerStyle={[styles.layoutListContent, { paddingBottom: bottomPadding + 16 }]}
      >
        {layout.pages.map((slot) => (
          <LayoutPageCard
            key={slot.page}
            slot={slot}
            totalPages={layout.totalPages}
            accentColor={accentColor}
            styles={styles}
            onLayout={(e) => onPageLayout(slot.page, e)}
            onImageLoad={(e) => onPageImageLoad(slot.page, e)}
            onRetry={() => onRetryPage(slot.page)}
            onRequest={() => onRequestPage(slot.page)}
          />
        ))}
      </ScrollView>

      {layout.totalPages > 1 ? (
        <View
          pointerEvents="none"
          style={[styles.pageFloatingPill, { bottom: indicatorBottom }]}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <Text style={styles.pageFloatingPillText}>
            {currentPage} / {layout.totalPages}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const LayoutPageCard = React.memo(function LayoutPageCard({
  slot,
  totalPages,
  accentColor,
  styles,
  onLayout,
  onImageLoad,
  onRetry,
  onRequest,
}: {
  slot: LayoutPageSlot;
  totalPages: number;
  accentColor: string;
  styles: ReturnType<typeof makeStyles>;
  onLayout: (e: LayoutChangeEvent) => void;
  onImageLoad: (e: NativeSyntheticEvent<ImageLoadEventData>) => void;
  onRetry: () => void;
  onRequest: () => void;
}) {
  const aspectRatio = slot.aspectRatio ?? DEFAULT_LAYOUT_ASPECT_RATIO;

  return (
    <View style={styles.pageItem} onLayout={onLayout}>
      <View style={styles.pageCard}>
        {slot.status === 'ready' && slot.image ? (
          <Image
            resizeMode="contain"
            accessibilityLabel={`第${slot.page}页排版预览`}
            source={{ uri: slot.image }}
            onLoad={onImageLoad}
            style={[styles.pageImage, { aspectRatio }]}
          />
        ) : slot.status === 'error' ? (
          <View style={[styles.pagePlaceholder, { aspectRatio }]}>
            <Text style={styles.pageErrorTitle}>第 {slot.page} 页加载失败</Text>
            {slot.error ? <Text style={styles.pageErrorDesc}>{slot.error}</Text> : null}
            <Pressable
              onPress={onRetry}
              accessibilityRole="button"
              accessibilityLabel={`重试加载第${slot.page}页`}
              style={styles.pageRetryBtn}
            >
              <Text style={styles.pageRetryText}>点击重试</Text>
            </Pressable>
          </View>
        ) : (
          <Pressable
            onPress={onRequest}
            disabled={slot.status === 'loading'}
            accessibilityRole="button"
            accessibilityLabel={`第${slot.page}页${slot.status === 'loading' ? '正在加载' : '点击立即加载'}`}
            style={[styles.pagePlaceholder, { aspectRatio }]}
          >
            <View style={styles.skeletonLines} pointerEvents="none">
              <View style={[styles.skeletonBar, styles.skeletonBarTitle]} />
              <View style={[styles.skeletonBar, styles.skeletonBarFull]} />
              <View style={[styles.skeletonBar, styles.skeletonBarMedium]} />
              <View style={[styles.skeletonBar, styles.skeletonBarShort]} />
            </View>
            <View style={styles.skeletonFoot} pointerEvents="none">
              {slot.status === 'loading' ? (
                <ActivityIndicator size="small" color={accentColor} />
              ) : null}
              <Text style={styles.pageSkeletonCaption}>
                {slot.status === 'loading' ? `正在加载第 ${slot.page} 页…` : `第 ${slot.page} 页准备中`}
              </Text>
            </View>
          </Pressable>
        )}
      </View>

      <View style={styles.pageFooter}>
        <Text style={styles.pageNumberLabel}>
          {slot.page} / {totalPages}
        </Text>
      </View>
    </View>
  );
});

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  const shadowColor = tv.isDark ? '#09070E' : '#2E243B';
  return StyleSheet.create({
    root: { flex: 1 },
    scroll: { flex: 1 },
    card: {
      position: 'absolute',
      backgroundColor: C.bg,
      overflow: 'hidden',
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      elevation: 12,
      shadowColor,
      shadowOpacity: tv.isDark ? 0.5 : 0.2,
      shadowRadius: 24,
      shadowOffset: { width: 0, height: 10 },
    },
    // 四边柔光：一圈品牌色半透明描边 + 同色外发光。
    glow: {
      position: 'absolute',
      left: 0,
      right: 0,
      top: 0,
      bottom: 0,
      borderRadius: tv.radius.xl,
      borderWidth: 1.4,
      shadowOpacity: 0.55,
      shadowRadius: 16,
      shadowOffset: { width: 0, height: 0 },
      elevation: 0,
    },
    topBar: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 10,
      paddingBottom: 8,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: C.border,
    },
    title: {
      flex: 1,
      color: C.text,
      fontSize: tv.type.base,
      fontWeight: tv.weight.medium,
      marginRight: 6,
    },
    topBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
    moreText: { fontSize: 22, color: C.accent, lineHeight: 24, marginTop: -6 },
    closeText: { fontSize: 17, color: C.accent, lineHeight: 22 },
    // Apple HIG 紧凑分段胶囊（「排版 | 正文」）
    modeBar: {
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 14,
      paddingVertical: 7,
      backgroundColor: C.bg,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: C.border,
    },
    modeTrack: {
      flexDirection: 'row',
      alignItems: 'center',
      padding: 3,
      borderRadius: tv.radius.pill,
      backgroundColor: tv.isDark ? C.bgRaised : C.fillControl,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    modeSegment: {
      minHeight: 36,
      minWidth: 76,
      paddingHorizontal: 16,
      borderRadius: tv.radius.pill,
      alignItems: 'center',
      justifyContent: 'center',
    },
    modeSegmentActive: {
      backgroundColor: tv.isDark ? C.bgHover : C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      shadowColor,
      shadowOpacity: tv.isDark ? 0.28 : 0.08,
      shadowRadius: 4,
      shadowOffset: { width: 0, height: 1 },
      elevation: 1,
    },
    modeSegmentText: {
      color: C.textSecondary,
      fontSize: tv.type.xs,
      fontWeight: tv.weight.medium,
      includeFontPadding: false,
    },
    modeSegmentTextActive: {
      color: C.text,
      fontWeight: tv.weight.semibold,
    },
    // 连续多页排版画布
    layoutStage: {
      flex: 1,
      backgroundColor: tv.isDark ? C.bg : C.bgCard,
    },
    layoutListContent: {
      paddingHorizontal: 12,
      paddingTop: 12,
      gap: 14,
    },
    pageItem: {
      width: '100%',
    },
    pageCard: {
      width: '100%',
      borderRadius: tv.radius.md,
      backgroundColor: tv.isDark ? C.surfaceElevated : C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      overflow: 'hidden',
      shadowColor,
      shadowOpacity: tv.isDark ? 0.34 : 0.09,
      shadowRadius: 8,
      shadowOffset: { width: 0, height: 2 },
      elevation: 2,
    },
    pageImage: {
      width: '100%',
      backgroundColor: '#FFFFFF',
    },
    pagePlaceholder: {
      width: '100%',
      backgroundColor: tv.isDark ? C.bgRaised : C.surfaceElevated,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 22,
      paddingVertical: 20,
    },
    skeletonLines: {
      width: '100%',
      gap: 12,
      marginBottom: 24,
    },
    skeletonBar: {
      height: 10,
      borderRadius: 5,
      backgroundColor: C.fillControl,
    },
    skeletonBarTitle: { width: '48%', height: 13 },
    skeletonBarFull: { width: '92%' },
    skeletonBarMedium: { width: '78%' },
    skeletonBarShort: { width: '60%' },
    skeletonFoot: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
    },
    pageSkeletonCaption: {
      color: C.textTertiary,
      fontSize: tv.type.xs,
    },
    pageErrorTitle: {
      color: C.text,
      fontSize: tv.type.sm,
      fontWeight: tv.weight.medium,
      textAlign: 'center',
    },
    pageErrorDesc: {
      color: C.textTertiary,
      fontSize: tv.type.xs,
      textAlign: 'center',
      marginTop: 4,
    },
    pageRetryBtn: {
      marginTop: 12,
      minHeight: 38,
      paddingHorizontal: 14,
      paddingVertical: 8,
      borderRadius: tv.radius.pill,
      backgroundColor: C.fillControl,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      alignItems: 'center',
      justifyContent: 'center',
    },
    pageRetryText: {
      color: C.accent,
      fontSize: tv.type.xs,
      fontWeight: tv.weight.semibold,
    },
    pageFooter: {
      flexDirection: 'row',
      justifyContent: 'flex-end',
      paddingTop: 5,
      paddingHorizontal: 4,
    },
    pageNumberLabel: {
      color: C.textTertiary,
      fontSize: tv.type.micro,
      fontVariant: ['tabular-nums'],
    },
    pageFloatingPill: {
      position: 'absolute',
      right: 14,
      paddingHorizontal: 10,
      paddingVertical: 4,
      borderRadius: tv.radius.pill,
      backgroundColor: tv.isDark ? C.bgOverlay : C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      shadowColor,
      shadowOpacity: tv.isDark ? 0.35 : 0.12,
      shadowRadius: 6,
      shadowOffset: { width: 0, height: 2 },
      elevation: 3,
    },
    pageFloatingPillText: {
      color: C.textSecondary,
      fontSize: tv.type.xs,
      fontWeight: tv.weight.medium,
      fontVariant: ['tabular-nums'],
      includeFontPadding: false,
    },
    center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
    hint: { color: C.textTertiary, fontSize: tv.type.sm, marginTop: 10, textAlign: 'center' },
    errorIcon: { fontSize: 40, color: C.danger, marginBottom: 10 },
    errorText: { color: C.text, fontSize: tv.type.sm, textAlign: 'center' },
    retryBtn: {
      marginTop: tv.space.md,
      minHeight: 44,
      paddingHorizontal: tv.space.md,
      paddingVertical: tv.space.sm,
      justifyContent: 'center',
      borderRadius: tv.radius.sm,
      backgroundColor: C.bgCard,
    },
    retryText: { color: C.accent, fontSize: tv.type.sm, textAlign: 'center' },
    mono: { color: C.text, fontFamily: 'monospace', fontSize: tv.type.sm, lineHeight: 23 },
  });
}

export function __clearDocumentViewerCachesForTests(): void {
  layoutDocumentCache.clear();
  previewDocumentCache.clear();
}

export type { LayoutChangeEvent };
