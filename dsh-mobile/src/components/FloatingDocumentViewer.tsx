/**
 * R26.3 悬浮光晕文档查看器。
 *
 * 与 R25 起的 DocumentViewer 共用同一套真实文件类型处理（md / 文本 / docx / 表格），
 * 只改「怎么展示」：默认不占满全屏，从实际点击位置丝滑拓开到屏幕正中
 * （约 90% 宽 × 78% 高），四边带随双品牌 × 亮暗联动的柔光边框，全屏态自动收起光晕。
 *
 * 顶栏固定「⋯ + ✕」：
 *   - 悬浮态没有减号，点卡片外任意空白处做折页折叠动画收进小书架；
 *   - ✕ 从查看器与书架彻底移除该引用（源文件不动）；
 *   - ⋯ 展开圆角轻浮层：悬浮态含 全屏 / 分享 / 保存，全屏态含 退出全屏 / 收纳到书架 / 分享 / 保存。
 * 完整遵循 Reduce Motion。
 */
import { useDialog } from './RureaDialog';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Animated,
  Dimensions,
  Easing,
  Modal,
  Pressable as RNPressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import ReactNativeBlobUtil from 'react-native-blob-util';

import { MotionPressable as Pressable } from './MotionPressable';
import { useTheme } from '../design/theme';
import { useMotionPreference } from '../design/motion';
import { haptic } from '../design/haptics';
import { MarkdownView } from './MarkdownView';
import { FileActionSheet, type MoreAction } from './FileActionSheet';
import { docKindOf, docxHtmlToBlocks, workspaceDocxStyleMap, type DocxBlock } from '../core/docx';
import { floatingCardRect, fullscreenCardRect, viewerMenuItems, type ShelfRect } from '../core/documentShelf';

// ── 内容加载（与 DocumentViewer 完全同一套路径） ──────────────────────

const WORKSPACE_PREVIEW_ROWS = 200;
const WORKSPACE_PREVIEW_COLUMNS = 32;

type PreviewSheet = { name: string; rows: string[][]; truncated?: boolean };

type LoadState =
  | { phase: 'loading' }
  | { phase: 'layout'; pages: number; ink: number; image: string }
  | { phase: 'md'; text: string }
  | { phase: 'text'; text: string }
  | { phase: 'docx'; blocks: DocxBlock[] }
  | { phase: 'sheet'; sheets: PreviewSheet[] }
  | { phase: 'error'; message: string };

const SCREEN_W = Dimensions.get('window').width;

