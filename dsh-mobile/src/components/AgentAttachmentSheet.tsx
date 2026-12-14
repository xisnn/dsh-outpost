/**
 * Rurea 附件选择面板（相册图片 / 直接拍照 / 本地文件与文档）。
 * 与 dsh 客户端和连接状态隔离。
 */
import React, { useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  PermissionsAndroid,
  Platform,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Camera, CameraType, type CameraApi } from 'react-native-camera-kit';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { MotionModal as Modal, SheetPanel, SheetScrim } from './MotionModal';
import { MotionPressable as Pressable } from './MotionPressable';
import { pickAttachments } from '../core/picker';
import { useTheme } from '../design/theme';

export interface PickedAgentAttachmentItem {
  uri: string;
  name: string;
  size?: number;
  mime?: string;
  kind: 'image' | 'file';
}

function inferPickedKind(name: string, mime?: string): 'image' | 'file' {
  if (mime?.startsWith('image/')) return 'image';
  return /\.(png|jpe?g|webp|gif|bmp|heic|heif)$/i.test(name) ? 'image' : 'file';
}

function inferVideoMime(name: string, mime?: string): string {
  if (mime?.startsWith('video/')) return mime;
  const ext = name.split('.').pop()?.toLowerCase();
  if (ext === 'mov') return 'video/quicktime';
  if (ext === 'm4v') return 'video/x-m4v';
  if (ext === 'webm') return 'video/webm';
  if (ext === 'mkv') return 'video/x-matroska';
  if (ext === '3gp') return 'video/3gpp';
  return 'video/mp4';
}

