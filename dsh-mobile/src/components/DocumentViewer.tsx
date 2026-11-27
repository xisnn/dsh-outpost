/**
 * 内置文档查看器。
 *
 * 覆盖：
 *   - `.md`            直接当 markdown 渲染
 *   - `.docx`          mammoth 转 HTML → 自己解析成文本块渲染（保留标题/列表/表格）
 *   - `.xlsx` / `.xls` SheetJS 读成二维数组，按 sheet 分页显示
 *   - `.csv`           同 xlsx 路径
 *
 * 不做的：
 *   - `.doc` / `.ppt` / `.pptx`  → 仍交给系统应用。doc 是二进制老格式，
 *     mammoth 只吃 docx；PPT 是幻灯片布局，纯前端排版成本极高。
 *   - 图片 → 走 ImageViewer，不走这里。
 *
 * 为什么不用 WebView 显示 HTML：
 *   RN 项目里目前没有 react-native-webview，为一个 docx 预览引它不值当
 *   （多一个原生依赖 + 体积）。mammoth 转出来的 HTML 结构简单，
 *   直接解析成块渲染更轻。
 */

import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Dimensions, ScrollView, StyleSheet, Text, View } from 'react-native';
import { MotionModal as Modal } from './MotionModal';
import { MotionPressable as Pressable } from './MotionPressable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import ReactNativeBlobUtil from 'react-native-blob-util';

import { useTheme } from '../design/theme';
import { MarkdownView } from './MarkdownView';
import { FileActionSheet, type MoreAction } from './FileActionSheet';

export { docKindOf, canPreviewInside } from '../core/docx';
import { docKindOf, docxHtmlToBlocks, workspaceDocxStyleMap, type DocxBlock } from '../core/docx';

// ── 查看器 ──────────────────────────────────────────────────────────

const WORKSPACE_PREVIEW_ROWS = 200;
const WORKSPACE_PREVIEW_COLUMNS = 32;

type PreviewSheet = { name: string; rows: string[][]; truncated?: boolean };

type LoadState =
  | { phase: 'loading' }
  | { phase: 'md'; text: string }
  | { phase: 'text'; text: string }
  | { phase: 'docx'; blocks: DocxBlock[] }
  | { phase: 'sheet'; sheets: PreviewSheet[] }
  | { phase: 'error'; message: string };

