/**
 * R26.3 精致矢量几何图标：抽屉四张常用功能小卡 + 小书架书本。
 *
 * 为什么自己画而不是引图标库：
 *   - 项目里没有 react-native-svg，多一个原生依赖不值得当；
 *   - 这些图标全是直线 / 圆角矩形 / 圆弧，用 View + 边框 + 变换就能精确构成，
 *     任何字号下都清晰，并且颜色直接吃主题 token（浅/暗双品牌自动跟随）。
 *
 * 每个图标都画在 24×24 的逻辑栅格里，由调用方给 size 与颜色。
 */
import React from 'react';
import { StyleSheet, View, type ViewStyle } from 'react-native';

type IconProps = { size?: number; color: string; style?: ViewStyle };

/** 以 size 为基准换算 dp，避免每个图标里重复写比例。 */
function unit(size: number, value: number) {
  return (size / 24) * value;
}

/** 设置总开关：24 栅格上的两条等线宽圆头竖线，不使用平台 emoji。 */
export function PauseGlyph({ size = 18, color, style }: IconProps) {
  const stroke = Math.max(1.4, unit(size, 1.8));
  const bar = (left: number) => ({
    position: 'absolute' as const,
    left: unit(size, left),
    top: unit(size, 4),
    width: stroke,
    height: unit(size, 16),
    borderRadius: stroke / 2,
    backgroundColor: color,
  });
  return (
    <View style={[{ width: size, height: size }, style]}>
      <View style={bar(6.5)} />
      <View style={bar(15.5)} />
    </View>
  );
}

/** 内置浏览器：圆角屏框 + 顶部地址条 + 中心准星。 */
export function BrowserGlyph({ size = 22, color, style }: IconProps) {
  const stroke = Math.max(1.4, unit(size, 1.7));
  const r = unit(size, 5);
  return (
    <View style={[{ width: size, height: size }, style]}>
      <View
        style={{
          position: 'absolute',
          left: unit(size, 3),
          top: unit(size, 4),
          width: unit(size, 18),
          height: unit(size, 16),
          borderRadius: r,
          borderWidth: stroke,
          borderColor: color,
        }}
      />
      <View
        style={{
          position: 'absolute',
          left: unit(size, 3),
          top: unit(size, 9),
          width: unit(size, 18),
          height: stroke,
          backgroundColor: color,
        }}
      />
      <View
        style={{
          position: 'absolute',
          left: unit(size, 6.5),
          top: unit(size, 6.2),
          width: unit(size, 2.2),
          height: unit(size, 2.2),
          borderRadius: unit(size, 1.1),
          backgroundColor: color,
        }}
      />
    </View>
  );
}

/** 小工具：四宫格，其中一格错位抬高，暗示「可拼装」。 */
export function MiniAppsGlyph({ size = 22, color, style }: IconProps) {
  const stroke = Math.max(1.4, unit(size, 1.7));
  const cell = unit(size, 7.5);
  const gap = unit(size, 2.4);
  const start = unit(size, 3.4);
  const radius = unit(size, 2.2);
  const cellStyle = (left: number, top: number): ViewStyle => ({
    position: 'absolute',
    left,
    top,
    width: cell,
    height: cell,
    borderRadius: radius,
    borderWidth: stroke,
    borderColor: color,
  });
  return (
    <View style={[{ width: size, height: size }, style]}>
      <View style={cellStyle(start, start)} />
      <View style={cellStyle(start + cell + gap, start)} />
      <View style={cellStyle(start, start + cell + gap)} />
      <View
        style={{
          position: 'absolute',
          left: start + cell + gap,
          top: start + cell + gap,
          width: cell,
          height: cell,
          borderRadius: radius,
          backgroundColor: color,
        }}
      />
    </View>
  );
}

/** 文件库：文件夹页签 + 内部两行文字条。 */
export function FilesGlyph({ size = 22, color, style }: IconProps) {
  const stroke = Math.max(1.4, unit(size, 1.7));
  return (
    <View style={[{ width: size, height: size }, style]}>
      {/* 页签 */}
      <View
        style={{
          position: 'absolute',
          left: unit(size, 3),
          top: unit(size, 4.5),
          width: unit(size, 7.5),
          height: unit(size, 4),
          borderTopLeftRadius: unit(size, 2.2),
          borderTopRightRadius: unit(size, 1.4),
          borderWidth: stroke,
          borderBottomWidth: 0,
          borderColor: color,
        }}
      />
      {/* 主体 */}
      <View
        style={{
          position: 'absolute',
          left: unit(size, 3),
          top: unit(size, 7.5),
          width: unit(size, 18),
          height: unit(size, 12.5),
          borderRadius: unit(size, 2.6),
          borderWidth: stroke,
          borderColor: color,
        }}
      />
      <View
        style={{
          position: 'absolute',
          left: unit(size, 7),
          top: unit(size, 12.4),
          width: unit(size, 10),
          height: stroke,
          borderRadius: stroke / 2,
          backgroundColor: color,
        }}
      />
      <View
        style={{
          position: 'absolute',
          left: unit(size, 7),
          top: unit(size, 15.6),
          width: unit(size, 6.4),
          height: stroke,
          borderRadius: stroke / 2,
          backgroundColor: color,
          opacity: 0.62,
        }}
      />
    </View>
  );
}

