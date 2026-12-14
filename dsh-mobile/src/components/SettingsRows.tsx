/**
 * R27.14 设置页骨架组件。
 *
 * 尺寸全部来自 core/settingsLayout，不在组件里另写一套数字。
 * 行尾只有四种形态（arrow / value / capsule / switch），由 settingsHome 的注册表决定，
 * 组件只负责画。
 */
import React, { useCallback, useContext, useEffect, useMemo, useRef } from 'react';
import {
  Animated,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { ThemedTextInput as TextInput } from './ThemedTextInput';
import { MotionPressable as Pressable } from './MotionPressable';
import { switchColors } from '../design/switchColors';
import { useReduceMotion } from '../design/useReduceMotion';
import { useTheme } from '../design/theme';
import { typography } from '../design/typography';
import { PauseGlyph } from './VectorGlyphs';
import { CollapsibleDrawer } from './CollapsibleDrawer';
import type { FocusKey, FocusTarget, FocusTargetHost } from '../core/settingsFocus';
import {
  SETTINGS_CARD_BOTTOM,
  SETTINGS_CARD_RADIUS,
  SETTINGS_ATTENTION_DOT_SIZE,
  SETTINGS_DIVIDER_INSET_ICON,
  SETTINGS_DIVIDER_INSET_PLAIN,
  SETTINGS_DIVIDER_WIDTH,
  SETTINGS_FOCUS_FADE_IN_MS,
  SETTINGS_FOCUS_FADE_OUT_MS,
  SETTINGS_FOCUS_HOLD_MS,
  SETTINGS_FOCUS_PEAK_ALPHA_DARK,
  SETTINGS_FOCUS_PEAK_ALPHA_LIGHT,
  SETTINGS_FOCUS_SCROLL_PADDING,
  SETTINGS_GROUP_TITLE_BOTTOM,
  SETTINGS_GROUP_TITLE_LINE_HEIGHT,
  SETTINGS_GROUP_TITLE_SIZE,
  SETTINGS_GROUP_TITLE_TOP,
  SETTINGS_ICON_GAP,
  SETTINGS_ICON_GLYPH,
  SETTINGS_ICON_TILE,
  SETTINGS_ICON_TILE_RADIUS,
  SETTINGS_PAGE_MARGIN,
  SETTINGS_ROW_MIN_HEIGHT,
  SETTINGS_ROW_PADDING_H,
  SETTINGS_ROW_SUBTITLE_LINE_HEIGHT,
  SETTINGS_ROW_SUBTITLE_SIZE,
  SETTINGS_ROW_TEXT_PADDING_V,
  SETTINGS_ROW_TITLE_LINE_HEIGHT,
  SETTINGS_ROW_TITLE_SIZE,
  SETTINGS_ROW_VALUE_LINE_HEIGHT,
  SETTINGS_ROW_VALUE_SIZE,
  SETTINGS_SWITCH_HEIGHT,
  SETTINGS_SWITCH_WIDTH,
  SETTINGS_TITLE_SUBTITLE_GAP,
  SETTINGS_TRAILING_GAP,
  SETTINGS_VALUE_MAX_WIDTH_RATIO,
  type RowTone,
  type RowTrailingForm,
} from '../core/settingsLayout';

/** 页内定位的协调者：屏幕提供 host、滚动容器、内容容器宿主和当前请求。 */
export interface SettingsFocusContextValue {
  host: FocusTargetHost;
  scrollRef: React.RefObject<ScrollView | null>;
  /** ScrollView 内容容器的宿主：行的位置要相对它量，onLayout 给的 y 只相对父级卡片 */
  contentRef: React.RefObject<View>;
  request: FocusTarget | null;
}

export const SettingsFocusContext = React.createContext<SettingsFocusContextValue | null>(null);

function toneColor(
  tone: RowTone | undefined,
  colors: { textTertiary: string; warning: string; danger: string },
): string {
  if (tone === 'warn') return colors.warning;
  if (tone === 'bad') return colors.danger;
  return colors.textTertiary;
}

/** 组标题：卡片外上方，13/18 Medium。 */
export function SettingsGroupTitle({ text }: { text: string }) {
  const tv = useTheme();
  return (
    <Text
      accessibilityRole="header"
      style={{
        ...typography.meta,
        color: tv.colors.textSecondary,
        fontSize: SETTINGS_GROUP_TITLE_SIZE,
        lineHeight: SETTINGS_GROUP_TITLE_LINE_HEIGHT,
        fontWeight: tv.weight.medium,
        marginTop: SETTINGS_GROUP_TITLE_TOP,
        marginBottom: SETTINGS_GROUP_TITLE_BOTTOM,
        paddingHorizontal: SETTINGS_PAGE_MARGIN + 4,
      }}
    >
      {text}
    </Text>
  );
}

/** 分组卡片：圆角 16，卡片底部留 12（+下组标题 8 = 组间 20）。 */
export function SettingsCard({
  children,
  style,
}: {
  children: React.ReactNode;
  style?: object;
}) {
  const tv = useTheme();
  return (
    <View
      style={[
        {
          marginHorizontal: SETTINGS_PAGE_MARGIN,
          marginBottom: SETTINGS_CARD_BOTTOM,
          borderRadius: SETTINGS_CARD_RADIUS,
          backgroundColor: tv.colors.surfaceElevated,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: tv.colors.border,
          overflow: 'hidden',
        },
        style,
      ]}
    >
      {children}
    </View>
  );
}

/** 行间分隔线：0.5dp，起点对齐文字（有图标 60 / 无图标 16）。 */
export function SettingsDivider({ hasIcon }: { hasIcon: boolean }) {
  const tv = useTheme();
  return (
    <View
      style={{
        height: SETTINGS_DIVIDER_WIDTH,
        marginLeft: hasIcon ? SETTINGS_DIVIDER_INSET_ICON : SETTINGS_DIVIDER_INSET_PLAIN,
        backgroundColor: tv.colors.border,
      }}
    />
  );
}

type Measurable = {
  measureInWindow?: (callback: (x: number, y: number, width: number, height: number) => void) => void;
};

/** 量一个节点在窗口里的 y；没挂上、或还没量出高度时给 null。 */
function windowY(node: Measurable | null): Promise<number | null> {
  return new Promise((resolve) => {
    const measure = node?.measureInWindow;
    if (typeof measure !== 'function') {
      resolve(null);
      return;
    }
    try {
      measure.call(node, (_x, y, _width, height) => resolve(height > 0 ? y : null));
    } catch {
      resolve(null);
    }
  });
}

/**
 * 高亮 modifier 挂在卡片里面的行上；不能挂在有实色背景的卡片外层。
 *
 * 定位滚动按「行在 ScrollView 内容里的坐标」算：onLayout 的 y 只相对父级（卡片），
 * 嵌在卡片里的行拿到的都是 ≈0，所以这里量行与内容容器的窗口坐标之差。
 * 请求一到就先量一次（已经排版好的行直接命中）；排版还没落地（高度为 0）时，
 * 等 overlay 排版完成再量一次。
 */
function useRowFocus(focusKey: FocusKey | undefined) {
  const ctx = useContext(SettingsFocusContext);
  const reduceMotion = useReduceMotion();
  const anim = useRef(new Animated.Value(0)).current;
  const overlayRef = useRef<View | null>(null);
  const activeNonce = useRef<number | null>(null);
  const scrolledNonce = useRef<number | null>(null);
  const request = ctx?.request ?? null;

  const scrollIntoView = useCallback(
    (nonce: number) => {
      if (!ctx || scrolledNonce.current === nonce) return;
      const scroll = ctx.scrollRef.current;
      void Promise.all([windowY(overlayRef.current), windowY(ctx.contentRef.current)]).then(([rowY, contentY]) => {
        if (rowY === null || contentY === null || scrolledNonce.current === nonce) return;
        scrolledNonce.current = nonce;
        scroll?.scrollTo({
          y: Math.max(0, rowY - contentY - SETTINGS_FOCUS_SCROLL_PADDING),
          animated: !reduceMotion,
        });
      });
    },
    [ctx, reduceMotion],
  );

  useEffect(() => {
    if (!ctx || !focusKey || !request || request.id !== focusKey) return;
    ctx.host.consume(request);
    activeNonce.current = request.nonce;
    const frame = requestAnimationFrame(() => scrollIntoView(request.nonce));
    if (reduceMotion) {
      anim.setValue(1);
      const timer = setTimeout(() => anim.setValue(0), SETTINGS_FOCUS_HOLD_MS);
      return () => {
        cancelAnimationFrame(frame);
        clearTimeout(timer);
      };
    }
    const animation = Animated.sequence([
      Animated.timing(anim, { toValue: 1, duration: SETTINGS_FOCUS_FADE_IN_MS, useNativeDriver: false }),
      Animated.delay(SETTINGS_FOCUS_HOLD_MS),
      Animated.timing(anim, { toValue: 0, duration: SETTINGS_FOCUS_FADE_OUT_MS, useNativeDriver: false }),
    ]);
    animation.start();
    return () => {
      cancelAnimationFrame(frame);
      animation.stop();
    };
  }, [request, request?.nonce, request?.id, focusKey, scrollIntoView, ctx, reduceMotion, anim]);

  const onLayout = useCallback(() => {
    const nonce = activeNonce.current;
    if (nonce !== null) scrollIntoView(nonce);
  }, [scrollIntoView]);

  return { anim, overlayRef, onLayout };
}

/**
 * 给手写的行接上页内定位：`overlay` 必须放在行的**里面**（卡片实色背景之上），
 * 否则会被卡片底色盖住。位置按 overlay 所在的行量，调用方不用再传 onLayout。
 */
export function useFocusHighlight(focusKey?: FocusKey): { overlay: React.ReactNode } {
  const tv = useTheme();
  const { anim, overlayRef, onLayout } = useRowFocus(focusKey);
  const peak = tv.isDark ? SETTINGS_FOCUS_PEAK_ALPHA_DARK : SETTINGS_FOCUS_PEAK_ALPHA_LIGHT;
  const overlay = (
    <Animated.View
      ref={overlayRef}
      onLayout={onLayout}
      pointerEvents="none"
      style={[
        StyleSheet.absoluteFill,
        {
          backgroundColor: tv.colors.brand,
          opacity: anim.interpolate({ inputRange: [0, 1], outputRange: [0, peak] }),
        },
      ]}
    />
  );
  return { overlay };
}
export interface SettingsRowProps {
  title: string;
  /** 会随状态变化的那句话才给；首页各行不给静态副标题 */
  subtitle?: string;
  icon?: string;
  trailing: RowTrailingForm;
  /** value 形态的值 */
  value?: string;
  /** value 形态的语气；只有 warn / bad 才上色 */
  tone?: RowTone;
  /** capsule 形态的档位 */
  capsule?: { label: string; tone: RowTone };
  /** switch 形态 */
  checked?: boolean;
  busy?: boolean;
  onPress?: () => void;
  onValueChange?: (value: boolean) => void;
  /** 页内定位标识 */
  focusKey?: FocusKey;
  /** 读屏念的完整句子 */
  accessibilityLabel?: string;
  /** 读屏补充说明（为什么/什么时候生效） */
  accessibilityHint?: string;
  /** 仅显示小黄点，不附加“未设置”文案 */
  attention?: boolean;
  /** 折叠行提供展开态；普通导航行保持 undefined */
  expanded?: boolean;
  children?: React.ReactNode;
  testID?: string;
  /** 是不是这一组的第一行（第一行不画分隔线） */
  first?: boolean;
}

export function SettingsRow({
  title,
  subtitle,
  icon,
  trailing,
  value,
  tone,
  capsule,
  checked,
  busy,
  onPress,
  onValueChange,
  focusKey,
  accessibilityLabel,
  accessibilityHint,
  attention = false,
  expanded,
  children,
  testID,
  first,
}: SettingsRowProps) {
  const tv = useTheme();
  const { anim, overlayRef, onLayout } = useRowFocus(focusKey);
  const peak = tv.isDark ? SETTINGS_FOCUS_PEAK_ALPHA_DARK : SETTINGS_FOCUS_PEAK_ALPHA_LIGHT;
  const highlight = anim.interpolate({ inputRange: [0, 1], outputRange: [0, peak] });
  const pressable = trailing !== 'switch';
  const content = (
    <>
      <Animated.View
        ref={overlayRef}
        onLayout={onLayout}
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, { backgroundColor: tv.colors.brand, opacity: highlight }]}
      />
      {icon ? (
        <View style={[styles.iconTile, { backgroundColor: tv.colors.fillControl }]}>
          {icon === 'pause' ? (
            <PauseGlyph size={SETTINGS_ICON_GLYPH} color={tv.colors.textSecondary} />
          ) : (
            <Text
              style={{
                color: tv.colors.textSecondary,
                fontSize: SETTINGS_ICON_GLYPH,
                lineHeight: SETTINGS_ICON_GLYPH,
                textAlign: 'center',
              }}
            >
              {icon}
            </Text>
          )}
        </View>
      ) : null}
      <View style={styles.textColumn}>
        <Text
          style={{
            color: tv.colors.text,
            fontSize: SETTINGS_ROW_TITLE_SIZE,
            lineHeight: SETTINGS_ROW_TITLE_LINE_HEIGHT,
          }}
        >
          {title}
        </Text>
        {subtitle ? (
          <Text
            style={{
              color: tv.colors.textSecondary,
              fontSize: SETTINGS_ROW_SUBTITLE_SIZE,
              lineHeight: SETTINGS_ROW_SUBTITLE_LINE_HEIGHT,
              marginTop: SETTINGS_TITLE_SUBTITLE_GAP,
            }}
          >
            {subtitle}
          </Text>
        ) : null}
      </View>
      {attention ? (
        <View
          accessible={false}
          importantForAccessibility="no"
          style={[styles.attentionDot, { backgroundColor: tv.colors.gold }]}
        />
      ) : null}
      {trailing === 'value' ? (
        <Text
          numberOfLines={1}
          ellipsizeMode="tail"
          style={{
            color: toneColor(tone, tv.colors),
            fontSize: SETTINGS_ROW_VALUE_SIZE,
            lineHeight: SETTINGS_ROW_VALUE_LINE_HEIGHT,
            maxWidth: `${Math.round(SETTINGS_VALUE_MAX_WIDTH_RATIO * 100)}%`,
          }}
        >
          {value ?? ''}
        </Text>
      ) : null}
      {trailing === 'capsule' && capsule ? (
        <View style={[styles.capsule, { backgroundColor: tv.colors.fillControl }]}>
          <Text numberOfLines={1} style={{ color: toneColor(capsule.tone, tv.colors), fontSize: SETTINGS_ROW_SUBTITLE_SIZE }}>
            {capsule.label}
          </Text>
        </View>
      ) : null}
      {trailing === 'switch' ? (
        <Switch
          value={Boolean(checked)}
          disabled={busy}
          onValueChange={onValueChange}
          accessibilityLabel={accessibilityLabel ?? title}
          accessibilityHint={accessibilityHint}
          testID={testID}
          style={{ width: SETTINGS_SWITCH_WIDTH, height: SETTINGS_SWITCH_HEIGHT }}
          {...switchColors(tv.colors, Boolean(checked))}
        />
      ) : expanded === undefined ? (
        <Text style={{ color: tv.colors.textFaint, fontSize: SETTINGS_ROW_VALUE_SIZE }}>›</Text>
      ) : null}
    </>
  );
  const body = <View style={styles.row}>{content}</View>;
  return (
    <>
      {first ? null : <SettingsDivider hasIcon={Boolean(icon)} />}
      {expanded !== undefined && onPress ? (
        <CollapsibleDrawer open={expanded} onToggle={onPress} header={content}
          headerStyle={[styles.row, { paddingVertical: 0 }]} testID={testID}
          accessibilityLabel={accessibilityLabel ?? title} accessibilityHint={accessibilityHint}>
          {children}
        </CollapsibleDrawer>
      ) : pressable ? (
        <Pressable
          feedback="row"
          accessibilityRole="button"
          accessibilityLabel={accessibilityLabel ?? title}
          accessibilityHint={accessibilityHint}
          testID={testID}
          onPress={onPress}
        >
          {body}
        </Pressable>
      ) : (
        body
      )}
    </>
  );
}

