import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Modal, ScrollView, StyleSheet, Text, View } from 'react-native';

import { agentClient, type AgentPptOutline } from '../core/agent';
import { useTheme } from '../design/theme';
import { useReduceMotion } from '../design/useReduceMotion';
import { MotionPressable as Pressable } from './MotionPressable';

type OutlineState =
  | { phase: 'loading' }
  | { phase: 'ready'; outline: AgentPptOutline }
  | { phase: 'error'; message: string };

export function AgentPptPreviewModal({ name, relativePath, onClose, actions }: {
  name: string;
  relativePath: string;
  onClose: () => void;
  actions: React.ReactNode;
}) {
  const tv = useTheme();
  const reducedMotion = useReduceMotion();
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const [state, setState] = useState<OutlineState>({ phase: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [expandedNotes, setExpandedNotes] = useState<Record<number, boolean>>({});

  useEffect(() => {
    let active = true;
    setState({ phase: 'loading' });
    void (async () => {
      try {
        const outline = await agentClient.readWorkspacePptOutline(relativePath);
        if (active) setState({ phase: 'ready', outline });
      } catch (failure) {
        const message = String((failure as Error)?.message ?? failure ?? '读取失败');
        if (active) setState({ phase: 'error', message });
      }
    })();
    return () => { active = false; };
  }, [relativePath, attempt]);

  return (
    <Modal visible transparent animationType={reducedMotion ? 'none' : 'fade'} onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.panel} accessibilityViewIsModal>
          <View style={styles.header}>
            <View style={styles.identity}>
              <Text style={styles.fileName} numberOfLines={1} ellipsizeMode="middle" accessibilityRole="header">
                {name}
              </Text>
              <Text style={styles.detail} accessibilityLiveRegion="polite">
                {state.phase === 'ready' ? `PowerPoint 大纲 · ${state.outline.slideCount} 页` : 'PowerPoint 大纲'}
              </Text>
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="关闭演示预览" onPress={onClose} style={styles.button}>
              <Text style={styles.buttonText}>关闭</Text>
            </Pressable>
          </View>
          <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
            {state.phase === 'loading' ? (
              <View style={styles.status}>
                <ActivityIndicator color={tv.colors.brand} />
                <Text style={styles.detail} accessibilityLiveRegion="polite">正在读取幻灯片大纲…</Text>
              </View>
            ) : null}
            {state.phase === 'error' ? (
              <View style={styles.status}>
                <Text style={styles.error} role="alert" accessibilityLiveRegion="assertive">
                  读取幻灯片大纲失败：{state.message}
                </Text>
                <Pressable accessibilityRole="button" onPress={() => setAttempt((value) => value + 1)} style={styles.button}>
                  <Text style={styles.buttonText}>重试</Text>
                </Pressable>
              </View>
            ) : null}
            {state.phase === 'ready' ? (
              <>
                {state.outline.truncated ? (
                  <Text style={styles.detail}>已显示 {state.outline.slides.length} / {state.outline.slideCount} 页，部分内容已省略</Text>
                ) : null}
                {state.outline.slides.length === 0 ? <Text style={styles.detail}>暂无可预览的幻灯片</Text> : null}
                {state.outline.slides.map((slide) => {
                  const expanded = Boolean(expandedNotes[slide.index]);
                  const excerpt = [
                    ...slide.tableRows.slice(0, 3).map((row) => row.join(' · ')),
                    ...slide.items.slice(0, 4),
                  ].join('\n');
                  return (
                    <View key={slide.index} style={styles.slideSection}>
                      <View style={styles.slide}>
                        <Text style={styles.detail} numberOfLines={1}>
                          第 {slide.index} 页{slide.imageCount > 0 ? ` · ${slide.imageCount} 张图片` : ''}
                        </Text>
                        <Text style={styles.slideTitle} accessibilityRole="header" numberOfLines={2}>
                          {slide.title || '未命名幻灯片'}
                        </Text>
                        {excerpt ? <Text style={styles.excerpt} numberOfLines={4}>{excerpt}</Text> : null}
                      </View>
                      {slide.notes ? (
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`第 ${slide.index} 页演讲者备注`}
                          accessibilityState={{ expanded }}
                          onPress={() => setExpandedNotes((entries) => ({ ...entries, [slide.index]: !entries[slide.index] }))}
                          style={styles.button}
                        >
                          <Text style={styles.buttonText}>{expanded ? '收起演讲者备注' : '展开演讲者备注'}</Text>
                        </Pressable>
                      ) : null}
                      {slide.notes && expanded ? <Text style={styles.notes} selectable>{slide.notes}</Text> : null}
                    </View>
                  );
                })}
              </>
            ) : null}
          </ScrollView>
          <View style={styles.footer}>{actions}</View>
        </View>
      </View>
    </Modal>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  return StyleSheet.create({
    backdrop: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      paddingHorizontal: tv.layout.screenPadding,
      backgroundColor: C.scrim,
    },
    panel: {
      height: '88%',
      width: '100%',
      maxWidth: tv.layout.chatMaxWidth,
      borderRadius: tv.radius.xl,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      backgroundColor: C.surfaceElevated,
      overflow: 'hidden',
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: tv.space.sm,
      padding: tv.space.md,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: C.border,
    },
    identity: { flex: 1, minWidth: 0, gap: tv.space.xxs },
    fileName: { color: C.text, fontSize: tv.type.base, fontWeight: tv.weight.semibold },
    detail: { color: C.textSecondary, fontSize: tv.type.xs, lineHeight: tv.type.xs * tv.type.lineHeight },
    button: {
      alignSelf: 'flex-start',
      alignItems: 'center',
      justifyContent: 'center',
      minHeight: 48,
      minWidth: 48,
      paddingHorizontal: tv.space.sm,
      backgroundColor: C.fillControl,
      borderRadius: tv.radius.sm,
    },
    buttonText: { color: C.text, fontSize: tv.type.sm, fontWeight: tv.weight.medium },
    scroll: { flex: 1 },
    content: { padding: tv.space.md, gap: tv.space.md },
    status: { alignItems: 'center', gap: tv.space.sm, paddingVertical: tv.space.lg },
    error: { color: C.danger, fontSize: tv.type.sm },
    slideSection: { gap: tv.space.xs },
    slide: {
      aspectRatio: 16 / 9,
      backgroundColor: C.bgRaised,
      borderColor: C.border,
      borderWidth: StyleSheet.hairlineWidth,
      borderStartWidth: 3,
      borderStartColor: C.brand,
      borderRadius: tv.radius.md,
      padding: tv.space.md,
      gap: tv.space.xs,
      overflow: 'hidden',
    },
    slideTitle: { color: C.text, fontSize: tv.type.lg, fontWeight: tv.weight.semibold },
    excerpt: { color: C.textSecondary, fontSize: tv.type.sm, lineHeight: tv.type.sm * tv.type.lineHeight },
    notes: {
      color: C.text,
      fontSize: tv.type.sm,
      lineHeight: tv.type.sm * tv.type.lineHeight,
      padding: tv.space.sm,
      backgroundColor: C.bgCard,
      borderRadius: tv.radius.sm,
    },
    footer: {
      padding: tv.space.md,
      gap: tv.space.xs,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: C.border,
    },
  });
}
