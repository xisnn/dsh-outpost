/**
 * Rurea 用户消息附件视图：
 * - 图片展示自适应单图/多图缩略网格，点击拉起全屏双指缩放与左右滑动的 ImageViewer；
 * - 文件展示 FileTypeBadge + 名称/大小/状态，点击打开内置 DocumentViewer 或原生 PdfRenderer 预览。
 */
import { useDialog } from './RureaDialog';
import React, { useMemo, useState } from 'react';
import { Image, StyleSheet, Text, View, type GestureResponderEvent } from 'react-native';

import { FileTypeBadge } from './FileTypeBadge';
import { ImageViewer, type ViewerImage } from './ImageViewer';
import { MotionPressable as Pressable } from './MotionPressable';
import { AgentPdfViewerModal } from './AgentPdfViewerModal';
import type { AgentAttachment } from '../core/agent';
import { canPreviewInside } from '../core/docx';
import { noteTapPoint } from '../core/tapPoint';
import { openDocument } from '../core/useDocumentViewer';
import { formatBytes } from '../core/picker';
import { useHorizontalGestureYield } from '../core/horizontalGestureYield';
import { useTheme } from '../design/theme';

function isPdfAttachment(att: Pick<AgentAttachment, 'name' | 'mimeType'>): boolean {
  return (
    att.mimeType?.toLowerCase() === 'application/pdf' ||
    att.name.toLowerCase().endsWith('.pdf')
  );
}

function isVideoAttachment(att: Pick<AgentAttachment, 'name' | 'mimeType'>): boolean {
  return (
    att.mimeType?.toLowerCase().startsWith('video/') ||
    /\.(mp4|mov|m4v|webm|mkv|3gp)$/i.test(att.name)
  );
}