/** 搜索框：搜索词由切页方持有，从结果点进子页再返回，搜索词和结果都还在。 */
export function SettingsSearchField({
  value,
  onChange,
  placeholder,
  accessibilityLabel,
}: {
  value: string;
  onChange: (next: string) => void;
  placeholder: string;
  accessibilityLabel: string;
}) {
  const tv = useTheme();
  return (
    <View style={{ marginHorizontal: SETTINGS_PAGE_MARGIN, marginBottom: SETTINGS_CARD_BOTTOM }}>
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={tv.colors.textFaint}
        accessibilityLabel={accessibilityLabel}
        autoCorrect={false}
        style={{
          color: tv.colors.text,
          backgroundColor: tv.colors.surfaceElevated,
          borderColor: tv.colors.border,
          borderWidth: StyleSheet.hairlineWidth,
          borderRadius: tv.radius.pill,
          paddingHorizontal: SETTINGS_ROW_PADDING_H,
          minHeight: SETTINGS_ROW_MIN_HEIGHT,
          fontSize: SETTINGS_ROW_TITLE_SIZE,
        }}
      />
    </View>
  );
}

/** 命中字高亮：ranges 指向原文的下标区间。 */
export function HighlightedText({
  text,
  ranges,
  baseColor,
  highlightColor,
  size,
  lineHeight,
}: {
  text: string;
  ranges: readonly (readonly [number, number])[];
  baseColor: string;
  highlightColor: string;
  size: number;
  lineHeight: number;
}) {
  const segments = useMemo(() => {
    if (ranges.length === 0) return [{ text, hit: false }];
    const out: { text: string; hit: boolean }[] = [];
    let cursor = 0;
    for (const [start, end] of ranges) {
      if (start > cursor) out.push({ text: text.slice(cursor, start), hit: false });
      out.push({ text: text.slice(start, end + 1), hit: true });
      cursor = end + 1;
    }
    if (cursor < text.length) out.push({ text: text.slice(cursor), hit: false });
    return out;
  }, [text, ranges]);
  return (
    <Text style={{ color: baseColor, fontSize: size, lineHeight }}>
      {segments.map((segment, index) => (
        <Text key={index} style={segment.hit ? { color: highlightColor, fontWeight: '600' } : undefined}>
          {segment.text}
        </Text>
      ))}
    </Text>
  );
}