/** 定时任务：表盘圆环 + 两根指针 + 顶部定时冠。 */
export function RemindersGlyph({ size = 22, color, style }: IconProps) {
  const stroke = Math.max(1.4, unit(size, 1.7));
  const ring = unit(size, 16.4);
  return (
    <View style={[{ width: size, height: size }, style]}>
      <View
        style={{
          position: 'absolute',
          left: unit(size, 3.8),
          top: unit(size, 5.2),
          width: ring,
          height: ring,
          borderRadius: ring / 2,
          borderWidth: stroke,
          borderColor: color,
        }}
      />
      {/* 定时冠 */}
      <View
        style={{
          position: 'absolute',
          left: unit(size, 10.4),
          top: unit(size, 2.2),
          width: unit(size, 3.2),
          height: stroke * 1.15,
          borderRadius: stroke / 2,
          backgroundColor: color,
        }}
      />
      {/* 分针（竖） */}
      <View
        style={{
          position: 'absolute',
          left: unit(size, 12) - stroke / 2,
          top: unit(size, 8.6),
          width: stroke,
          height: unit(size, 5),
          borderRadius: stroke / 2,
          backgroundColor: color,
        }}
      />
      {/* 时针（横） */}
      <View
        style={{
          position: 'absolute',
          left: unit(size, 12),
          top: unit(size, 13.4) - stroke / 2,
          width: unit(size, 4.2),
          height: stroke,
          borderRadius: stroke / 2,
          backgroundColor: color,
        }}
      />
    </View>
  );
}

/**
 * 小书架书本：竖排书脊 —— 左侧装订线 + 顶部书名条 + 中部书签带。
 * 尺寸固定跟随 SHELF_BOOK_WIDTH / SHELF_BOOK_HEIGHT 的比例，由调用方给宽高。
 */
export function BookSpineGlyph({
  width,
  height,
  color,
  spineColor,
  accent,
  active = false,
}: {
  width: number;
  height: number;
  /** 书本描边与内部线条色 */
  color: string;
  /** 书脊底色 */
  spineColor: string;
  /** 书签带颜色 */
  accent: string;
  /** 长按滑选命中时书本向内侧微弹探头 */
  active?: boolean;
}) {
  const stroke = Math.max(1.3, width * 0.045);
  const radius = Math.max(5, width * 0.16);
  return (
    <View
      style={[
        styles.book,
        {
          width,
          height,
          borderRadius: radius,
          borderWidth: active ? stroke * 1.5 : stroke,
          borderColor: active ? accent : color,
          backgroundColor: spineColor,
          // 命中时向内侧（左）微弹探头，不挡手指。
          transform: active ? [{ translateX: -Math.round(width * 0.2) }] : undefined,
        },
      ]}
    >
      {/* 装订线 */}
      <View
        style={{
          position: 'absolute',
          left: width * 0.17,
          top: 0,
          bottom: 0,
          width: stroke,
          backgroundColor: color,
          opacity: 0.55,
        }}
      />
      {/* 书名条 */}
      <View
        style={{
          position: 'absolute',
          left: width * 0.31,
          top: height * 0.18,
          width: width * 0.46,
          height: stroke * 1.2,
          borderRadius: stroke,
          backgroundColor: color,
        }}
      />
      <View
        style={{
          position: 'absolute',
          left: width * 0.31,
          top: height * 0.31,
          width: width * 0.3,
          height: stroke,
          borderRadius: stroke / 2,
          backgroundColor: color,
          opacity: 0.6,
        }}
      />
      {/* 书签带 */}
      <View
        style={{
          position: 'absolute',
          left: width * 0.31,
          bottom: height * 0.14,
          width: width * 0.18,
          height: height * 0.2,
          borderRadius: stroke,
          backgroundColor: accent,
        }}
      />
    </View>
  );
}

/** 抽屉小卡用的统一图标出口：按 key 渲染对应矢量图标。 */
export function ShortcutGlyph({ kind, size, color }: { kind: 'browser' | 'miniApps' | 'files' | 'reminders'; size: number; color: string }) {
  switch (kind) {
    case 'browser':
      return <BrowserGlyph size={size} color={color} />;
    case 'miniApps':
      return <MiniAppsGlyph size={size} color={color} />;
    case 'files':
      return <FilesGlyph size={size} color={color} />;
    default:
      return <RemindersGlyph size={size} color={color} />;
  }
}

const styles = StyleSheet.create({
  book: { overflow: 'hidden', position: 'relative' },
});