export function AgentMessageAttachments({
  attachments,
}: {
  attachments: readonly AgentAttachment[];
}) {
  const showDialog = useDialog();
  const tv = useTheme();
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const notifyHorizontalChild = useHorizontalGestureYield();
  const [imageIndex, setImageIndex] = useState<number | null>(null);
  const [pdfFile, setPdfFile] = useState<AgentAttachment | null>(null);

  if (!attachments || attachments.length === 0) return null;

  const images = attachments.filter((att) => att.kind === 'image');
  const files = attachments.filter((att) => att.kind !== 'image');

  const viewerImages: ViewerImage[] = images.map((img) => ({
    id: img.id,
    uri: img.uri,
    caption: img.name,
    save: { fsPath: img.localPath, name: img.name },
  }));

  const handleOpenFile = (file: AgentAttachment, event?: GestureResponderEvent) => {
    if (isPdfAttachment(file)) {
      setPdfFile(file);
      return;
    }
    if (canPreviewInside(file.name)) {
      // 记下真实点击位置：悬浮查看器从被点的这张附件卡拓开到屏幕正中。
      // 悬浮查看器由 App 根部的宿主统一渲染，这里只负责发起打开。
      noteTapPoint(event);
      openDocument({ name: file.name, uri: file.uri });
      return;
    }
    if (isVideoAttachment(file)) {
      showDialog(
        file.name,
        file.workspacePath
          ? `本地视频已同步至工作区 ${file.workspacePath}，可直接让 Rurea 抽帧理解画面与时间轴细节。`
          : '本地视频已附带，可直接让 Rurea 抽帧理解画面。',
      );
      return;
    }
    showDialog(
      file.name,
      file.workspacePath
        ? `该格式暂不支持纯文本直览，已自动存入工作区 ${file.workspacePath}，可直接让 Rurea 读取分析。`
        : '该格式暂不支持应用内预览。',
    );
  };

  return (
    <View style={styles.wrap} onTouchStart={() => notifyHorizontalChild?.()}>
      {images.length === 1 ? (
        (() => {
          const single = images[0];
          const ratio =
            single.width && single.height && single.height > 0
              ? single.width / single.height
              : 1;
          const width = Math.round(Math.min(224, Math.max(128, 196 * Math.max(ratio, 0.72))));
          const height = Math.round(Math.min(264, Math.max(116, width / Math.max(ratio, 0.55))));
          return (
            <Pressable
              onPress={() => setImageIndex(0)}
              accessibilityRole="imagebutton"
              accessibilityLabel={`查看图片 ${single.name}`}
              style={({ pressed }: { pressed: boolean }) => [
                styles.singleImageBox,
                { width, height },
                pressed ? { opacity: 0.85 } : null,
              ]}
            >
              <Image
                source={{ uri: single.uri }}
                style={{ width, height, borderRadius: tv.radius.md }}
                resizeMode="cover"
              />
            </Pressable>
          );
        })()
      ) : images.length > 1 ? (
        <View style={styles.imageGrid}>
          {images.map((img, idx) => (
            <Pressable
              key={img.id}
              onPress={() => setImageIndex(idx)}
              accessibilityRole="imagebutton"
              accessibilityLabel={`查看第 ${idx + 1} 张图片 ${img.name}`}
              style={({ pressed }: { pressed: boolean }) => [
                styles.gridTile,
                pressed ? { opacity: 0.85 } : null,
              ]}
            >
              <Image
                source={{ uri: img.uri }}
                style={styles.gridImage}
                resizeMode="cover"
              />
            </Pressable>
          ))}
        </View>
      ) : null}

      {files.map((file) => {
        const pdf = isPdfAttachment(file);
        const video = isVideoAttachment(file);
        const previewable = pdf || canPreviewInside(file.name);
        const sizeLabel = formatBytes(file.sizeBytes);
        const subText = pdf
          ? `${sizeLabel ? `${sizeLabel} · ` : ''}PDF${file.pageCount ? ` · 共 ${file.pageCount} 页` : ''} · 点击预览`
          : video
            ? `${sizeLabel ? `${sizeLabel} · ` : ''}视频 · 可抽帧理解`
            : previewable
              ? `${sizeLabel ? `${sizeLabel} · ` : ''}点击预览`
              : `${sizeLabel ? `${sizeLabel} · ` : ''}已存工作区`;
        return (
          <Pressable
            key={file.id}
            onPress={(event) => handleOpenFile(file, event)}
            accessibilityRole="button"
            accessibilityLabel={video ? `视频附件 ${file.name}` : `打开文件 ${file.name}`}
            style={({ pressed }: { pressed: boolean }) => [
              styles.fileCard,
              pressed ? { opacity: 0.85 } : null,
            ]}
          >
            <FileTypeBadge name={file.name} compact />
            <View style={styles.fileBody}>
              <View style={styles.fileTitleRow}>
                <Text style={styles.fileName} numberOfLines={1} ellipsizeMode="middle">
                  {file.name}
                </Text>
                {video ? (
                  <View style={styles.videoTag}>
                    <Text style={styles.videoTagText}>视频</Text>
                  </View>
                ) : null}
              </View>
              <Text style={styles.fileSub} numberOfLines={1}>
                {subText}
              </Text>
            </View>
          </Pressable>
        );
      })}

      <ImageViewer
        visible={imageIndex !== null}
        images={viewerImages}
        initialIndex={imageIndex ?? 0}
        onClose={() => setImageIndex(null)}
      />

      <AgentPdfViewerModal
        visible={pdfFile !== null}
        file={pdfFile}
        onClose={() => setPdfFile(null)}
      />
    </View>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  return StyleSheet.create({
    wrap: {
      alignItems: 'flex-end',
      gap: 6,
      marginBottom: 6,
      maxWidth: '88%',
    },
    singleImageBox: {
      borderRadius: tv.radius.md,
      backgroundColor: C.fillControl,
      overflow: 'hidden',
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    imageGrid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'flex-end',
      gap: 6,
      maxWidth: 224,
    },
    gridTile: {
      width: 104,
      height: 104,
      borderRadius: tv.radius.md,
      backgroundColor: C.fillControl,
      overflow: 'hidden',
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    gridImage: {
      width: 104,
      height: 104,
    },
    fileCard: {
      flexDirection: 'row',
      alignItems: 'center',
      minWidth: 196,
      maxWidth: 268,
      paddingHorizontal: 10,
      paddingVertical: 8,
      borderRadius: tv.radius.md,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      gap: 9,
    },
    fileBody: {
      flex: 1,
      minWidth: 0,
    },
    fileTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    fileName: {
      flexShrink: 1,
      color: C.text,
      fontSize: tv.type.xs + 0.5,
      fontWeight: '600',
    },
    videoTag: {
      paddingHorizontal: 5,
      paddingVertical: 1,
      borderRadius: 4,
      backgroundColor: C.brandWash,
    },
    videoTagText: {
      color: C.brand,
      fontSize: tv.type.micro,
      fontWeight: '700',
    },
    fileSub: {
      color: C.textTertiary,
      fontSize: tv.type.micro + 0.5,
      marginTop: 2,
    },
  });
}