/** 搜索结果行：不画图标，靠「标题 + 组 › 上级页 路径」区分。 */
export function SettingsSearchResultRow({
  title,
  path,
  titleRanges,
  pathRanges,
  onPress,
}: {
  title: string;
  path: string;
  titleRanges: readonly (readonly [number, number])[];
  pathRanges: readonly (readonly [number, number])[];
  onPress: () => void;
}) {
  const tv = useTheme();
  return (
    <Pressable feedback="row" accessibilityRole="button" accessibilityLabel={path ? `${title}，${path}` : title} onPress={onPress}>
      <View style={[styles.row, { paddingHorizontal: SETTINGS_ROW_PADDING_H }]}>
        <View style={styles.textColumn}>
          <HighlightedText
            text={title}
            ranges={titleRanges}
            baseColor={tv.colors.text}
            highlightColor={tv.colors.brand}
            size={SETTINGS_ROW_TITLE_SIZE}
            lineHeight={SETTINGS_ROW_TITLE_LINE_HEIGHT}
          />
          {path ? (
            <HighlightedText
              text={path}
              ranges={pathRanges}
              baseColor={tv.colors.textTertiary}
              highlightColor={tv.colors.brand}
              size={SETTINGS_ROW_SUBTITLE_SIZE}
              lineHeight={SETTINGS_ROW_SUBTITLE_LINE_HEIGHT}
            />
          ) : null}
        </View>
        <Text style={{ color: tv.colors.textFaint, fontSize: SETTINGS_ROW_VALUE_SIZE }}>›</Text>
      </View>
    </Pressable>
  );
}

