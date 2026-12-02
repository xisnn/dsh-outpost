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

interface ComposerAttachment {
  id: string;
  kind: 'image' | 'file';
  uri: string;
  name: string;
  size?: number;
  summary?: string;
}

export function ChatComposer({
  value, attachments, sending, uploading, running, maxLength, sendScope, enabled = true,
  onChangeText, onAddAttachment, onRemoveAttachment, onSend, onStop, selection, onSelectionChange, focusRequest,
  queueOnly = false, defaultMode = 'queue', attachmentsEnabled = true, placeholder = '发消息…',
  brandSend = false, footerLeft, tools, onVoiceResult, onVoiceCall,
}: {
  value: string;
  attachments: readonly ComposerAttachment[];
  sending: boolean;
  uploading: boolean;
  running: boolean;
  maxLength: number;
  /** New connection / conversation / visibility invalidates a previous choice. */
  sendScope?: object;
  enabled?: boolean;
  /** 本机管家只有显式排队，没有「插话」；隐藏队列/插话选择器。 */
  queueOnly?: boolean;
  defaultMode?: 'queue' | 'steer';
  /** 本机管家暂不支持附件上传。 */
  attachmentsEnabled?: boolean;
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
  const [choice, setChoice] = useState<{ scope: object; mode: 'queue' | 'steer' }>({ scope, mode: defaultMode });
  const mode = running && !queueOnly ? (choice.scope === scope ? choice.mode : defaultMode) : 'queue';
  const modePosition = useRef(new Animated.Value(mode === 'steer' ? 1 : 0)).current;
  const [modeWidth, setModeWidth] = useState(0);
  const [modeHeight, setModeHeight] = useState(0);
  useEffect(() => {
    const target = mode === 'steer' ? 1 : 0;
    if (reduceMotion || !running) { modePosition.setValue(target); return; }
    const animation = Animated.timing(modePosition, { toValue: target, duration: MOTION.segment, easing: continuity, useNativeDriver: true });
    animation.start();
    return () => animation.stop();
  }, [modePosition, mode, reduceMotion, running]);
  const live = useRef({ scope, canSend, sending });
  live.current = { scope, canSend, sending };
  const select = (next: 'queue' | 'steer') => {
    if (live.current.scope === scope && !live.current.sending && enabled) setChoice({ scope, mode: next });
  };
  const submit = () => {
    if (live.current.scope !== scope || !live.current.canSend) return;
    // The mode belongs to this message, never changes a persisted retry.
    live.current.canSend = false;
    setChoice({ scope, mode: defaultMode });
    closeDrawer();
    onSend(mode);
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
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          style={styles.attachmentScroll}
          contentContainerStyle={styles.attachmentRail}
        >
          {attachments.map(attachment => {
            return (
              <View key={attachment.id} style={styles.attachment}>
                {attachment.kind === 'image' ? (
                  <Image source={{ uri: attachment.uri }} style={styles.thumbnail} resizeMode="cover" />
                ) : (
                  <FileTypeBadge name={attachment.name} />
                )}
                <View style={styles.fileBody}>
                  <Text style={styles.fileName} numberOfLines={1} ellipsizeMode="middle">{attachment.name}</Text>
                  {attachment.summary ? <Text style={styles.fileSize} numberOfLines={2}>{attachment.summary}</Text> : attachment.size !== undefined ? <Text style={styles.fileSize}>{formatBytes(attachment.size)}</Text> : null}
                </View>
                <Pressable
                  onPress={() => onRemoveAttachment(attachment.id)}
                  style={styles.remove}
                  accessibilityRole="button"
                  accessibilityLabel={`移除 ${attachment.name}`}
                >
                  <Text style={styles.removeText}>×</Text>
                </Pressable>
              </View>
            );
          })}
        </ScrollView>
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

      {running && !queueOnly ? <View style={styles.sendModeWrap}>
        <View style={styles.sendModes} onLayout={e => setModeWidth(e.nativeEvent.layout.width / 2)} accessibilityRole="radiogroup" accessibilityLabel="运行中的消息处理方式">
          {modeWidth > 0 && modeHeight > 0 && <Animated.View accessible={false} pointerEvents="none" style={[styles.modeThumb, {
            width: modeWidth, height: modeHeight, transform: [
              { translateX: reduceMotion ? (mode === 'steer' ? modeWidth : 0) : modePosition.interpolate({ inputRange: [0, 1], outputRange: [0, modeWidth] }) },
              { scaleX: reduceMotion ? 1 : modePosition.interpolate({ inputRange: [0, 0.35, 1], outputRange: [1, 1.08, 1] }) },
            ],
          }]} />}
          {(['queue', 'steer'] as const).map(option => <Pressable
            key={option}
            accessibilityRole="radio"
            accessibilityLabel={option === 'queue' ? '下一轮处理' : '插话到当前轮'}
            accessibilityState={{ checked: mode === option, disabled: sending || !enabled }}
            disabled={sending || !enabled}
            onPress={() => select(option)}
            style={[styles.sendModeTarget, sending || !enabled ? styles.muted : null]}
          ><View onLayout={e => setModeHeight(e.nativeEvent.layout.height)} style={styles.sendMode}><Text style={[styles.sendModeText, mode === option ? styles.sendModeTextSelected : null]}>{option === 'queue' ? '下一轮' : '插话'}</Text></View></Pressable>)}
        </View>
        <Text style={styles.sendModeHint}>{mode === 'steer' ? '交给当前轮尽快处理，不会强停正在运行的工具' : '当前轮结束后，再处理这条消息'}</Text>
      </View> : null}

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
          {running ? (
            <Pressable onPress={onStop} style={styles.stop} accessibilityRole="button" accessibilityLabel="打断当前回复">
              <View style={styles.stopDot} />
              <Text style={styles.stopText}>打断</Text>
            </Pressable>
          ) : null}
        </View>
        <View style={styles.sendActions}>
        {onVoiceResult && <VoiceHoldButton enabled={enabled && !sending && !uploading} onResult={onVoiceResult} />}
        <Pressable
          onPress={callAction ? onVoiceCall : submit}
          disabled={actionDisabled}
          style={[styles.send, brandSend ? styles.sendBrand : null, actionDisabled ? styles.sendDisabled : null, onVoiceCall && !sending && {backgroundColor: tv.colors.brandWash}]}
          accessibilityRole="button"
          accessibilityLabel={callAction ? '进入语音通话' : '发送消息'}
          feedback="button"
          haptic="tap"
          accessibilityHint={!callAction && running ? queueOnly ? '排到当前任务之后执行' : mode === 'steer' ? '将这条消息插话到当前轮' : '将这条消息排到下一轮' : undefined}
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
  return StyleSheet.create({
    surface: {
      marginHorizontal: tv.layout.screenPadding,
      backgroundColor: C.bgRaised,
      borderRadius: tv.radius.xl,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      paddingTop: tv.space.sm,
      paddingBottom: tv.space.xs,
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
    attachmentScroll: { flexGrow: 0 },
    attachmentRail: { paddingHorizontal: tv.space.sm, paddingBottom: tv.space.xs, gap: tv.space.sm },
    attachment: {
      flexDirection: 'row',
      alignItems: 'center',
      minWidth: 176,
      maxWidth: 240,
      minHeight: 60,
      paddingLeft: tv.space.sm,
      borderRadius: tv.radius.md,
      backgroundColor: C.bgCard,
    },
    thumbnail: { width: 40, height: 40, borderRadius: tv.radius.sm, backgroundColor: C.bgOverlay },
    fileBody: { flexShrink: 1, minWidth: 64, marginLeft: tv.space.sm },
    fileName: { color: C.text, fontSize: tv.type.sm, fontWeight: tv.weight.medium },
    fileSize: { color: C.textSecondary, fontSize: tv.type.xs, marginTop: 2 },
    remove: { width: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
    removeText: { color: C.textSecondary, fontSize: 22 },
    limitHint: { color: C.warning, fontSize: tv.type.xs, paddingHorizontal: tv.space.lg, paddingTop: tv.space.xs },
    sendModeWrap: { paddingHorizontal: tv.space.sm, flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
    sendModes: { flexDirection: 'row', alignItems: 'center' },
    sendModeTarget: { minHeight: 44, minWidth: 52, justifyContent: 'center' },
    sendMode: { alignItems: 'center', paddingVertical: 4, paddingHorizontal: 8, borderRadius: tv.radius.sm },
    modeThumb: { position: 'absolute', left: 0, backgroundColor: C.brandWash, borderRadius: tv.radius.sm },
    sendModeText: { color: C.textSecondary, fontSize: tv.type.sm },
    sendModeTextSelected: { color: C.brand, fontWeight: tv.weight.semibold },
    sendModeHint: { flex: 1, minWidth: 96, color: C.textSecondary, fontSize: tv.type.xs },
    toolbar: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: tv.space.xs, paddingTop: tv.space.xs },
    actions: { flexDirection: 'row', alignItems: 'center', flexShrink: 1 },
    add: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', minWidth: 44, minHeight: 44, paddingHorizontal: tv.space.sm, borderRadius: tv.radius.md },
    addIcon: { color: C.textSecondary, fontSize: 22 },
    addText: { color: C.textSecondary, fontSize: tv.type.sm, marginLeft: tv.space.xs },
    sendActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    tools: { padding: tv.space.sm, gap: 6 },
    inactivePage: { position: 'absolute', left: 0, right: 0, top: 0 },
    toolRow: { flexDirection: 'row', gap: 6 },
    tool: { flex: 1, backgroundColor: C.fillControl, minHeight: 52, alignItems: 'center', justifyContent: 'center', borderRadius: tv.radius.md, paddingVertical: 4 },
    toolIcon: { color: C.brand, fontSize: 19, includeFontPadding: false },
    toolText: { color: C.text, fontSize: tv.type.sm, textAlign: 'center' },
    muted: { opacity: 0.5 },
    stop: { minHeight: 44, flexDirection: 'row', alignItems: 'center', paddingHorizontal: tv.space.sm, borderRadius: tv.radius.md },
    stopDot: { width: 8, height: 8, borderRadius: 2, backgroundColor: C.danger, marginRight: tv.space.xs },
    stopText: { color: C.danger, fontSize: tv.type.sm },
    send: { width: 44, height: 44, borderRadius: tv.radius.pill, backgroundColor: C.brand, justifyContent: 'center', alignItems: 'center' },
    wave: {flexDirection: 'row', alignItems: 'center', gap: 2},
    sendBrand: { backgroundColor: C.brand },
    sendDisabled: { backgroundColor: C.bgOverlay },
    sendIcon: { color: C.onBrand, fontSize: 22, fontWeight: tv.weight.semibold, marginTop: -2 },
    sendBrandIcon: { color: C.onBrand },
    sendIconDisabled: { color: C.textTertiary },
  });
}
