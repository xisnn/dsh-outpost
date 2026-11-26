/**
 * 内置 PDF 分页浏览 Modal：调用 Android 原生 PdfRenderer 将 PDF 渲染为高清页图，
 * 无需外部第三方阅读器或 WebView，并支持点击任意页进入双指缩放全屏看图。
 */
import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { MotionModal as Modal } from './MotionModal';
import { MotionPressable as Pressable } from './MotionPressable';
import { ImageViewer, type ViewerImage } from './ImageViewer';
import { agentClient, type AgentAttachment, type AgentPdfPage } from '../core/agent';
import { useTheme } from '../design/theme';

export function AgentPdfViewerModal({
  visible,
  file,
  onClose,
}: {
  visible: boolean;
  file: Pick<AgentAttachment, 'name' | 'localPath' | 'pageCount'> | null;
  onClose: () => void;
}) {
  const tv = useTheme();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pageCount, setPageCount] = useState(file?.pageCount ?? 0);
  const [pages, setPages] = useState<AgentPdfPage[]>([]);
  const [zoomIndex, setZoomIndex] = useState<number | null>(null);

  const targetPath = file?.localPath ?? '';
  const targetName = file?.name ?? 'PDF 预览';

  useEffect(() => {
    if (!visible || !targetPath) {
      setZoomIndex(null);
      return;
    }
    let alive = true;
    setLoading(true);
    setError(null);
    setPages([]);
    setPageCount(file?.pageCount ?? 0);
    void agentClient
      .renderPdfPages(targetPath, 15)
      .then((res) => {
        if (!alive) return;
        setPageCount(res.pageCount);
        setPages(res.pages ?? []);
      })
      .catch((failure) => {
        if (!alive) return;
        setError(String((failure as Error)?.message ?? failure));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [visible, targetPath, file?.pageCount]);

  if (!file) return null;

  const pageWidth = Math.max(240, width - 24);
  const viewerImages: ViewerImage[] = pages.map((p) => ({
    id: `${targetPath}-p${p.page}`,
    uri: p.uri,
    caption: `${targetName} · 第 ${p.page}/${pageCount || pages.length} 页`,
  }));

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <View style={styles.root}>
        <View style={[styles.topBar, { paddingTop: insets.top + 8 }]}>
          <View style={styles.titleWrap}>
            <Text style={styles.title} numberOfLines={1} ellipsizeMode="middle">
              {targetName}
            </Text>
            <Text style={styles.sub}>
              {pageCount > 0
                ? pages.length < pageCount
                  ? `共 ${pageCount} 页（显示前 ${pages.length} 页 · 点击单页可放大）`
                  : `共 ${pageCount} 页 · 点击单页可放大`
                : '正在读取页数…'}
            </Text>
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
            <Text style={styles.errorText}>PDF 渲染失败：{error}</Text>
          </View>
        ) : pages.length === 0 ? (
          <View style={styles.center}>
            <Text style={styles.centerText}>未检测到可显示页面</Text>
          </View>
        ) : (
          <ScrollView contentContainerStyle={styles.scrollContent}>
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