/** 总状态卡：只显示第一个问题，带修复按钮。 */
export function SettingsStatusCard({
  title,
  detail,
  fixLabel,
  onFix,
  readyLabel,
  ready,
}: {
  title: string;
  detail: string;
  fixLabel: string;
  onFix?: () => void;
  readyLabel: string;
  ready: boolean;
}) {
  const tv = useTheme();
  return (
    <SettingsCard>
      <View style={{ paddingHorizontal: SETTINGS_ROW_PADDING_H, paddingVertical: 14, gap: 6 }}>
        <Text
          style={{
            color: ready ? tv.colors.textSecondary : tv.colors.warning,
            fontSize: SETTINGS_ROW_TITLE_SIZE,
            lineHeight: SETTINGS_ROW_TITLE_LINE_HEIGHT,
            fontWeight: tv.weight.semibold,
          }}
        >
          {ready ? readyLabel : title}
        </Text>
        {ready ? null : (
          <Text
            style={{
              color: tv.colors.textSecondary,
              fontSize: SETTINGS_ROW_SUBTITLE_SIZE,
              lineHeight: SETTINGS_ROW_SUBTITLE_LINE_HEIGHT,
            }}
          >
            {detail}
          </Text>
        )}
        {!ready && onFix ? (
          <Pressable
            feedback="button"
            accessibilityRole="button"
            accessibilityLabel={fixLabel}
            onPress={onFix}
            style={{ alignSelf: 'flex-start', marginTop: 4, minHeight: 36, justifyContent: 'center' }}
          >
            <Text style={{ color: tv.colors.brand, fontSize: SETTINGS_ROW_SUBTITLE_SIZE, fontWeight: tv.weight.semibold }}>
              {fixLabel} ›
            </Text>
          </Pressable>
        ) : null}
      </View>
    </SettingsCard>
  );
}

