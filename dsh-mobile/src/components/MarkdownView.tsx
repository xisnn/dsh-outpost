/**
 * 轻量 Markdown 渲染。
 *
 * ## 为什么自己写
 *
 * 项目里原本**没有** markdown 库 —— 聊天里那些 `**加粗**` 是原样显示星号的。
 * 引一个 RN 的 markdown 库（react-native-markdown-display）要带
 * markdown-it + 一堆依赖，体积不小；而我们要支持的语法其实不多。
 *
 * 用到的语法：标题、加粗、斜体、行内代码、代码块、列表、引用、
 * 分割线、链接。表格单独处理（聊天里表格很常见）。
 *
 * ## 设计
 *
 * 解析和渲染分开：
 *   - `parseMarkdown(text)` → 块数组（纯函数，可单测）
 *   - `<MarkdownView>` → 按块渲染
 *
 * 行内样式（**加粗** 之类）用 `parseInline` 切成片段再逐段渲染。
 * 不追求 100% 符合 CommonMark，够用就行 —— 目标是让 AI 的输出好看，
 * 不是做通用 markdown 引擎。
 */

import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { MotionPressable as Pressable } from './MotionPressable';

import { useTheme } from '../design/theme';
import { typography } from '../design/typography';

import { parseMarkdown, parseInline, type Block, type Inline } from '../core/markdown';
import { useHorizontalGestureYield } from '../core/horizontalGestureYield';
import { CopyTextButton } from './CopyTextButton';

export { parseMarkdown, parseInline };

// ── 渲染 ────────────────────────────────────────────────────────────

function normalizeReplyFences(text: string) {
  if (!text.includes('```')) return text;
  let inCode = false;
  return text.replace(/^[^\S\r\n]*```(.*)$/gm, (line, info: string) => {
    if (inCode) {
      if (!info.trim()) inCode = false;
      return line;
    }
    inCode = true;
    return /^\w*\s*$/.test(info) ? line : '```';
  });
}

export function MarkdownView({
  text,
  /** 嵌在卡片里时传 false，避免双重内边距 */
  inset = true,
  reading = false,
  reply = false,
  onLongPress,
}: {
  text: string;
  inset?: boolean;
  reading?: boolean;
  reply?: boolean;
  /** 长按正文（标题/段落/列表/引用/表格）→ 聊天页弹「复制全文」面板 */
  onLongPress?: () => void;
}) {
  const tv = useTheme();
  const styles = useMemo(() => makeStyles(tv, reading, reply), [tv, reading, reply]);
  const blocks = useMemo(() => parseMarkdown(reply ? normalizeReplyFences(text) : text), [text, reply]);

  /*
    长按菜单挂在**非代码块**外层的 Pressable 上，而不是包住整个 MarkdownView：
      · Text 自己的 onLongPress 在 Fabric 下和嵌套行内 Text 一起用时不可靠；
      · 代码块（case 'code'）右上角有独立的 CopyTextButton（Pressable），
        如果被外层 Pressable 包住，Android 上容易出现父子 Pressable 抢点击，
        且长按代码会误弹「复制全文」面板而不是选中代码。
      · 因此代码块独立渲染，正文块各自挂 onLongPress。
  */
  return (
    <View style={inset ? styles.wrap : null}>
      {blocks.map((b, i) => {
        const node = <BlockView key={i} block={b} styles={styles} reply={reply} />;
        const gap = !reply || i === 0 ? 0 : b.kind === 'heading' ? 16 : blocks[i - 1].kind === 'heading' ? 8 : 12;
        const content = gap ? <View key={i} style={{ marginTop: gap }}>{node}</View> : node;
        if (!onLongPress || b.kind === 'code' || b.kind === 'hr') return content;
        return (
          <Pressable onLongPress={onLongPress} delayLongPress={400} key={i}>
            {content}
          </Pressable>
        );
      })}
    </View>
  );
}