export function DocumentViewer({
  visible,
  file,
  onClose,
  onShare,
  onSave,
  onRetry,
  readBytes,
}: {
  visible: boolean;
  /** 文件名和本地缓存路径。传入 readBytes 时，uri 用来标识预览来源。 */
  file: { uri: string; name: string } | null;
  /** 可选的 Office 文件 base64 读取器，调用方需保持引用稳定。 */
  readBytes?: () => Promise<string>;
  onClose: () => void;
  /** 转发（交给系统分享面板）。不传则不显示该项 */
  onShare?: () => void;
  /** 保存到手机。不传则不显示该项 */
  onSave?: () => void;
  /** 读取失败时，由文件卡片重新下载、校验并打开。 */
  onRetry?: () => void;
}) {
  const tv = useTheme();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const [state, setState] = useState<LoadState>({ phase: 'loading' });
  const [sheetIndex, setSheetIndex] = useState(0);
  /** 右上角三点菜单是否打开 */
  const [menuOpen, setMenuOpen] = useState(false);

  const kind = file ? docKindOf(file.name) : 'unsupported';
  const fsPath = file?.uri.replace(/^file:\/\//, '') ?? '';

  // 文件对象可能每次渲染都不同。按路径、格式和稳定的读取回调加载。
  useEffect(() => {
    if (!visible || !fsPath) return;
    let alive = true;
    setState({ phase: 'loading' });
    setSheetIndex(0);

    void (async () => {
      try {
        if (!readBytes && (kind === 'md' || kind === 'text')) {
          const text = await ReactNativeBlobUtil.fs.readFile(fsPath, 'utf8');
          if (alive) setState({ phase: kind, text: String(text) });
          return;
        }

        if (kind === 'docx') {
          // mammoth 内部用 TextDecoder 解 XML，而 Hermes 没这个 API。
          // 必须先装 polyfill，否则报 `Property 'TextDecoder' doesn't exist`。
          const { installTextDecoderPolyfill } = await import('../core/textdecoder');
          installTextDecoderPolyfill();

          // 用 base64 读，再转 ArrayBuffer 给 mammoth
          const b64 = await (readBytes ? readBytes() : ReactNativeBlobUtil.fs.readFile(fsPath, 'base64'));
          if (!alive) return;
          const bin = ReactNativeBlobUtil.base64.decode(String(b64));
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
          const mammoth = await import('mammoth');
          // 工作区预览只渲染原生文本块。跳过图片解码和文档提供的样式。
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
          // ⚠️ 必须用 `xlsx/dist/xlsx.mini.min.js`，不能用包主入口 `xlsx`。
          //
          // 主入口会 `require('./dist/cpexcel.js')` 加载一整张代码页表，
          // 而 Metro 打不散那个动态 require，运行时报
          //   Requiring unknown module "867"
          // mini 版不含 cpexcel（245 KB vs 861 KB），也不依赖它，
          // 而且我们只需要「读 xlsx、转二维数组」，mini 完全够。
          const b64 = await (readBytes ? readBytes() : ReactNativeBlobUtil.fs.readFile(fsPath, 'base64'));
          if (!alive) return;
          const XLSX = await import('xlsx/dist/xlsx.mini.min.js');
          const lib = ((XLSX as { default?: unknown }).default ?? XLSX) as typeof import('xlsx');
          // 保留有公式但尚无缓存值的单元格。
          const wb = lib.read(String(b64), { type: 'base64', ...(readBytes ? { sheetStubs: true } : {}) });
          const sheets = wb.SheetNames.map((name): PreviewSheet => {
            const ws = wb.Sheets[name];
            let range: import('xlsx').Range | undefined;
            let truncated = false;
            if (readBytes && ws?.['!ref']) {
              // 工作簿可声明整张表格的范围，即使实际只写了几个单元格。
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
                // SheetJS 可能在二维数组中跳过公式占位单元格。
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
          setState({
            phase: 'error',
            message: e instanceof Error ? e.message : '读取失败',
          });
        }
      }
    })();

    return () => {
      alive = false;
    };
  }, [visible, fsPath, kind, readBytes]);

  if (!file) return null;

  const title = file.name;

  // 三点菜单的内容。
  // 只有父组件传了回调才显示对应项 —— 避免点了没反应。
  const menuActions: MoreAction[] = [
    ...(onShare
      ? [
          {
            key: 'share',
            label: '转发',
            hint: '发给微信好友、邮件，或用别的应用打开',
            icon: '↗',
          },
        ]
      : []),
    ...(onSave
      ? [
          {
            key: 'save',
            label: '保存到手机',
            hint: '存进「下载」目录，文件管理器里能找到',
            icon: '⤓',
          },
        ]
      : []),
  ];

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={styles.root}>
        {/* 顶栏 */}
        <View style={[styles.topBar, { paddingTop: insets.top + 8 }]}>
          <Pressable
            onPress={onClose}
            hitSlop={12}
            style={styles.backBtn}
            accessibilityRole="button"
            accessibilityLabel={readBytes ? '关闭文档预览' : '返回聊天'}
          >
            <Text style={styles.backText}>‹</Text>
          </Pressable>
          <Text style={styles.title} numberOfLines={1} ellipsizeMode="middle" accessibilityLabel={title}>
            {title}
          </Text>
          {/* 右上角三点：转发 / 保存到手机，和微信看文件一致 */}
          {!readBytes || menuActions.length > 0 ? (
            <Pressable
              onPress={() => setMenuOpen(true)}
              hitSlop={12}
              style={styles.moreBtn}
              accessibilityRole="button"
              accessibilityLabel="更多文档操作"
            >
              <Text style={styles.moreText}>⋯</Text>
            </Pressable>
          ) : <View style={styles.moreBtn} />}
        </View>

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
        ) : state.phase === 'md' ? (
          <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}>
            <MarkdownView text={state.text} />
          </ScrollView>
        ) : state.phase === 'text' ? (
          <ScrollView contentContainerStyle={{ padding: tv.layout.screenPadding, paddingBottom: insets.bottom + 24 }}>
            <Text accessible accessibilityLabel={state.text || '文件为空'} selectable style={{ color: tv.colors.text, fontFamily: 'monospace', fontSize: tv.type.sm, lineHeight: 23 }}>{state.text || '文件为空'}</Text>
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
            bottomInset={insets.bottom}
          />
        )}
      </View>

      {/* 三点菜单 */}
      <FileActionSheet
        visible={menuOpen}
        title={title}
        actions={menuActions}
        onPick={(key) => {
          if (key === 'share') onShare?.();
          else if (key === 'save') onSave?.();
        }}
        onClose={() => setMenuOpen(false)}
      />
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
          const size =
            b.level === 1 ? tv.type.xl : b.level === 2 ? tv.type.lg : tv.type.base;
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
                    <Text
                      key={ci}
                      style={[styles.td, ri === 0 ? styles.th : null]}
                      numberOfLines={4}
                    >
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

  // 列宽：按列数均分，最少 90 保证能看清
  const colW = Math.max(90, Math.floor(SCREEN_W / Math.max(sheet?.rows[0]?.length ?? 0, 1)));

  return (
    <View style={{ flex: 1 }}>
      {/* sheet 切换 */}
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
              <Text
                style={[
                  styles.sheetTabText,
                  i === index ? styles.sheetTabTextOn : null,
                ]}
                numberOfLines={1}
              >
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
                    <Text
                      key={ci}
                      style={[styles.td, ri === 0 ? styles.th : null, { width: colW }]}
                      numberOfLines={6}
                    >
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

const SCREEN_W = Dimensions.get('window').width;

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: C.bg },
    topBar: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 8,
      paddingBottom: 8,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: C.border,
    },
    backBtn: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
    backText: { fontSize: 30, color: C.accent, lineHeight: 34 },
    // 右上角三点。用文字符号而不是图标库 —— 少一个依赖，
    // 而且在各字号下都比图片图标清晰。
    moreBtn: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
    moreText: {
      fontSize: 22,
      color: C.accent,
      lineHeight: 24,
      // ⋯ 本身偏上，压一点让它视觉居中
      marginTop: -6,
    },
    title: {
      flex: 1,
      textAlign: 'center',
      color: C.text,
      fontSize: tv.type.base,
      fontWeight: tv.weight.medium,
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
    heading: {
      color: C.text,
      fontWeight: tv.weight.semibold,
      marginTop: tv.space.md,
      marginBottom: tv.space.xs,
    },
    para: {
      color: C.text,
      fontSize: tv.type.base,
      lineHeight: tv.type.base * 1.55,
      marginVertical: 3,
    },
    listRow: { flexDirection: 'row', marginVertical: 2 },
    bullet: {
      color: C.textSecondary,
      fontSize: tv.type.base,
      lineHeight: tv.type.base * 1.55,
      width: 18,
    },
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
