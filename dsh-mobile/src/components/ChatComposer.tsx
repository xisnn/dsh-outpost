/** Controlled input surface; ChatScreen owns drafts, staging and send state. */
import { ThemedTextInput as TextInput } from './ThemedTextInput';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Animated, Easing, Image, Platform, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { MotionPressable as Pressable } from './MotionPressable';
import { useTheme } from '../design/theme';
import { MotionCollapse } from './MotionCollapse';
import { continuity, MOTION, useMotionPreference } from '../design/motion';
import { formatBytes } from '../core/picker';
import { FileTypeBadge } from './FileTypeBadge';
import { VoiceHoldButton } from './VoiceHoldButton';
import { showsCallButton } from '../core/voiceCall';
import { capsuleContainerStyle, capsuleTextStyle, computeGlyphOpticalOffset } from '../rurea/capsuleOptics';

interface ComposerAttachment {
  id: string;
  kind: 'image' | 'file';
  uri: string;
  name: string;
  mimeType?: string;
  size?: number;
  summary?: string;
}

function isComposerVideo(att: Pick<ComposerAttachment, 'name' | 'mimeType'>): boolean {
  return (
    att.mimeType?.toLowerCase().startsWith('video/') ||
    /\.(mp4|mov|m4v|webm|mkv|3gp)$/i.test(att.name)
  );
}

const IMAGE_TILE_SIZE = 60;

export function formatComposerAttachmentTitle(name: string): string {
  const trimmed = name.trim();
  const stripped = trimmed.replace(/\.jpe?g$/i, '');
  return stripped || trimmed;
}

export function composerScreenBadge(name: string): string {
  const match = name.trim().match(/^屏幕\s*(\d+)/);
  return match ? `屏幕 ${match[1]}` : '截屏';
}