/**
 * 正文文本的公共属性（目前为空：长按由外层 Pressable 承担）。
 *
 * ⚠️ 不要在这里加 `selectable`：Android 的原生文本选择由长按触发，
 * 和外层「长按弹复制菜单」会互相抢事件（实测两者都不触发）。
 * 正文的部分选择走聊天页的「选择文本」浮层（纯 Text + selectable，无手势竞争）。
 * 代码块不受影响：它没有长按菜单，仍然是 selectable。
 */
function bodyTextProps(_onLongPress?: () => void) {
  return { selectable: true as const };
}

function BlockView({
  block,
  styles,
  reply,
}: {
  block: Block;
  styles: ReturnType<typeof makeStyles>;
  reply: boolean;
}) {
  const textProps = bodyTextProps();
  const notifyHorizontalChild = useHorizontalGestureYield();

  switch (block.kind) {
    case 'heading': {
      // 1~6 级压成三档，手机上字号差异太大反而乱
      const size = reply
        ? block.level <= 2 ? typography.replyHeading : typography.replySubheading
        : block.level === 1 ? typography.heading : block.level === 2 ? styles.subheading : styles.smallHeading;
      return (
        <Text
          accessibilityRole="header"
          style={[styles.heading, size]}
          {...textProps}
        >
          {inlineText(parseInline(block.text), styles)}
        </Text>
      );
    }
    case 'paragraph':
      return (
        <Text style={styles.body} {...textProps}>
          {inlineText(parseInline(block.text), styles)}
        </Text>
      );
    case 'code':
      return (
        <View style={styles.codeBox} onTouchStart={() => notifyHorizontalChild?.()}>
          {/* 标题栏：左边语言名，右边一键复制。
              复制按钮是无描边的次要动作，保留独立触摸区域（见 CopyTextButton） */}
          <View style={styles.codeHead}>
            <Text style={styles.codeLang} numberOfLines={1}>
              {block.lang ?? 'code'}
            </Text>
            <CopyTextButton text={block.text} accessibilityLabel="复制代码" />
          </View>
          <Text style={styles.codeText} selectable>
            {block.text}
          </Text>
        </View>
      );
    case 'list':
      return (
        <View style={styles.list}>
          {block.items.map((it, i) => (
            <View key={i} style={styles.listRow}>
              <Text style={styles.bullet}>{block.ordered ? `${i + 1}.` : '•'}</Text>
              <Text style={styles.listText} {...textProps}>
                {inlineText(parseInline(it), styles)}
              </Text>
            </View>
          ))}
        </View>
      );
    case 'quote':
      return (
        <View style={styles.quote}>
          <Text style={styles.quoteText} {...textProps}>
            {inlineText(parseInline(block.text), styles)}
          </Text>
        </View>
      );
    case 'hr':
      return <View style={styles.hr} />;
    case 'table':
      return (
        <View style={styles.table}>
          <View style={[styles.tr, styles.thead]}>
            {block.header.map((c, i) => (
              <Text key={i} style={[styles.th, styles.td]} numberOfLines={3} {...textProps}>
                {c}
              </Text>
            ))}
          </View>
          {block.rows.map((r, ri) => (
            <View key={ri} style={styles.tr}>
              {block.header.map((_, ci) => (
                <Text key={ci} style={styles.td} numberOfLines={4} {...textProps}>
                  {r[ci] ?? ''}
                </Text>
              ))}
            </View>
          ))}
        </View>
      );
    default:
      return null;
  }
}

