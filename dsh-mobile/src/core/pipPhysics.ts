/**
 * 副屏悬浮小窗手势物理 + 全屏实时查看缩放/平移/坐标映射纯数学模块。
 * 零 react-native 依赖，供组件与单测共用。
 */
import type { PipCorner, PipRect } from './agentPip';

export const spring = { response: 0.4, dampingRatio: 1 } as const;

/** 单位质量临界阻尼弹簧从静止释放的解析进度（0..1）。 */
export function springProgress(seconds: number): number {
  if (seconds <= 0 || Number.isNaN(seconds)) return 0;
  if (!Number.isFinite(seconds)) return 1;
  const t = (seconds * 2 * Math.PI) / spring.response;
  return 1 - (1 + t) * Math.exp(-t);
}

export function springRect(from: PipRect, to: PipRect, seconds: number): PipRect {
  const progress = springProgress(seconds);
  const mix = (a: number, b: number) => a + (b - a) * progress;
  return {
    x: mix(from.x, to.x),
    y: mix(from.y, to.y),
    width: mix(from.width, to.width),
    height: mix(from.height, to.height),
  };
}

/** 超出边界后的渐进阻尼位移，上限 16dp。 */
export function softenEdge(value: number, clamped: number): number {
  return clamped + 16 * Math.tanh((value - clamped) / 16);
}

export function pipLight(operating: boolean, pending: boolean, handoff: boolean) {
  return pending || handoff ? 'attention' : operating ? 'running' : 'idle';
}

export type PipGlowState = 'attention' | 'running' | 'connecting' | 'idle';

export function pipGlowState(
  connecting: boolean,
  operating: boolean,
  attention: boolean,
): PipGlowState {
  if (attention) return 'attention';
  if (operating) return 'running';
  if (connecting) return 'connecting';
  return 'idle';
}

export interface PipBounds {
  width: number;
  height: number;
  pipWidth: number;
  pipHeight: number;
  margin: number;
  top: number;
  bottom: number;
}

export const PIP_CORNERS: readonly PipCorner[] = [
  'topStart',
  'topEnd',
  'bottomStart',
  'bottomEnd',
] as const;

/** 计算指定角落的停靠坐标；空间不足时优先避让顶栏。 */
export function cornerPosition(corner: PipCorner, bounds: PipBounds): { x: number; y: number } {
  const left = bounds.margin;
  const right = Math.max(left, bounds.width - bounds.pipWidth - bounds.margin);
  const upper = bounds.top + bounds.margin;
  const lower = Math.max(upper, bounds.height - bounds.pipHeight - bounds.bottom - bounds.margin);
  switch (corner) {
    case 'topStart':
      return { x: left, y: upper };
    case 'topEnd':
      return { x: right, y: upper };
    case 'bottomStart':
      return { x: left, y: lower };
    case 'bottomEnd':
      return { x: right, y: lower };
  }
}

/**
 * 根据收起占比（1=收起态让开顶栏与输入栏，0=展开态仅让开系统安全区）插值上下边界。
 */
export function restingInsets(
  collapsedTop: number,
  collapsedBottom: number,
  safeTop: number,
  safeBottom: number,
  collapsedShare: number,
): { top: number; bottom: number } {
  const s = Math.min(1, Math.max(0, Number.isFinite(collapsedShare) ? collapsedShare : 1));
  return {
    top: safeTop + (collapsedTop - safeTop) * s,
    bottom: safeBottom + (collapsedBottom - safeBottom) * s,
  };
}

const DECELERATION = 0.998;

/**
 * 以速度 velocity（dp/s）甩出后按每毫秒衰减 0.998 倍估算最终惯性滑行距离。
 */
export function projectVelocity(velocityDpPerSec: number): number {
  if (!Number.isFinite(velocityDpPerSec)) return 0;
  return (velocityDpPerSec / 1000) * (DECELERATION / (1 - DECELERATION));
}

/**
 * 从当前位置 (x, y) 以甩动速度 (vx, vy)（dp/s）松手后投射落点，吸附至最近一角。
 */
export function snapCorner(
  x: number,
  y: number,
  vx: number,
  vy: number,
  bounds: PipBounds,
): PipCorner {
  const px = x + projectVelocity(vx);
  const py = y + projectVelocity(vy);
  let best: PipCorner = 'bottomEnd';
  let bestDist = Infinity;
  for (const corner of PIP_CORNERS) {
    const pos = cornerPosition(corner, bounds);
    const dist = Math.hypot(pos.x - px, pos.y - py);
    if (dist < bestDist) {
      bestDist = dist;
      best = corner;
    }
  }
  return best;
}

export const CLOSED_CAPSULE_DEFAULT_WIDTH = 108;
export const CLOSED_CAPSULE_DEFAULT_HEIGHT = 38;