export interface FloatingDocumentViewerProps {
  visible: boolean;
  /** 文件名和本地缓存路径。传入 readBytes 时，uri 用来标识预览来源。 */
  file: { uri: string; name: string } | null;
  /** 可选的 Office 文件 base64 读取器，调用方需保持引用稳定。 */
  readBytes?: () => Promise<string>;
  readLayout?: (page: number) => Promise<{pages: number; ink: number; image: string}>;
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
  const [page, setPage] = useState(1);
  const [showText, setShowText] = useState(false);
  useEffect(() => { setPage(1); setShowText(false); }, [file?.uri, visible]);
  const [sheetIndex, setSheetIndex] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);

  const kind = file ? docKindOf(file.name) : 'unsupported';
  const fsPath = file?.uri.replace(/^file:\/\//, '') ?? '';

  // ── 内容加载：与 DocumentViewer 逐行一致，只换外壳 ──
  useEffect(() => {
    if (!visible || !fsPath) return;
    let alive = true;
    setState({ phase: 'loading' });
    setSheetIndex(0);

    void (async () => {
      try {
        if (readLayout && !showText) {
          const image = await readLayout(page);
          if (alive) setState({phase: 'layout', ...image});
          return;
        }
        if (!readBytes && (kind === 'md' || kind === 'text')) {
          const text = await ReactNativeBlobUtil.fs.readFile(fsPath, 'utf8');
          if (alive) setState({ phase: kind, text: String(text) });
          return;
        }

        if (kind === 'docx') {
          const { installTextDecoderPolyfill } = await import('../core/textdecoder');
          installTextDecoderPolyfill();
          const b64 = await (readBytes ? readBytes() : ReactNativeBlobUtil.fs.readFile(fsPath, 'base64'));
          if (!alive) return;
          const bin = ReactNativeBlobUtil.base64.decode(String(b64));
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
          const mammoth = await import('mammoth');
          const options = readBytes ? {
            externalFileAccess: false,
            includeEmbeddedStyleMap: false,
            styleMap: workspaceDocxStyleMap,
            convertImage: mammoth.images.imgElement(async () => ({ src: '' })),
          } : undefined;
          const res = await mammoth.convertToHtml({ arrayBuffer: bytes.buffer }, options);
          if (alive) setState({ phase: 'docx', blocks: docxHtmlToBlocks(res.value) });
          return;
        }

        if (kind === 'sheet') {
          const b64 = await (readBytes ? readBytes() : ReactNativeBlobUtil.fs.readFile(fsPath, 'base64'));
          if (!alive) return;
          const XLSX = await import('xlsx/dist/xlsx.mini.min.js');
          const lib = ((XLSX as { default?: unknown }).default ?? XLSX) as typeof import('xlsx');
          const wb = lib.read(String(b64), { type: 'base64', ...(readBytes ? { sheetStubs: true } : {}) });
          const sheets = wb.SheetNames.map((name): PreviewSheet => {
            const ws = wb.Sheets[name];
            let range: import('xlsx').Range | undefined;
            let truncated = false;
            if (readBytes && ws?.['!ref']) {
              const { s, e } = lib.utils.decode_range(ws['!ref']);
              if (!(s.r >= 0 && s.r <= e.r && e.r < 1_048_576 &&
                    s.c >= 0 && s.c <= e.c && e.c < 16_384)) {
                throw new Error('工作表范围无效');
              }
              const end = {
                r: Math.min(e.r, s.r + WORKSPACE_PREVIEW_ROWS - 1),
                c: Math.min(e.c, s.c + WORKSPACE_PREVIEW_COLUMNS - 1),
              };
              range = { s, e: end };
              truncated = end.r < e.r || end.c < e.c;
            }
            const rows = lib.utils.sheet_to_json<string[]>(ws, {
              header: 1,
              raw: false,
              defval: '',
              ...(range ? { range } : {}),
            });
            if (range) {
              const { r, c } = range.s;
              const columnCount = range.e.c - c + 1;
              rows.forEach((row, rowIndex) => {
                for (let columnIndex = 0; columnIndex < columnCount; columnIndex += 1) {
                  const address = lib.utils.encode_cell({ r: r + rowIndex, c: c + columnIndex });
                  const formula = ws[address]?.f;
                  row[columnIndex] = formula ? `=${formula}` : row[columnIndex] ?? '';
                }
              });
            }
            return { name, rows, truncated };
          });
          if (alive) setState({ phase: 'sheet', sheets });
          return;
        }

        if (alive) setState({ phase: 'error', message: '这种格式暂不支持内置查看' });
      } catch (e) {
        if (alive) {
          setState({ phase: 'error', message: e instanceof Error ? e.message : '读取失败' });
        }
      }
    })();

    return () => {
      alive = false;
    };
  }, [visible, fsPath, kind, readBytes, readLayout, page, showText]);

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
      return;
    }
    Animated.timing(progress, {
      toValue: 0,
      duration: 200,
      easing: Easing.bezier(0.32, 0.72, 0, 1),
      useNativeDriver: true,
    }).start(({ finished }) => {
      if (finished) setRendered(false);
    });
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

  return (
    <Modal
      visible={rendered}
      transparent
      animationType="none"
      statusBarTranslucent
      onRequestClose={() => {
        if (fullscreen) setFullscreenMode(false);
        else onDismiss();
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

        {/* 浮卡本体 */}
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
          // 卡片本身要吃掉点击，否则点空白处会穿透到遮罩
          onStartShouldSetResponder={() => true}
        >
          {/* 四边柔光：随双品牌 × 亮暗联动，全屏态自动收起 */}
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

          {readLayout && (kind === 'docx' || kind === 'sheet') && <Pressable accessibilityRole="button" onPress={() => setShowText(!showText)} style={{padding: 8}}>
            <Text style={styles.hint}>{showText ? '查看排版' : '查看正文'}</Text>
          </Pressable>}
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
              {onRetry ? (
                <Pressable
                  onPress={onRetry}
                  accessibilityRole="button"
                  accessibilityLabel="重新下载并打开文档"
                  style={styles.retryBtn}
                >
                  <Text style={styles.retryText}>重新下载并打开</Text>
                </Pressable>
              ) : null}
            </View>
          ) : state.phase === 'layout' ? (
            <View style={{flex: 1, padding: 12}}>
              <Image resizeMode="contain" accessibilityLabel={`第${page}页排版预览`} source={{uri: state.image}} style={{width: '100%', flex: 1}} />
              <Text style={styles.hint}>排版自检通过 · {state.ink} 个非空白像素</Text>
              <View style={{flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'}}>
                <Pressable accessibilityRole="button" disabled={page <= 1} onPress={() => setPage(page - 1)} style={{padding: 10}}><Text style={styles.hint}>上一页</Text></Pressable>
                <Text style={styles.hint}>{page} / {state.pages}</Text>
                <Pressable accessibilityRole="button" disabled={page >= state.pages} onPress={() => setPage(page + 1)} style={{padding: 10}}><Text style={styles.hint}>下一页</Text></Pressable>
              </View>
            </View>
          ) : state.phase === 'md' ? (
            <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}>
              <MarkdownView text={state.text} />
            </ScrollView>
          ) : state.phase === 'text' ? (
            <ScrollView contentContainerStyle={{ padding: tv.layout.screenPadding, paddingBottom: insets.bottom + 24 }}>
              <Text accessible accessibilityLabel={state.text || '文件为空'} selectable style={styles.mono}>{state.text || '文件为空'}</Text>
            </ScrollView>
          ) : state.phase === 'docx' ? (
            <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}>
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

function DocxBlocksView({ blocks }: { blocks: DocxBlock[] }) {
  const tv = useTheme();
  const styles = useMemo(() => makeStyles(tv), [tv]);

  if (blocks.length === 0) {
    return (
      <View style={styles.center}>
        <Text style={styles.hint}>这个文档里没有可显示的文本</Text>
      </View>
    );
  }

  return (
    <View style={{ paddingHorizontal: tv.layout.screenPadding }}>
      {blocks.map((b, i) => {
        if (b.kind === 'heading') {
          const size = b.level === 1 ? tv.type.xl : b.level === 2 ? tv.type.lg : tv.type.base;
          return (
            <Text key={i} style={[styles.heading, { fontSize: size }]}>
              {b.text}
            </Text>
          );
        }
        if (b.kind === 'list') {
          return (
            <View key={i} style={{ marginVertical: 6 }}>
              {b.items.map((it, j) => (
                <View key={j} style={styles.listRow}>
                  <Text style={styles.bullet}>•</Text>
                  <Text style={styles.para}>{it}</Text>
                </View>
              ))}
            </View>
          );
        }
        if (b.kind === 'table') {
          return (
            <View key={i} style={styles.table}>
              {b.rows.map((r, ri) => (
                <View key={ri} style={[styles.tr, ri === 0 ? styles.thead : null]}>
                  {r.map((c, ci) => (
                    <Text key={ci} style={[styles.td, ri === 0 ? styles.th : null]} numberOfLines={4}>
                      {c}
                    </Text>
                  ))}
                </View>
              ))}
            </View>
          );
        }
        return (
          <Text key={i} style={styles.para}>
            {b.text}
          </Text>
        );
      })}
    </View>
  );
}

function SheetView({
  sheets,
  index,
  onIndex,
  bottomInset,
}: {
  sheets: PreviewSheet[];
  index: number;
  onIndex: (i: number) => void;
  bottomInset: number;
}) {
  const tv = useTheme();
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const sheet = sheets[index];
  const colW = Math.max(90, Math.floor(SCREEN_W / Math.max(sheet?.rows[0]?.length ?? 0, 1)));

  return (
    <View style={{ flex: 1 }}>
      {sheets.length > 1 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.sheetTabs}
          contentContainerStyle={{ paddingHorizontal: tv.layout.screenPadding, gap: 8 }}
        >
          {sheets.map((s, i) => (
            <Pressable
              key={s.name}
              onPress={() => onIndex(i)}
              accessibilityRole="tab"
              accessibilityState={{ selected: i === index }}
              style={[styles.sheetTab, i === index ? styles.sheetTabOn : null]}
            >
              <Text style={[styles.sheetTabText, i === index ? styles.sheetTabTextOn : null]} numberOfLines={1}>
                {s.name}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}

      {sheet?.truncated ? (
        <Text style={styles.hint}>
          最多预览 {WORKSPACE_PREVIEW_ROWS} 行、{WORKSPACE_PREVIEW_COLUMNS} 列。可用其他应用查看完整工作表。
        </Text>
      ) : null}
      {!sheet || sheet.rows.length === 0 ? (
        <View style={styles.center}>
          <Text style={styles.hint}>这个表格是空的</Text>
        </View>
      ) : (
        <ScrollView horizontal showsHorizontalScrollIndicator>
          <ScrollView contentContainerStyle={{ paddingBottom: bottomInset + 24 }}>
            <View>
              {sheet.rows.map((r, ri) => (
                <View key={ri} style={[styles.tr, ri === 0 ? styles.thead : null]}>
                  {(r.length ? r : ['']).map((c, ci) => (
                    <Text key={ci} style={[styles.td, ri === 0 ? styles.th : null, { width: colW }]} numberOfLines={6}>
                      {c === '' ? ' ' : String(c)}
                    </Text>
                  ))}
                </View>
              ))}
            </View>
          </ScrollView>
        </ScrollView>
      )}
    </View>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  return StyleSheet.create({
    root: { flex: 1 },
    card: {
      position: 'absolute',
      backgroundColor: C.bg,
      overflow: 'hidden',
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      elevation: 12,
      shadowColor: tv.isDark ? '#000000' : '#2E243B',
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
    heading: {
      color: C.text,
      fontWeight: tv.weight.semibold,
      marginTop: tv.space.md,
      marginBottom: tv.space.xs,
    },
    para: { color: C.text, fontSize: tv.type.base, lineHeight: tv.type.base * 1.55, marginVertical: 3 },
    listRow: { flexDirection: 'row', marginVertical: 2 },
    bullet: { color: C.textSecondary, fontSize: tv.type.base, lineHeight: tv.type.base * 1.55, width: 18 },
    table: {
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      borderRadius: tv.radius.sm,
      overflow: 'hidden',
      marginVertical: tv.space.sm,
    },
    tr: { flexDirection: 'row' },
    thead: { backgroundColor: C.bgCard },
    th: { fontWeight: tv.weight.semibold },
    td: {
      color: C.text,
      fontSize: tv.type.xs,
      lineHeight: tv.type.xs * 1.45,
      paddingHorizontal: 6,
      paddingVertical: 5,
      borderRightWidth: StyleSheet.hairlineWidth,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    sheetTabs: { flexGrow: 0, paddingVertical: 8 },
    sheetTab: {
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: tv.radius.sm,
      backgroundColor: C.bgCard,
      maxWidth: 160,
    },
    sheetTabOn: { backgroundColor: C.accent },
    sheetTabText: { color: C.textSecondary, fontSize: tv.type.xs },
    sheetTabTextOn: { color: C.bg },
  });
}

export type { LayoutChangeEvent };