/** 把行内片段拼成一组 <Text> */
function inlineText(
  parts: Inline[],
  styles: ReturnType<typeof makeStyles>,
): React.ReactNode[] {
  return parts.map((p, i) => {
    switch (p.kind) {
      case 'bold':
        return (
          <Text key={i} style={styles.bold}>
            {p.text}
          </Text>
        );
      case 'italic':
        return (
          <Text key={i} style={styles.italic}>
            {p.text}
          </Text>
        );
      case 'code':
        return (
          <Text key={i} style={styles.inlineCode}>
            {p.text}
          </Text>
        );
      case 'link':
        // 不打开外链（避免引入 Linking 的权限问题），只做视觉区分
        return (
          <Text key={i} style={styles.link}>
            {p.text}
          </Text>
        );
      case 'image':
        // 图片语法但路径不是本地文件（外链 / 解析不了）。
        // 不显示感叹号，只显示 alt 文字，避免出现「!标题」这种残片。
        return <Text key={i}>{p.text}</Text>;
      default:
        return <Text key={i}>{p.text}</Text>;
    }
  });
}

function makeStyles(tv: ReturnType<typeof useTheme>, reading: boolean, reply: boolean) {
  const C = tv.colors;
  const body = reply ? typography.reply : reading ? typography.reading : typography.body;
  return StyleSheet.create({
    wrap: { paddingHorizontal: tv.layout.screenPadding },
    heading: {
      color: C.text,
      marginTop: reply ? 0 : tv.space.lg,
      marginBottom: reply ? 0 : tv.space.xs,
    },
    subheading: { ...typography.heading, fontSize: 18, lineHeight: 27 },
    smallHeading: typography.reading,
    body: { ...body, color: C.text, marginBottom: reply ? 0 : tv.space.sm },
    bold: { fontWeight: tv.weight.semibold },
    italic: { fontStyle: 'italic' },
    inlineCode: {
      fontFamily: 'monospace',
      fontSize: tv.type.sm,
      color: C.brand,
      backgroundColor: C.brandWash,
      borderRadius: 4,
    },
    link: { color: C.accent, textDecorationLine: 'underline' },
    codeBox: {
      backgroundColor: C.bgCard,
      borderRadius: tv.radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      overflow: 'hidden',
      marginVertical: reply ? 0 : tv.space.sm,
    },
    codeHead: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: tv.space.sm,
      minHeight: 44,
      backgroundColor: C.bgOverlay,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: C.border,
    },
    codeLang: {
      color: C.textSecondary,
      fontSize: tv.type.micro,
      flexShrink: 1,
      marginRight: 8,
    },
    codeText: {
      padding: tv.space.md,
      fontFamily: 'monospace',
      fontSize: reply ? 13 : tv.type.xs,
      lineHeight: reply ? 19 : tv.type.xs * 1.5,
      color: C.text,
    },
    list: { marginBottom: reply ? 0 : tv.space.sm, ...(reply ? { gap: 4 } : {}) },
    listRow: { flexDirection: 'row', ...(reply ? {} : { marginVertical: 2 }) },
    bullet: {
      color: C.textSecondary,
      ...(reply ? typography.reply : { fontSize: body.fontSize, lineHeight: body.lineHeight }),
      minWidth: 22,
      paddingRight: tv.space.xs,
    },
    listText: {
      ...body,
      flex: 1,
      minWidth: 0,
      color: C.text,
    },
    quote: {
      borderLeftWidth: 2,
      borderLeftColor: C.accentDim,
      paddingLeft: tv.space.md,
      marginVertical: reply ? 0 : tv.space.sm,
    },
    quoteText: {
      ...body,
      color: C.textSecondary,
    },
    hr: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: C.border,
      marginVertical: reply ? 0 : tv.space.md,
    },
    table: {
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      borderRadius: tv.radius.sm,
      overflow: 'hidden',
      marginVertical: reply ? 0 : tv.space.sm,
    },
    tr: { flexDirection: 'row' },
    thead: { backgroundColor: C.bgCard },
    th: { fontWeight: tv.weight.semibold },
    td: {
      flex: 1,
      color: C.text,
      fontSize: tv.type.xs,
      lineHeight: tv.type.xs * 1.45,
      paddingHorizontal: 6,
      paddingVertical: 5,
      borderRightWidth: StyleSheet.hairlineWidth,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
  });
}