/** 危险开关独立成卡：一张卡一个开关 + 一条脚注。 */
export function DangerSwitchCard({
  title,
  footnote,
  checked,
  busy,
  onValueChange,
  accessibilityLabel,
  accessibilityHint,
  testID,
  focusKey,
  icon,
}: {
  title: string;
  footnote: string;
  checked: boolean;
  busy?: boolean;
  onValueChange: (value: boolean) => void;
  accessibilityLabel: string;
  accessibilityHint?: string;
  testID?: string;
  focusKey?: FocusKey;
  icon?: string;
}) {
  const tv = useTheme();
  return (
    <SettingsCard>
      <SettingsRow
        title={title}
        icon={icon}
        trailing="switch"
        checked={checked}
        busy={busy}
        onValueChange={onValueChange}
        accessibilityLabel={accessibilityLabel}
        accessibilityHint={accessibilityHint}
        testID={testID}
        focusKey={focusKey}
        first
      />
      <Text
        style={{
          color: tv.colors.textTertiary,
          fontSize: SETTINGS_ROW_SUBTITLE_SIZE,
          lineHeight: SETTINGS_ROW_SUBTITLE_LINE_HEIGHT,
          paddingLeft: icon ? SETTINGS_DIVIDER_INSET_ICON : SETTINGS_ROW_PADDING_H,
          paddingRight: SETTINGS_ROW_PADDING_H,
          paddingBottom: 12,
        }}
      >
        {footnote}
      </Text>
    </SettingsCard>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: SETTINGS_ROW_MIN_HEIGHT,
    paddingHorizontal: SETTINGS_ROW_PADDING_H,
    gap: SETTINGS_TRAILING_GAP,
  },
  iconTile: {
    width: SETTINGS_ICON_TILE,
    height: SETTINGS_ICON_TILE,
    borderRadius: SETTINGS_ICON_TILE_RADIUS,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: SETTINGS_ICON_GAP - SETTINGS_TRAILING_GAP,
  },
  textColumn: {
    flex: 1,
    minWidth: 0,
    paddingVertical: SETTINGS_ROW_TEXT_PADDING_V,
  },
  capsule: {
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 999,
    flexShrink: 0,
  },
  attentionDot: {
    width: SETTINGS_ATTENTION_DOT_SIZE,
    height: SETTINGS_ATTENTION_DOT_SIZE,
    borderRadius: SETTINGS_ATTENTION_DOT_SIZE / 2,
    marginRight: -6,
  },
});
