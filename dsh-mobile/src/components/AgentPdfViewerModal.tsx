/**
 * 内置 PDF 分页浏览 Modal：调用 Android 原生 PdfRenderer 将 PDF 渲染为高清页图，
 * 无需外部第三方阅读器或 WebView，并支持点击任意页进入双指缩放全屏看图。
 */
import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Platform,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { MotionModal as Modal } from './MotionModal';
import { MotionPressable as Pressable } from './MotionPressable';
import { ImageViewer, type ViewerImage } from './ImageViewer';
import { agentClient, type AgentAttachment, type AgentDeliverable, type AgentPdfPage } from '../core/agent';
import { useTheme } from '../design/theme';

const PDF_PAGE_BATCH_SIZE = 15;

type PdfFile = Pick<AgentAttachment, 'name' | 'localPath' | 'pageCount'>
  | Pick<AgentDeliverable, 'name' | 'relativePath' | 'pageCount'>;

type Props = {
  visible: boolean;
  file: PdfFile | null;
  onClose: () => void;
  actions?: React.ReactNode;
};

export function AgentPdfViewerModal({ visible, file, ...props }: Props) {
  if (!file) return null;
  const workspace = 'relativePath' in file;
  const targetPath = workspace ? file.relativePath : file.localPath;
  return (
    <PdfViewer
      key={`${workspace ? 'workspace' : 'attachment'}:${targetPath}`}
      visible={visible}
      {...props}
      file={file}
      workspace={workspace}
      targetPath={targetPath}
    />
  );
}

