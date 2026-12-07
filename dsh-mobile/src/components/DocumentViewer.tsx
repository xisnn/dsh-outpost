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
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { MotionModal as Modal } from './MotionModal';
import { MotionPressable as Pressable } from './MotionPressable';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useTheme } from '../design/theme';
import { MarkdownView } from './MarkdownView';
import { FileActionSheet, type MoreAction } from './FileActionSheet';

export { docKindOf, canPreviewInside } from '../core/docx';
import { docKindOf } from '../core/docx';

// ── 查看器 ──────────────────────────────────────────────────────────

import {DocxBlocksView, SheetView} from './DocumentPreviewContent';
import {readDocumentPreview, type PreviewState} from '../core/documentPreview';

type LoadState = PreviewState;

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
    if (!visible || !fsPath) {
      setState(previous => previous.phase === 'loading' ? previous : {phase: 'loading'});
      return;
    }
    let alive = true;
    setState({ phase: 'loading' });
    setSheetIndex(0);

    void (async () => {
      try {
        const preview = await readDocumentPreview(kind, fsPath, readBytes, () => alive);
        if (alive && preview) setState(preview);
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
          <ScrollView
            style={styles.scroll}
            nestedScrollEnabled
            showsVerticalScrollIndicator
            contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
          >
            <MarkdownView text={state.text} />
          </ScrollView>
        ) : state.phase === 'text' ? (
          <ScrollView
            style={styles.scroll}
            nestedScrollEnabled
            showsVerticalScrollIndicator
            contentContainerStyle={{ padding: tv.layout.screenPadding, paddingBottom: insets.bottom + 24 }}
          >
            <Text accessible accessibilityLabel={state.text || '文件为空'} selectable style={{ color: tv.colors.text, fontFamily: 'monospace', fontSize: tv.type.sm, lineHeight: 23 }}>{state.text || '文件为空'}</Text>
          </ScrollView>
        ) : state.phase === 'docx' ? (
          <ScrollView
            style={styles.scroll}
            nestedScrollEnabled
            showsVerticalScrollIndicator
            contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
          >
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

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: C.bg },
    scroll: { flex: 1 },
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
  });
}