export function ChatComposer({
  value, attachments, sending, uploading, running, maxLength, sendScope, enabled = true,
  onChangeText, onAddAttachment, onRemoveAttachment, onSend, onStop, selection, onSelectionChange, focusRequest,
  attachmentsEnabled = true, showStopButton = true, placeholder = '发消息…',
  brandSend = false, footerLeft, tools, onVoiceResult, onVoiceCall, onInstallPack,
}: {
  value: string;
  attachments: readonly ComposerAttachment[];
  sending: boolean;
  uploading: boolean;
  running: boolean;
  maxLength: number;
  /** New connection / conversation / visibility invalidates a previous send handler. */
  sendScope?: object | string;
  enabled?: boolean;
  /** 本机管家暂不支持附件上传。 */
  attachmentsEnabled?: boolean;
  /** 是否在输入栏内渲染「打断」胶囊；Rurea 主聊天页由会话流内停止按钮承担，设为 false 避免重复拥挤。 */
  showStopButton?: boolean;
  placeholder?: string;
  /** CDS 品牌主发送键与抬升输入终端底色 */
  brandSend?: boolean;
  /** 工具栏左侧自定义指示胶囊 */
  footerLeft?: React.ReactNode;
  tools?: readonly { title: string; label: string; icon?: string; run: () => void }[];
  onChangeText: (value: string) => void;
  focusRequest?: number;
  selection?: {start: number; end: number};
  onSelectionChange?: (selection: {start: number; end: number}) => void;
  onAddAttachment: () => void;
  onRemoveAttachment: (id: string) => void;
  onSend: (mode: 'queue' | 'steer') => void;
  onVoiceResult?: (text: string, send: boolean) => void;
  onVoiceCall?: () => void;
  onInstallPack?: () => void;
  onStop: () => void;
}) {
  const tv = useTheme();
  const [open, setOpen] = useState(false);
  const [moreTools, setMoreTools] = useState(false);
  const reduceMotion = useMotionPreference();
  const angle = useRef(new Animated.Value(0)).current;
  const page = useRef(new Animated.Value(0)).current;
  const [closing, setClosing] = useState(false);
  useEffect(() => {
    const target = open ? 1 : 0;
    const finish = () => {
      if (!open) { setClosing(false); setMoreTools(false); }
    };
    if (reduceMotion) { angle.setValue(target); finish(); return; }
    const animation = Animated.timing(angle, { toValue: target, duration: MOTION.drawer, easing: Easing.linear, useNativeDriver: true });
    animation.start(({ finished }) => { if (finished) finish(); });
    return () => animation.stop();
  }, [angle, open, reduceMotion]);
  useEffect(() => {
    const target = moreTools ? 1 : 0;
    if (reduceMotion || !open && !closing) { page.setValue(target); return; }
    const animation = Animated.timing(page, { toValue: target, duration: MOTION.page, easing: continuity, useNativeDriver: true });
    animation.start();
    return () => animation.stop();
  }, [moreTools, page, reduceMotion, open, closing]);
  const closeDrawer = () => {
    if (open && !reduceMotion) setClosing(true);
    if (reduceMotion) setMoreTools(false);
    setOpen(false);
  };
  const inputRef = useRef<TextInput>(null);
  useEffect(() => {
    if (focusRequest !== undefined && enabled) inputRef.current?.focus();
  }, [focusRequest, enabled]);
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const [focused, setFocused] = useState(false);
  const [railViewportWidth, setRailViewportWidth] = useState(0);
  const [railContentWidth, setRailContentWidth] = useState(0);
  const [railScrollX, setRailScrollX] = useState(0);
  useEffect(() => {
    if (attachments.length === 0) {
      setRailContentWidth(0);
      setRailScrollX(0);
    }
  }, [attachments.length]);
  const railOverflows = railViewportWidth > 0 && railContentWidth > railViewportWidth + 2;
  const fadeLeft = railOverflows && railScrollX > 2;
  const fadeRight = railOverflows && railScrollX < railContentWidth - railViewportWidth - 2;
  const surfaceBg = brandSend ? tv.colors.surfaceElevated : tv.colors.bgRaised;
  const {fontScale} = useWindowDimensions();
  const [surfaceWidth, setSurfaceWidth] = useState(0);
  const [wrapped, setWrapped] = useState<{length: number; width: number; scale: number} | null>(null);
  // Latch a measured wrap until the draft gets shorter. Measuring the wider
  // expanded input must not immediately collapse it and cause a layout loop.
  const expanded = open || closing || running || uploading || attachments.length > 0 || Boolean(footerLeft) || value.includes('\n') || value.length >= maxLength ||
    !!(value.length && wrapped && value.length >= wrapped.length && wrapped.width === surfaceWidth && wrapped.scale === fontScale);
  const canSend = enabled && !sending && (!!value.trim() || attachments.length > 0);
  const hasVoiceCall = !!onVoiceCall;
  const callAction = showsCallButton(hasVoiceCall, value, attachments.length, sending);
  const morph = useRef(new Animated.Value(callAction ? 0 : 1)).current;
  useEffect(() => {
    const target = callAction ? 0 : 1;
    if (reduceMotion || !hasVoiceCall) { morph.setValue(target); return; }
    const animation = Animated.timing(morph, { toValue: target, duration: MOTION.toggle, easing: continuity, useNativeDriver: true });
    animation.start();
    return () => animation.stop();
  }, [callAction, morph, reduceMotion, hasVoiceCall]);
  const actionDisabled = callAction ? !enabled || uploading : !canSend;
  const scope = useMemo(() => ({}), [sendScope, running, enabled]);
  const live = useRef({ scope, canSend });
  live.current = { scope, canSend };
  const submit = () => {
    if (live.current.scope !== scope || !live.current.canSend) return;
    live.current.canSend = false;
    closeDrawer();
    onSend('queue');
  };

  const actions = (tools ?? []).map(tool => ({ ...tool, run: () => { closeDrawer(); tool.run(); } }));
  const pages = actions.length <= 6 ? [actions] : [
    [...actions.slice(0, 5), { title: '更多', label: '更多工具', icon: '···', run: () => setMoreTools(true) }],
    [...actions.slice(5), { title: '返回', label: '返回常用工具', icon: '‹', run: () => setMoreTools(false) }],
  ];

  return (
    <View style={[styles.surface, focused ? styles.surfaceFocused : null, !expanded && styles.surfaceCompact, brandSend ? styles.surfaceBrand : null]}
      onLayout={event => setSurfaceWidth(event.nativeEvent.layout.width)}>
      {attachments.length > 0 ? (
        <View
          style={styles.attachmentViewport}
          onLayout={event => setRailViewportWidth(event.nativeEvent.layout.width)}
        >
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            scrollEventThrottle={32}
            onContentSizeChange={width => setRailContentWidth(width)}
            onScroll={event => setRailScrollX(event.nativeEvent.contentOffset.x)}
            style={styles.attachmentScroll}
            contentContainerStyle={styles.attachmentRail}
          >
            {attachments.map(attachment => {
              if (attachment.kind === 'image') {
                const summaryHint = attachment.summary?.replace(/\s+/g, ' ').trim();
                return (
                  <View key={attachment.id} style={styles.imageCard}>
                    <Image source={{ uri: attachment.uri }} style={styles.imageThumb} resizeMode="cover" />
                    {summaryHint ? (
                      <View
                        style={styles.screenBadge}
                        pointerEvents="none"
                        accessible={false}
                        importantForAccessibility="no-hide-descendants"
                      >
                        <Text style={styles.screenBadgeText} numberOfLines={1}>
                          {composerScreenBadge(attachment.name)}
                        </Text>
                      </View>
                    ) : null}
                    <Pressable
                      onPress={() => onRemoveAttachment(attachment.id)}
                      style={styles.imageRemove}
                      hitSlop={4}
                      feedback="opacity"
                      haptic="tap"
                      accessibilityRole="button"
                      accessibilityLabel={`移除 ${attachment.name}`}
                      accessibilityHint={summaryHint ? `含屏幕摘要：${summaryHint.slice(0, 60)}` : undefined}
                    >
                      <View style={styles.imageRemoveBadge}>
                        <Text style={styles.imageRemoveText}>×</Text>
                      </View>
                    </Pressable>
                  </View>
                );
              }
              const displayName = formatComposerAttachmentTitle(attachment.name);
              const sizeLabel = attachment.size !== undefined ? formatBytes(attachment.size) : '';
              const video = isComposerVideo(attachment);
              const metaLine = attachment.summary
                ? attachment.summary
                : video
                  ? `${sizeLabel ? `${sizeLabel} · ` : ''}视频`
                  : sizeLabel;
              return (
                <View key={attachment.id} style={styles.fileCard}>
                  <FileTypeBadge name={attachment.name} compact />
                  <View style={styles.fileBody}>
                    <Text style={styles.fileName} numberOfLines={1} ellipsizeMode="tail">{displayName}</Text>
                    {metaLine ? (
                      <Text style={styles.fileSize} numberOfLines={1} ellipsizeMode="tail">{metaLine}</Text>
                    ) : null}
                  </View>
                  <Pressable
                    onPress={() => onRemoveAttachment(attachment.id)}
                    style={styles.fileRemove}
                    feedback="opacity"
                    haptic="tap"
                    accessibilityRole="button"
                    accessibilityLabel={`移除 ${attachment.name}`}
                  >
                    <View style={styles.fileRemoveBadge}>
                      <Text style={styles.fileRemoveText}>×</Text>
                    </View>
                  </Pressable>
                </View>
              );
            })}
          </ScrollView>
          {fadeLeft ? (
            <View pointerEvents="none" style={[styles.edgeFade, styles.edgeFadeLeft]}>
              {[0.88, 0.56, 0.24].map((opacity, idx) => (
                <View key={idx} style={[styles.edgeFadeBand, { backgroundColor: surfaceBg, opacity }]} />
              ))}
            </View>
          ) : null}
          {fadeRight ? (
            <View pointerEvents="none" style={[styles.edgeFade, styles.edgeFadeRight]}>
              {[0.24, 0.56, 0.88].map((opacity, idx) => (
                <View key={idx} style={[styles.edgeFadeBand, { backgroundColor: surfaceBg, opacity }]} />
              ))}
            </View>
          ) : null}
        </View>
      ) : null}

      <TextInput
        ref={inputRef}
        style={[styles.input, !expanded && styles.inputCompact, !expanded && onVoiceResult && {marginRight: 106}]}
        onContentSizeChange={event => {
          const singleLineHeight = tv.type.base * 1.4 * fontScale + (Platform.OS === 'ios' ? 16 : 12);
          if (!expanded && value.length > 0 && event.nativeEvent.contentSize.height > singleLineHeight + 4) {
            setWrapped({length: value.length, width: surfaceWidth, scale: fontScale});
          }
        }}
        value={value}
        onChangeText={onChangeText}
        selection={selection}
        onSelectionChange={event => onSelectionChange?.(event.nativeEvent.selection)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        accessibilityLabel="消息输入框"
        placeholder={uploading ? '正在上传附件…' : placeholder}
        placeholderTextColor={tv.colors.textTertiary}
        multiline
        maxLength={maxLength}
        underlineColorAndroid="transparent"
      />
      {value.length >= maxLength ? (
        <Text style={styles.limitHint}>已达 {maxLength} 字草稿上限，继续输入请先发送或删减</Text>
      ) : null}

      <View pointerEvents="box-none" style={[styles.toolbar, !expanded && styles.toolbarCompact]}>
        <View pointerEvents="box-none" style={styles.actions}>
          {tools && <Pressable accessibilityRole="button" accessibilityLabel={open ? '收起工具' : '展开工具'} accessibilityState={{expanded: open}}
            haptic="tap" onPress={() => { if (open) closeDrawer(); else { setClosing(false); setOpen(true); } }} style={styles.add}>
            <Animated.Text style={[styles.addIcon, { transform: [{ rotate: angle.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '45deg'] }) }] }]}>＋</Animated.Text>
          </Pressable>}
          {footerLeft}
          {attachmentsEnabled ? (
            <Pressable
              onPress={onAddAttachment}
              disabled={sending}
              style={[styles.add, sending ? styles.muted : null]}
              accessibilityRole="button"
              accessibilityLabel="添加附件"
              accessibilityState={{ disabled: sending }}
            >
              <Text style={styles.addIcon}>＋</Text>
              {expanded ? <Text style={styles.addText}>添加</Text> : null}
            </Pressable>
          ) : null}
          {running && showStopButton ? (
            <Pressable onPress={onStop} style={styles.stop} accessibilityRole="button" accessibilityLabel="打断当前回复">
              <View style={styles.stopDot} />
              <Text style={styles.stopText}>打断</Text>
            </Pressable>
          ) : null}
        </View>
        <View style={styles.sendActions}>
        {onVoiceResult && <VoiceHoldButton enabled={enabled && !sending && !uploading} onResult={onVoiceResult} onInstallPack={onInstallPack} />}
        <Pressable
          onPress={callAction ? onVoiceCall : submit}
          disabled={actionDisabled}
          style={[styles.send, brandSend ? styles.sendBrand : null, actionDisabled ? styles.sendDisabled : null, onVoiceCall && !sending && {backgroundColor: tv.colors.brandWash}]}
          accessibilityRole="button"
          accessibilityLabel={callAction ? '进入语音通话' : '发送消息'}
          feedback="button"
          haptic="tap"
          accessibilityHint={!callAction && running ? '将这条消息排到下一轮' : undefined}
          accessibilityState={{ disabled: actionDisabled, busy: sending }}
        >
          {sending ? <ActivityIndicator color={tv.colors.textSecondary} size="small" /> : onVoiceCall ? <>
            <View accessible={false} importantForAccessibility="no-hide-descendants" style={styles.wave}>
              {[8, 16, 22, 13, 7].map((height, i) => <View key={i} style={{height, width: 3, borderRadius: 2, backgroundColor: tv.colors.brand}} />)}
            </View>
            <Animated.View pointerEvents="none" style={[styles.send, {position: 'absolute', opacity: morph, transform: [{scale: morph.interpolate({inputRange: [0, 1], outputRange: [0.82, 1]})}]}]}>
              <Text style={styles.sendIcon}>↑</Text>
            </Animated.View>
          </> : <Text style={[styles.sendIcon, brandSend ? styles.sendBrandIcon : null, !canSend ? styles.sendIconDisabled : null]}>↑</Text>}
        </Pressable>
        </View>
      </View>
      {tools && <MotionCollapse open={open} duration={MOTION.drawer}>
        <Animated.View style={{ opacity: reduceMotion ? 1 : angle, transform: [{ translateY: reduceMotion ? 0 : angle.interpolate({ inputRange: [0, 1], outputRange: [12, 0] }) }] }}>
          {pages.map((drawerTools, pageIndex) => {
            const active = pageIndex === (moreTools ? 1 : 0);
            if (reduceMotion && !active) return null;
            return <Animated.View key={pageIndex} pointerEvents={active ? 'auto' : 'none'} accessibilityElementsHidden={!active}
              importantForAccessibility={active ? 'auto' : 'no-hide-descendants'}
              style={[styles.tools, !active && styles.inactivePage, {
                opacity: reduceMotion ? Number(active) : page.interpolate({ inputRange: [0, 1], outputRange: pageIndex ? [0, 1] : [1, 0] }),
                transform: [{ translateX: reduceMotion ? 0 : page.interpolate({ inputRange: [0, 1], outputRange: pageIndex ? [22, 0] : [0, -22] }) }],
              }]}>
              {Array.from({ length: Math.ceil(drawerTools.length / 3) }, (_, row) => <View key={row} style={styles.toolRow}>
                {drawerTools.slice(row * 3, row * 3 + 3).map((tool, col) => {
                  const start = pageIndex ? 0 : (row * 3 + col) * MOTION.stagger / MOTION.drawer;
                  const entry = angle.interpolate({ inputRange: [start, 1], outputRange: [0, 1], extrapolate: 'clamp' });
                  return <Animated.View key={tool.label} style={{ flex: 1, opacity: reduceMotion ? 1 : entry,
                    transform: [{ translateY: reduceMotion ? 0 : entry.interpolate({ inputRange: [0, 1], outputRange: [5, 0] }) }] }}>
                    <Pressable accessibilityRole="button" accessibilityLabel={tool.label} onPress={tool.run} style={styles.tool}>
                      <Text style={styles.toolIcon}>{tool.icon}</Text><Text style={styles.toolText}>{tool.title}</Text>
                    </Pressable>
                  </Animated.View>;
                })}
                {Array.from({ length: Math.max(0, (row + 1) * 3 - drawerTools.length) }, (_, i) => <View key={i} style={{ flex: 1 }} />)}
              </View>)}
            </Animated.View>;
          })}
        </Animated.View>
      </MotionCollapse>}
    </View>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  // Concentric geometry: outer surface radius (20) = inner card/viewport radius (12) + rail inset (8).
  const railInset = tv.space.sm;
  const innerRadius = Math.max(tv.radius.sm, tv.radius.xl - railInset);
  const shadowColor = tv.isDark ? '#09070E' : '#2E243B';
  return StyleSheet.create({
    surface: {
      marginHorizontal: tv.layout.screenPadding,
      backgroundColor: C.bgRaised,
      borderRadius: tv.radius.xl,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      paddingTop: railInset,
      paddingBottom: tv.space.xs,
      overflow: 'hidden',
      elevation: tv.isDark ? 1 : 2,
      shadowColor,
      shadowOpacity: tv.isDark ? 0.24 : 0.06,
      shadowRadius: 10,
      shadowOffset: { width: 0, height: 3 },
    },
    surfaceFocused: { borderColor: C.accentDim },
    surfaceBrand: { backgroundColor: C.surfaceElevated },
    surfaceCompact: {paddingTop: tv.space.xs},
    inputCompact: {marginHorizontal: 52, paddingHorizontal: tv.space.xs},
    toolbarCompact: {position: 'absolute', left: 0, right: 0, bottom: tv.space.xs, paddingTop: 0},
    input: {
      minHeight: 44,
      maxHeight: tv.layout.composerMaxHeight,
      color: C.text,
      fontSize: tv.type.base,
      lineHeight: tv.type.base * 1.4,
      paddingHorizontal: tv.space.lg,
      paddingTop: Platform.OS === 'ios' ? 8 : 6,
      paddingBottom: Platform.OS === 'ios' ? 8 : 6,
      textAlignVertical: 'top',
    },
    attachmentViewport: {
      position: 'relative',
      marginHorizontal: railInset,
      marginBottom: tv.space.xs,
      borderRadius: innerRadius,
      overflow: 'hidden',
    },
    attachmentScroll: { flexGrow: 0 },
    attachmentRail: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: tv.space.sm,
    },
    edgeFade: {
      position: 'absolute',
      top: 0,
      bottom: 0,
      width: 18,
      flexDirection: 'row',
    },
    edgeFadeLeft: { left: 0 },
    edgeFadeRight: { right: 0 },
    edgeFadeBand: { flex: 1 },
    imageCard: {
      width: IMAGE_TILE_SIZE,
      height: IMAGE_TILE_SIZE,
      borderRadius: innerRadius,
      backgroundColor: C.bgOverlay,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      overflow: 'hidden',
      position: 'relative',
    },
    imageThumb: {
      width: '100%',
      height: '100%',
    },
    screenBadge: {
      position: 'absolute',
      left: 4,
      bottom: 4,
      maxWidth: IMAGE_TILE_SIZE - 8,
      paddingHorizontal: 4,
      paddingVertical: 1.5,
      borderRadius: 6,
      backgroundColor: tv.isDark ? 'rgba(16, 14, 22, 0.78)' : 'rgba(26, 22, 34, 0.68)',
    },
    screenBadgeText: {
      color: '#FFFFFF',
      fontSize: 9,
      lineHeight: 11,
      fontWeight: tv.weight.semibold,
      includeFontPadding: false,
    },
    imageRemove: {
      position: 'absolute',
      top: 0,
      right: 0,
      width: 44,
      height: 44,
      alignItems: 'flex-end',
      justifyContent: 'flex-start',
      paddingTop: 4,
      paddingRight: 4,
    },
    imageRemoveBadge: {
      width: 20,
      height: 20,
      borderRadius: 10,
      backgroundColor: tv.isDark ? 'rgba(20, 18, 27, 0.80)' : 'rgba(28, 24, 36, 0.72)',
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: 'rgba(255, 255, 255, 0.28)',
      alignItems: 'center',
      justifyContent: 'center',
    },
    imageRemoveText: {
      color: '#FFFFFF',
      fontSize: 13,
      lineHeight: 15,
      fontWeight: tv.weight.semibold,
      includeFontPadding: false,
      marginTop: Platform.OS === 'android' ? -0.5 : -1,
    },
    fileCard: {
      flexDirection: 'row',
      alignItems: 'center',
      minWidth: 132,
      maxWidth: 184,
      height: IMAGE_TILE_SIZE,
      paddingLeft: tv.space.sm,
      paddingRight: 2,
      borderRadius: innerRadius,
      backgroundColor: C.bgCard,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    fileBody: { flexShrink: 1, minWidth: 44, marginLeft: tv.space.sm },
    fileName: { color: C.text, fontSize: tv.type.sm, fontWeight: tv.weight.medium },
    fileSize: { color: C.textSecondary, fontSize: tv.type.xs, marginTop: 2 },
    fileRemove: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
    fileRemoveBadge: {
      width: 22,
      height: 22,
      borderRadius: 11,
      backgroundColor: C.fillControl,
      alignItems: 'center',
      justifyContent: 'center',
    },
    fileRemoveText: {
      color: C.textSecondary,
      fontSize: 14,
      lineHeight: 16,
      fontWeight: tv.weight.semibold,
      includeFontPadding: false,
      marginTop: Platform.OS === 'android' ? -0.5 : -1,
    },
    limitHint: { color: C.warning, fontSize: tv.type.xs, paddingHorizontal: tv.space.lg, paddingTop: tv.space.xs },
    toolbar: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: tv.space.xs, paddingTop: tv.space.xs },
    actions: { flexDirection: 'row', alignItems: 'center', flexShrink: 1 },
    add: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', minWidth: 44, minHeight: 44, paddingHorizontal: tv.space.sm, borderRadius: tv.radius.md },
    addIcon: { color: C.textSecondary, fontSize: 22 },
    addText: { color: C.textSecondary, fontSize: tv.type.sm, marginLeft: tv.space.xs },
    sendActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    tools: { padding: tv.space.sm, gap: 8 },
    inactivePage: { position: 'absolute', left: 0, right: 0, top: 0 },
    toolRow: { flexDirection: 'row', gap: 8 },
    tool: {
      flex: 1,
      backgroundColor: C.bgCard,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      minHeight: 58,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: innerRadius,
      paddingVertical: 6,
      gap: 3,
    },
    toolIcon: { color: C.brand, fontSize: 19, includeFontPadding: false },
    toolText: { color: C.text, fontSize: tv.type.xs + 0.5, fontWeight: tv.weight.medium, textAlign: 'center' },
    muted: { opacity: 0.5 },
    stop: {
      ...capsuleContainerStyle({ height: 40, kind: 'leading-icon', leadingSize: 8 }),
      minHeight: 44,
      backgroundColor: C.dangerWash,
    },
    stopDot: { width: 8, height: 8, borderRadius: 2, backgroundColor: C.danger },
    stopText: { ...capsuleTextStyle(tv.type.sm), color: C.danger, fontWeight: tv.weight.semibold },
    send: { width: 44, height: 44, borderRadius: tv.radius.pill, backgroundColor: C.brand, justifyContent: 'center', alignItems: 'center' },
    wave: {flexDirection: 'row', alignItems: 'center', gap: 2},
    sendBrand: { backgroundColor: C.brand },
    sendDisabled: { backgroundColor: C.bgOverlay },
    sendIcon: {
      color: C.onBrand,
      fontSize: 22,
      fontWeight: tv.weight.semibold,
      includeFontPadding: false,
      textAlignVertical: 'center',
      transform: [{ translateY: computeGlyphOpticalOffset('↑').translateY }],
    },
    sendBrandIcon: { color: C.onBrand },
    sendIconDisabled: { color: C.textTertiary },
  });
}