export function AgentAttachmentSheet({
  visible,
  onClose,
  onPicked,
  onError,
}: {
  visible: boolean;
  onClose: () => void;
  onPicked: (items: PickedAgentAttachmentItem[]) => void;
  onError?: (message: string) => void;
}) {
  const tv = useTheme();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [picking, setPicking] = useState(false);
  const cameraRef = useRef<CameraApi>(null);

  const resetAndClose = () => {
    setCameraOpen(false);
    setCapturing(false);
    setPicking(false);
    onClose();
  };

  const handlePickImages = async () => {
    if (picking) return;
    setPicking(true);
    try {
      const files = await pickAttachments('images');
      if (files.length > 0) {
        onPicked(
          files.map((f) => ({
            uri: f.uri,
            name: f.name,
            size: f.size,
            mime: f.mime || 'image/jpeg',
            kind: 'image' as const,
          })),
        );
      }
      resetAndClose();
    } catch (failure) {
      setPicking(false);
      onError?.(String((failure as Error)?.message ?? failure));
    }
  };

  const handlePickVideos = async () => {
    if (picking) return;
    setPicking(true);
    try {
      const files = await pickAttachments('videos');
      if (files.length > 0) {
        onPicked(
          files.map((f) => ({
            uri: f.uri,
            name: f.name,
            size: f.size,
            mime: inferVideoMime(f.name, f.mime),
            kind: 'file' as const,
          })),
        );
      }
      resetAndClose();
    } catch (failure) {
      setPicking(false);
      onError?.(String((failure as Error)?.message ?? failure));
    }
  };

  const handlePickFiles = async () => {
    if (picking) return;
    setPicking(true);
    try {
      const files = await pickAttachments('files');
      if (files.length > 0) {
        onPicked(
          files.map((f) => ({
            uri: f.uri,
            name: f.name,
            size: f.size,
            mime: f.mime,
            kind: inferPickedKind(f.name, f.mime),
          })),
        );
      }
      resetAndClose();
    } catch (failure) {
      setPicking(false);
      onError?.(String((failure as Error)?.message ?? failure));
    }
  };

  const handleOpenCamera = async () => {
    try {
      if (Platform.OS === 'android') {
        const res = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.CAMERA);
        if (res !== PermissionsAndroid.RESULTS.GRANTED) {
          onError?.('未获得相机权限，无法拍照上传；可在系统设置中授权相机后重试');
          return;
        }
      }
      setCameraOpen(true);
    } catch (failure) {
      onError?.(String((failure as Error)?.message ?? failure));
    }
  };

  const handleCapturePhoto = async () => {
    if (capturing || !cameraRef.current) return;
    setCapturing(true);
    try {
      const data = await cameraRef.current.capture();
      const rawUri = data?.uri || (data?.path ? `file://${data.path}` : '');
      if (!rawUri) {
        throw new Error('未能读取拍摄的照片');
      }
      const normalizedUri =
        rawUri.startsWith('file://') || rawUri.startsWith('content://')
          ? rawUri
          : `file://${rawUri}`;
      const name = data?.name?.trim() || `photo_${Date.now()}.jpg`;
      onPicked([
        {
          uri: normalizedUri,
          name,
          size: data?.size,
          mime: 'image/jpeg',
          kind: 'image',
        },
      ]);
      resetAndClose();
    } catch (failure) {
      setCapturing(false);
      onError?.(String((failure as Error)?.message ?? failure));
    }
  };

  if (cameraOpen && visible) {
    return (
      <Modal
        visible
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setCameraOpen(false)}
      >
        <View style={styles.cameraRoot}>
          <Camera
            ref={cameraRef}
            style={StyleSheet.absoluteFill}
            cameraType={CameraType?.Back ?? ('back' as CameraType)}
            flashMode="auto"
          />
          <View style={[styles.cameraTopBar, { paddingTop: insets.top + 12 }]}>
            <Pressable
              onPress={() => setCameraOpen(false)}
              accessibilityRole="button"
              accessibilityLabel="取消拍照"
              style={styles.cameraCloseBtn}
            >
              <Text style={styles.cameraCloseText}>取消</Text>
            </Pressable>
            <Text style={styles.cameraTitle}>拍文档 / 屏幕交给 Rurea</Text>
            <View style={{ width: 56 }} />
          </View>
          <View style={[styles.cameraBottomBar, { paddingBottom: Math.max(insets.bottom, 20) + 12 }]}>
            <Pressable
              onPress={() => void handleCapturePhoto()}
              disabled={capturing}
              accessibilityRole="button"
              accessibilityLabel="拍摄照片"
              style={[styles.shutterOuter, capturing ? styles.muted : null]}
            >
              <View style={styles.shutterInner}>
                {capturing ? <ActivityIndicator color={tv.colors.brand} /> : null}
              </View>
            </Pressable>
          </View>
        </View>
      </Modal>
    );
  }

  return (
    <Modal
      visible={visible}
      sheet transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={resetAndClose}
    >
      <View style={[styles.backdrop, { backgroundColor: 'transparent' }]}>
        <SheetScrim color={styles.backdrop?.backgroundColor} />
        <Pressable
          feedback="none"
          style={StyleSheet.absoluteFill}
          onPress={resetAndClose}
          accessible={false}
        />
        <SheetPanel style={[styles.card, { paddingBottom: Math.max(insets.bottom, 12) + 8 }]}>
          <View style={styles.handle} />
          <View style={styles.header}>
            <Text style={styles.title}>添加图片或文档</Text>
            <Text style={styles.subtitle}>支持多选发图、文档直读或配合工作区继续处理</Text>
          </View>

          <Pressable
            onPress={() => void handlePickImages()}
            disabled={picking}
            accessibilityRole="button"
            accessibilityLabel="从相册选择图片"
            style={[styles.optionRow, picking ? styles.muted : null]}
          >
            <View style={styles.badge}>
              <Text style={styles.badgeText}>图</Text>
            </View>
            <View style={styles.optionBody}>
              <Text style={styles.optionTitle}>相册图片</Text>
              <Text style={styles.optionDesc}>多选截图或照片，自动压缩旋转后发给模型识图</Text>
            </View>
            <Text style={styles.arrow}>›</Text>
          </Pressable>

          <Pressable
            onPress={() => void handleOpenCamera()}
            disabled={picking}
            accessibilityRole="button"
            accessibilityLabel="拍照上传"
            style={[styles.optionRow, picking ? styles.muted : null]}
          >
            <View style={[styles.badge, styles.badgeAlt]}>
              <Text style={[styles.badgeText, styles.badgeAltText]}>拍</Text>
            </View>
            <View style={styles.optionBody}>
              <Text style={styles.optionTitle}>拍照上传</Text>
              <Text style={styles.optionDesc}>随手拍纸质单据、电脑报错屏幕直接提问</Text>
            </View>
            <Text style={styles.arrow}>›</Text>
          </Pressable>

          <Pressable
            onPress={() => void handlePickVideos()}
            disabled={picking}
            accessibilityRole="button"
            accessibilityLabel="从相册选择视频"
            style={[styles.optionRow, picking ? styles.muted : null]}
          >
            <View style={[styles.badge, styles.badgeAlt]}>
              <Text style={[styles.badgeText, styles.badgeAltText]}>视</Text>
            </View>
            <View style={styles.optionBody}>
              <Text style={styles.optionTitle}>本地视频</Text>
              <Text style={styles.optionDesc}>选择手机视频或录屏（MP4/MOV 等），自动抽帧供模型理解</Text>
            </View>
            <Text style={styles.arrow}>›</Text>
          </Pressable>

          <Pressable
            onPress={() => void handlePickFiles()}
            disabled={picking}
            accessibilityRole="button"
            accessibilityLabel="选择本地文件与文档"
            style={[styles.optionRow, picking ? styles.muted : null]}
          >
            <View style={styles.badge}>
              <Text style={styles.badgeText}>文</Text>
            </View>
            <View style={styles.optionBody}>
              <Text style={styles.optionTitle}>本地文件与文档</Text>
              <Text style={styles.optionDesc}>支持 PDF、Word(.docx)、Excel(.xlsx/.csv)、Markdown 与代码</Text>
            </View>
            <Text style={styles.arrow}>›</Text>
          </Pressable>

          <Text style={styles.footerHint}>
            单次最多 6 个附件 · 文档 ≤ 20 MB / 视频 ≤ 100 MB · 自动同步至工作区 uploads/
          </Text>
        </SheetPanel>
      </View>
    </Modal>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  return StyleSheet.create({
    backdrop: {
      flex: 1,
      justifyContent: 'flex-end',
      backgroundColor: C.scrim,
      padding: tv.space.md,
    },
    card: {
      backgroundColor: C.surfaceElevated,
      borderRadius: tv.radius.xl,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      overflow: 'hidden',
    },
    handle: {
      alignSelf: 'center',
      width: 36,
      height: 4,
      borderRadius: 2,
      backgroundColor: C.borderStrong,
      marginTop: tv.space.sm,
    },
    header: {
      paddingHorizontal: tv.space.lg,
      paddingTop: tv.space.md,
      paddingBottom: tv.space.sm,
    },
    title: {
      color: C.text,
      fontSize: tv.type.base,
      fontWeight: '700',
    },
    subtitle: {
      color: C.textTertiary,
      fontSize: tv.type.xs,
      marginTop: 2,
    },
    optionRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingHorizontal: tv.space.lg,
      paddingVertical: 13,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: C.border,
    },
    badge: {
      width: 38,
      height: 38,
      borderRadius: tv.radius.md,
      backgroundColor: C.brandWash,
      alignItems: 'center',
      justifyContent: 'center',
    },
    badgeAlt: {
      backgroundColor: C.accentWash,
    },
    badgeText: {
      color: C.brand,
      fontSize: tv.type.sm,
      fontWeight: '700',
    },
    badgeAltText: {
      color: C.accentBright,
    },
    optionBody: { flex: 1 },
    optionTitle: {
      color: C.text,
      fontSize: tv.type.sm + 0.5,
      fontWeight: '600',
    },
    optionDesc: {
      color: C.textTertiary,
      fontSize: tv.type.xs,
      marginTop: 2,
    },
    arrow: {
      color: C.textTertiary,
      fontSize: 18,
      fontWeight: '600',
    },
    footerHint: {
      color: C.textFaint,
      fontSize: tv.type.micro + 0.5,
      textAlign: 'center',
      paddingHorizontal: tv.space.lg,
      paddingTop: tv.space.md,
      paddingBottom: tv.space.xs,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: C.border,
    },
    muted: { opacity: 0.55 },
    cameraRoot: {
      flex: 1,
      backgroundColor: '#000',
      justifyContent: 'space-between',
    },
    cameraTopBar: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 16,
    },
    cameraCloseBtn: {
      minHeight: 36,
      paddingHorizontal: 14,
      borderRadius: 18,
      backgroundColor: 'rgba(0,0,0,0.55)',
      alignItems: 'center',
      justifyContent: 'center',
    },
    cameraCloseText: {
      color: '#fff',
      fontSize: 14,
      fontWeight: '600',
    },
    cameraTitle: {
      color: '#fff',
      fontSize: 14,
      fontWeight: '600',
    },
    cameraBottomBar: {
      alignItems: 'center',
      justifyContent: 'center',
    },
    shutterOuter: {
      width: 74,
      height: 74,
      borderRadius: 37,
      borderWidth: 4,
      borderColor: '#fff',
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: 'rgba(255,255,255,0.2)',
    },
    shutterInner: {
      width: 58,
      height: 58,
      borderRadius: 29,
      backgroundColor: '#fff',
      alignItems: 'center',
      justifyContent: 'center',
    },
  });
}