/** 计算最小化胶囊（「显示画面」/「等你处理」）的四角落位边界，与 96dp/220dp 小窗共享同一角落锚点体系。 */
export function resolveClosedCapsuleBounds(input: {
  viewportWidth: number;
  viewportHeight: number;
  top: number;
  bottom: number;
  margin: number;
  capsuleWidth?: number;
  capsuleHeight?: number;
}): PipBounds {
  const width = Math.max(1, Math.round(input.capsuleWidth ?? CLOSED_CAPSULE_DEFAULT_WIDTH));
  const height = Math.max(1, Math.round(input.capsuleHeight ?? CLOSED_CAPSULE_DEFAULT_HEIGHT));
  return {
    width: input.viewportWidth,
    height: input.viewportHeight,
    pipWidth: width,
    pipHeight: height,
    margin: input.margin,
    top: input.top,
    bottom: input.bottom,
  };
}

/** 关掉小窗后任务未结束时保留胶囊，任务完成瞬态收尾不再强占右下角。 */
export interface ClosedPipCapsuleState {
  visible: boolean;
  needsYou: boolean;
  label: '等你处理' | '显示画面';
  accessibilityLabel: string;
}

export function resolveClosedPipCapsule(input: {
  pipVisible: boolean;
  pipMode: 'compact' | 'expanded' | 'hidden';
  attention: 'approval' | 'handoff' | null | undefined;
}): ClosedPipCapsuleState {
  const needsYou = Boolean(input.attention);
  return {
    visible: input.pipVisible && input.pipMode === 'hidden',
    needsYou,
    label: needsYou ? '等你处理' : '显示画面',
    accessibilityLabel: needsYou ? '等你处理，查看待处理卡片' : '显示画面，重新打开副屏小窗',
  };
}

// ── 全屏实时查看 1–6× 缩放、平移与直接操控坐标映射 ───────────────────────

export const SCREEN_ZOOM_MIN = 1;
export const SCREEN_ZOOM_MAX = 6;

export function clampScreenZoom(scale: number): number {
  if (typeof scale !== 'number' || !Number.isFinite(scale)) return SCREEN_ZOOM_MIN;
  return Math.min(SCREEN_ZOOM_MAX, Math.max(SCREEN_ZOOM_MIN, scale));
}

export function stepScreenZoom(current: number, factor: number): number {
  return clampScreenZoom(clampScreenZoom(current) * factor);
}

/**
 * 限制全屏缩放后的单指平移范围：1× 时自动归零；放大后允许把画面边角拉至视口中心清晰阅读，不拖飞丢失画面。
 */
export function clampScreenPan(
  offsetX: number,
  offsetY: number,
  scale: number,
  viewportWidth: number,
  viewportHeight: number,
): { x: number; y: number } {
  const s = clampScreenZoom(scale);
  if (s <= 1.001 || viewportWidth <= 0 || viewportHeight <= 0) {
    return { x: 0, y: 0 };
  }
  const maxX = ((s - 1) * viewportWidth) / 2;
  const maxY = ((s - 1) * viewportHeight) / 2;
  return {
    x: Math.min(maxX, Math.max(-maxX, Number.isFinite(offsetX) ? offsetX : 0)),
    y: Math.min(maxY, Math.max(-maxY, Number.isFinite(offsetY) ? offsetY : 0)),
  };
}

/** 计算双指触点欧氏距离，供双指捏合缩放使用。 */
export function pinchDistance(
  t1: { pageX: number; pageY: number },
  t2: { pageX: number; pageY: number },
): number {
  return Math.hypot(t2.pageX - t1.pageX, t2.pageY - t1.pageY);
}

/**
 * 将 Contain 适配预览容器内的触点坐标精确映射为虚拟屏归一化坐标 (0..1)。
 * 点在黑边/留白区域外时返回 null，避免误注入无效边界点击。
 */
export function mapPreviewPointToNormalized(
  touchX: number,
  touchY: number,
  containerWidth: number,
  containerHeight: number,
  frameWidth: number,
  frameHeight: number,
): { x: number; y: number } | null {
  if (
    containerWidth <= 0 ||
    containerHeight <= 0 ||
    frameWidth <= 0 ||
    frameHeight <= 0 ||
    !Number.isFinite(touchX) ||
    !Number.isFinite(touchY)
  ) {
    return null;
  }
  const frameAspect = frameWidth / frameHeight;
  const containerAspect = containerWidth / containerHeight;
  let fittedW: number;
  let fittedH: number;
  if (containerAspect > frameAspect) {
    fittedH = containerHeight;
    fittedW = fittedH * frameAspect;
  } else {
    fittedW = containerWidth;
    fittedH = fittedW / frameAspect;
  }
  const left = (containerWidth - fittedW) / 2;
  const top = (containerHeight - fittedH) / 2;
  const relX = touchX - left;
  const relY = touchY - top;
  if (relX < 0 || relX > fittedW || relY < 0 || relY > fittedH) {
    return null;
  }
  return {
    x: Math.min(1, Math.max(0, relX / fittedW)),
    y: Math.min(1, Math.max(0, relY / fittedH)),
  };
}