function PdfViewer({ visible, file, onClose, actions, workspace, targetPath }: Omit<Props, 'file'> & {
  file: PdfFile;
  workspace: boolean;
  targetPath: string;
}) {
  const tv = useTheme();
  const insets = useSafeAreaInsets();
  const topInset = Platform.OS === 'android' ? Math.max(insets.top, StatusBar.currentHeight ?? 0) : insets.top;
  const { width } = useWindowDimensions();
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pageCount, setPageCount] = useState(file.pageCount ?? 0);
  const [pages, setPages] = useState<AgentPdfPage[]>([]);
  const [zoomIndex, setZoomIndex] = useState<number | null>(null);
  const [batch, setBatch] = useState({ startPage: 0 });

  const targetName = file.name;

  useEffect(() => {
    if (!visible) return;
    let alive = true;
    setLoading(true);
    setError(null);
    setPages([]);
    void (async () => {
      try {
        const result = workspace
          ? await agentClient.renderWorkspacePdfPages(targetPath, PDF_PAGE_BATCH_SIZE, batch.startPage)
          : await agentClient.renderPdfPages(targetPath, PDF_PAGE_BATCH_SIZE);
        if (!alive) return;
        if (result.ok === false) throw new Error('无法读取 PDF 页面');
        setPageCount(result.pageCount);
        setPages(result.pages ?? []);
      } catch (failure) {
        if (alive) setError(String((failure as Error)?.message ?? failure));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [visible, targetPath, workspace, batch]);

  const loadBatch = (startPage: number) => {
    setLoading(true);
    setZoomIndex(null);
    setBatch({ startPage });
  };
  const firstPage = pages[0]?.page;
  const lastPage = pages[pages.length - 1]?.page;
  const hasMorePages = lastPage !== undefined && lastPage < pageCount;
  const showPagination = workspace && (pageCount > PDF_PAGE_BATCH_SIZE || batch.startPage > 0);
  const previousDisabled = loading || batch.startPage === 0;
  const nextDisabled = loading || !hasMorePages;
  let detail = pageCount > 0 ? `共 ${pageCount} 页` : '正在读取页数…';
  if (!loading && firstPage !== undefined && pages.length < pageCount) {
    detail += workspace ? ` · 第 ${firstPage}–${lastPage} 页` : `（显示前 ${pages.length} 页）`;
  }
  if (!loading && pages.length > 0) detail += ' · 点击单页可放大';

  const pageWidth = Math.max(240, width - 24);
  const viewerImages: ViewerImage[] = pages.map((p) => ({
    id: `${targetPath}-p${p.page}`,
    uri: p.uri,
    caption: `${targetName} · 第 ${p.page}/${pageCount || pages.length} 页`,
  }));

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <View style={styles.root}>
        <View style={[styles.topBar, { paddingTop: topInset + 8 }]}>
          <View style={styles.titleWrap}>
            <Text style={styles.title} numberOfLines={1} ellipsizeMode="middle">
              {targetName}
            </Text>
            <Text style={styles.sub} accessibilityLiveRegion="polite">{detail}</Text>
          </View>
          <Pressable
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel="关闭 PDF 预览"
            style={styles.closeBtn}
          >
            <Text style={styles.closeText}>关闭</Text>
          </Pressable>
        </View>

        {loading ? (
          <View style={styles.center}>
            <ActivityIndicator size="small" color={tv.colors.brand} />
            <Text style={styles.centerText}>正在渲染 PDF 页面…</Text>
          </View>
        ) : error ? (
          <View style={styles.center}>
            <Text style={styles.errorText} role="alert" accessibilityLiveRegion="assertive">PDF 渲染失败：{error}</Text>
            {workspace ? (
              <Pressable accessibilityRole="button" onPress={() => loadBatch(batch.startPage)} style={styles.batchButton}>
                <Text style={styles.closeText}>重试</Text>
              </Pressable>
            ) : null}
          </View>
        ) : pages.length === 0 ? (
          <View style={styles.center}>
            <Text style={styles.centerText}>未检测到可显示页面</Text>
          </View>
        ) : (
          <ScrollView key={batch.startPage} style={styles.scroll} contentContainerStyle={styles.scrollContent}>
            {pages.map((p, index) => {
              const aspect = p.width > 0 && p.height > 0 ? p.height / p.width : 1.414;
              const pageHeight = Math.round(pageWidth * aspect);
              return (
                <Pressable
                  key={p.page}
                  onPress={() => setZoomIndex(index)}
                  accessibilityRole="imagebutton"
                  accessibilityLabel={`放大查看第 ${p.page} 页`}
                  style={styles.pageCard}
                >
                  <Image
                    source={{ uri: p.uri }}
                    style={{ width: pageWidth, height: pageHeight, backgroundColor: '#fff' }}
                    resizeMode="contain"
                  />
                  <View style={styles.pageFooter}>
                    <Text style={styles.pageFooterText}>第 {p.page} 页</Text>
                  </View>
                </Pressable>
              );
            })}
          </ScrollView>
        )}

        {showPagination || actions ? (
          <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, tv.space.sm) }]}>
            {showPagination ? (
              <View style={styles.pagination}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="查看上一批 PDF 页面"
                  accessibilityState={{ disabled: previousDisabled }}
                  disabled={previousDisabled}
                  onPress={() => loadBatch(Math.max(0, batch.startPage - PDF_PAGE_BATCH_SIZE))}
                  style={[styles.batchButton, previousDisabled && styles.disabled]}
                >
                  <Text style={styles.closeText}>上一批</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="查看下一批 PDF 页面"
                  accessibilityState={{ disabled: nextDisabled }}
                  disabled={nextDisabled}
                  onPress={() => {
                    if (lastPage !== undefined) loadBatch(lastPage);
                  }}
                  style={[styles.batchButton, nextDisabled && styles.disabled]}
                >
                  <Text style={styles.closeText}>下一批</Text>
                </Pressable>
              </View>
            ) : null}
            {actions}
          </View>
        ) : null}
        <ImageViewer
          visible={zoomIndex !== null}
          images={viewerImages}
          initialIndex={zoomIndex ?? 0}
          onClose={() => setZoomIndex(null)}
        />
      </View>
    </Modal>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: C.bg },
    topBar: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: tv.layout.screenPadding,
      paddingBottom: 10,
      backgroundColor: C.surfaceElevated,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: C.border,
      gap: 10,
    },
    titleWrap: { flex: 1 },
    title: { color: C.text, fontSize: tv.type.sm + 0.5, fontWeight: '700' },
    sub: { color: C.textTertiary, fontSize: tv.type.micro + 0.5, marginTop: 2 },
    closeBtn: {
      minHeight: 34,
      paddingHorizontal: 14,
      borderRadius: tv.radius.pill,
      backgroundColor: C.fillControl,
      alignItems: 'center',
      justifyContent: 'center',
    },
    closeText: { color: C.text, fontSize: tv.type.xs, fontWeight: '600' },
    center: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      padding: 24,
      gap: 10,
    },
    centerText: { color: C.textSecondary, fontSize: tv.type.sm },
    errorText: { color: C.danger, fontSize: tv.type.sm, textAlign: 'center' },
    scroll: { flex: 1 },
    footer: {
      paddingHorizontal: tv.layout.screenPadding,
      paddingTop: tv.space.sm,
      gap: tv.space.xs,
      backgroundColor: C.surfaceElevated,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: C.border,
    },
    pagination: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    batchButton: {
      minHeight: 48,
      minWidth: 48,
      paddingHorizontal: tv.space.sm,
      borderRadius: tv.radius.pill,
      backgroundColor: C.fillControl,
      alignItems: 'center',
      justifyContent: 'center',
    },
    disabled: { opacity: 0.5 },
    scrollContent: {
      padding: 12,
      gap: 12,
      alignItems: 'center',
      paddingBottom: 32,
    },
    pageCard: {
      borderRadius: tv.radius.md,
      overflow: 'hidden',
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      backgroundColor: '#fff',
    },
    pageFooter: {
      paddingVertical: 5,
      paddingHorizontal: 10,
      backgroundColor: C.surfaceElevated,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: C.border,
      alignItems: 'flex-end',
    },
    pageFooterText: {
      color: C.textTertiary,
      fontSize: tv.type.micro,
      fontWeight: '600',
    },
  });
}
