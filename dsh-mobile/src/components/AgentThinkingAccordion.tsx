/**
 * Rurea × CDS 独立思考折叠面板：
 * - 运行思考中自动展开并显示轻微脉动与动态计时；思考结束切换正文或工具后自动收起；
 * - 用户可随时手动展开/收起阅读或一键复制推理过程；
 * - 零外露调试符号，全部遵循主题语义色与等宽字体。
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { MotionPressable as Pressable } from './MotionPressable';
import { Collapse } from './ui';
import { copyTextToClipboard } from './clipboard';
import { useTheme } from '../design/theme';
import { formatThinkingDuration } from '../core/agentR4';

export function AgentThinkingAccordion({
  thinkingText,
  live = false,
  durationMs,
}: {
  thinkingText: string | null | undefined;
  live?: boolean;
  durationMs?: number | null;
}) {
  const tv = useTheme();
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const [userExpanded, setUserExpanded] = useState<boolean | null>(null);
  const [copied, setCopied] = useState(false);
  const [pulseStep, setPulseStep] = useState(0);
  const prevLiveRef = useRef(live);

  useEffect(() => {
    if (live && !prevLiveRef.current) {
      setUserExpanded(null);
    }
    prevLiveRef.current = live;
  }, [live]);

  useEffect(() => {
    if (!live) {
      setPulseStep(0);
      return;
    }
    const timer = setInterval(() => setPulseStep((prev) => (prev + 1) % 3), 380);
    return () => clearInterval(timer);
  }, [live]);

  const cleanText = thinkingText?.trim() ?? '';
  if (!cleanText && !live) return null;

  const expanded = userExpanded ?? live;
  const durationLabel = formatThinkingDuration(durationMs);

  const handleCopy = () => {
    if (!cleanText) return;
    copyTextToClipboard(cleanText);
    setCopied(true);
    setTimeout(() => setCopied(false), 1400);
  };

  return (
    <View style={styles.wrap}>
      <View style={styles.card}>
        <Pressable
          onPress={() => setUserExpanded(!expanded)}
          accessibilityRole="button"
          accessibilityLabel={expanded ? '收起思考过程' : '展开思考过程'}
          accessibilityState={{ expanded }}
          style={({ pressed }: { pressed: boolean }) => [
            styles.head,
            pressed ? { backgroundColor: tv.colors.bgCard } : null,
          ]}
        >
          <View style={styles.headLeft}>
            {live ? (
              <View style={styles.dotsRow}>
                {[0, 1, 2].map((idx) => (
                  <View
                    key={idx}
                    style={[
                      styles.dot,
                      {
                        backgroundColor: idx === 1 ? tv.colors.gold : tv.colors.brand,
                        opacity: pulseStep === idx ? 1 : 0.35,
                      },
                    ]}
                  />
                ))}
              </View>
            ) : (
              <View style={[styles.doneDot, { backgroundColor: tv.colors.textTertiary }]} />
            )}
            <Text style={styles.title}>{live ? '正在思考' : '思考过程'}</Text>
            {durationLabel ? (
              <View style={styles.durationBadge}>
                <Text style={styles.durationText}>{durationLabel}</Text>
              </View>
            ) : null}
          </View>
          <Text style={styles.chevron}>{expanded ? '收起 ▴' : '展开 ▾'}</Text>
        </Pressable>

        <Collapse open={expanded}>
          <View style={styles.body}>
            <ScrollView nestedScrollEnabled style={styles.bodyScroll}>
              <Text selectable style={styles.bodyText}>
                {cleanText || '正在整理推理思路…'}
              </Text>
            </ScrollView>
            {cleanText ? (
              <View style={styles.footerRow}>
                <Pressable
                  onPress={handleCopy}
                  accessibilityRole="button"
                  accessibilityLabel="复制思考过程"
                  style={styles.copyBtn}
                >
                  <Text style={styles.copyBtnText}>{copied ? '✓ 已复制' : '复制'}</Text>
                </Pressable>
              </View>
            ) : null}
          </View>
        </Collapse>
      </View>
    </View>
  );
}

const makeStyles = (tv: ReturnType<typeof useTheme>) => {
  const C = tv.colors;
  return StyleSheet.create({
    wrap: {
      marginBottom: tv.space.xs,
    },
    card: {
      borderRadius: tv.radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      backgroundColor: C.surfaceElevated,
      overflow: 'hidden',
    },
    head: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: tv.space.md,
      paddingVertical: tv.space.sm,
      gap: tv.space.sm,
    },
    headLeft: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: tv.space.xs,
      flex: 1,
      minWidth: 0,
    },
    dotsRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 3,
    },
    dot: {
      width: 5,
      height: 5,
      borderRadius: 2.5,
    },
    doneDot: {
      width: 6,
      height: 6,
      borderRadius: 3,
    },
    title: {
      color: C.textSecondary,
      fontSize: tv.type.xs,
      fontWeight: '600',
    },
    durationBadge: {
      paddingHorizontal: 6,
      paddingVertical: 1,
      borderRadius: tv.radius.pill,
      backgroundColor: C.bgCard,
      borderWidth: 1,
      borderColor: C.border,
    },
    durationText: {
      color: C.textTertiary,
      fontSize: tv.type.micro,
      fontFamily: 'monospace',
    },
    chevron: {
      color: C.textTertiary,
      fontSize: tv.type.micro + 0.5,
      fontWeight: '500',
    },
    body: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: C.border,
      paddingHorizontal: tv.space.md,
      paddingVertical: tv.space.sm,
      gap: tv.space.xs,
    },
    bodyScroll: {
      maxHeight: 190,
    },
    bodyText: {
      color: C.textSecondary,
      fontSize: tv.type.xs,
      lineHeight: 19,
      fontFamily: 'monospace',
    },
    footerRow: {
      flexDirection: 'row',
      justifyContent: 'flex-end',
    },
    copyBtn: {
      paddingHorizontal: tv.space.sm,
      paddingVertical: 3,
      borderRadius: tv.radius.pill,
      backgroundColor: C.bgCard,
      borderWidth: 1,
      borderColor: C.border,
    },
    copyBtnText: {
      color: C.textSecondary,
      fontSize: tv.type.micro + 0.5,
      fontWeight: '600',
    },
  });
};
