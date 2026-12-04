/**
 * 聊天界面副屏悬浮小窗（PiP）状态、尺寸与布局避让纯逻辑：
 * - 平时纯聊天（副屏 idle / stopped 且未连接）完全不显示悬浮窗；
 * - 当 Agent 调用手机工具按需唤醒副屏（binding / retrying / connected）时自动浮出；
 * - 收起态 96dp 纯画面、展开态 220dp（支持双指无级缩放 0.65×–1.8×，并按真实帧纵横比等比贴合、零黑边）；
 * - 默认停靠于右下角输入栏正上方，与「回到底部」悬浮按钮礼让错位，互不重叠；
 * - 隐藏态收为右下角毛玻璃胶囊并暂停缩略帧轮询，展开态或任务执行中加快帧刷新。
 *
 * 严格约束：只能使用 `import type` 引入类型，零 `react-native` 运行时依赖。
 */
import type { AgentRunEvent, BackgroundDisplayStatus } from './agent';

export type AgentPipSizeMode = 'compact' | 'expanded' | 'hidden';
export type PipCorner = 'topStart' | 'topEnd' | 'bottomStart' | 'bottomEnd';

export interface AgentPipDimensions {
  cardWidth: number;
  viewportWidth: number;
  viewportHeight: number;
}

export interface PipRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PipViewport {
  width: number;
  height: number;
  top: number;
  bottom: number;
  left?: number;
  right?: number;
}

export interface PipPlacement {
  rect: PipRect;
  limited: boolean;
}

export interface PipFittedSize {
  width: number;
  height: number;
}

export const MIN_PIP_WIDTH = 96;
export const COMPACT_PIP_WIDTH = 96;
export const EXPANDED_PIP_WIDTH = 220;
export const LANDSCAPE_COMPACT_PIP_WIDTH = 176;
export const LANDSCAPE_EXPANDED_PIP_WIDTH = 300;
export const PIP_EDGE_MARGIN = 12;
export const PIP_PINCH_MIN_SCALE = 0.65;
export const PIP_PINCH_MAX_SCALE = 1.8;

export const DEFAULT_PIP_ASPECT_RATIO = 2.14;
export const MIN_PIP_ASPECT_RATIO = 1.65;
export const MAX_PIP_ASPECT_RATIO = 2.35;
export const MIN_LANDSCAPE_PIP_ASPECT_RATIO = 0.45;

export function clampPipScale(value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 1;
  return Math.min(PIP_PINCH_MAX_SCALE, Math.max(PIP_PINCH_MIN_SCALE, value));
}

/**
 * 仅计算预览小窗外壳尺寸（不裁切、不拉伸原始画面）。
 * aspect = height / width。
 */
export function fitPipSize(
  baseWidth: number,
  aspect: number,
  availableWidth: number,
  availableHeight: number,
  inset = 0,
): PipFittedSize {
  const ratio =
    typeof aspect === 'number' && Number.isFinite(aspect) && aspect > 0
      ? aspect
      : DEFAULT_PIP_ASPECT_RATIO;
  const width = Math.max(1, Number.isFinite(availableWidth) ? availableWidth : 1);
  const height = Math.max(1, Number.isFinite(availableHeight) ? availableHeight : 1);
  const padding = Math.min(Math.max(0, Number.isFinite(inset) ? inset : 0), Math.min(width / 2, height / 2));
  const requestedContent = Math.max(0.1, (Number.isFinite(baseWidth) ? baseWidth : COMPACT_PIP_WIDTH) - padding);
  const maxContentW = Math.max(0.1, width - padding);
  const maxContentH = Math.max(0.1, (height - padding) / ratio);
  const content = Math.min(requestedContent, maxContentW, maxContentH);
  return {
    width: content + padding,
    height: content * ratio + padding,
  };
}

export function clampPipRect(rect: PipRect, viewport: PipViewport): PipRect {
  const roomWidth = Math.max(0, viewport.width - (viewport.left ?? 0) - (viewport.right ?? 0));
  const roomHeight = Math.max(0, viewport.height - viewport.top - viewport.bottom);
  const scale = Math.min(1, roomWidth / Math.max(1, rect.width), roomHeight / Math.max(1, rect.height));
  rect = { ...rect, width: rect.width * scale, height: rect.height * scale };
  const maxX = Math.max(viewport.left ?? 0, viewport.width - (viewport.right ?? 0) - rect.width);
  const maxY = Math.max(viewport.top, viewport.height - viewport.bottom - rect.height);
  return {
    ...rect,
    x: Math.min(maxX, Math.max(viewport.left ?? 0, rect.x)),
    y: Math.min(maxY, Math.max(viewport.top, rect.y)),
  };
}

export function dragPip(rect: PipRect, dx: number, dy: number, viewport: PipViewport): PipRect {
  return clampPipRect({ ...rect, x: rect.x + dx, y: rect.y + dy }, viewport);
}

export function resizePip(
  rect: PipRect,
  corner: 'bottomLeft' | 'topRight',
  dx: number,
  dy: number,
  aspectRatio: number,
  viewport: PipViewport,
): PipPlacement {
  const ratio = framePipAspectRatio(1, aspectRatio);
  const maxWidth = Math.max(
    MIN_PIP_WIDTH,
    Math.min(viewport.width * 0.76, ((viewport.height - viewport.top - viewport.bottom) * 0.68) / ratio),
  );
  const anchorX = corner === 'bottomLeft' ? rect.x + rect.width : rect.x;
  const horizontalRoom =
    corner === 'bottomLeft'
      ? anchorX - (viewport.left ?? 0)
      : viewport.width - (viewport.right ?? 0) - anchorX;
  const rawWidth = corner === 'bottomLeft' ? rect.width - dx : rect.width + dx;
  const width = Math.min(maxWidth, horizontalRoom, Math.max(MIN_PIP_WIDTH, rawWidth));
  const height = width * ratio;
  const resized =
    corner === 'bottomLeft'
      ? { x: rect.x + rect.width - width, y: rect.y, width, height }
      : { x: rect.x, y: rect.y + rect.height - height, width, height };
  const clamped = clampPipRect(resized, viewport);
  return {
    rect: clamped,
    limited: width !== rawWidth || clamped.x !== resized.x || clamped.y !== resized.y,
  };
}

/**
 * 默认停靠位：右下角输入栏正上方（BottomEnd），不挡居中顶栏、不挡最新消息、不挡打字。
 */
export function defaultPipRect(dimensions: AgentPipDimensions, viewport: PipViewport): PipRect {
  return clampPipRect(
    {
      x: viewport.width - (viewport.right ?? 0) - dimensions.cardWidth - PIP_EDGE_MARGIN,
      y: viewport.height - viewport.bottom - dimensions.viewportHeight - PIP_EDGE_MARGIN,
      width: dimensions.cardWidth,
      height: dimensions.viewportHeight,
    },
    viewport,
  );
}

export interface JumpFabYieldLayout {
  extraBottom: number;
  rightOffset: number;
}

/**
 * 「回到底部」悬浮按钮位置礼让计算：
 * - 当 PiP 处于隐藏态（右下角毛玻璃胶囊「显示画面 / 等你处理」）时，将回到底部按钮温和抬升到胶囊正上方，保持右侧对齐且零遮挡；
 * - 当 PiP 收起态停靠在右下角（bottomEnd）时，将回到底部按钮左移至小窗左侧紧邻位置，仍紧贴输入栏上方且互不遮挡；
 * - 当 PiP 隐藏不可见、或用户拖离右下角时，恢复默认右下角位置。
 */
export function jumpFabOffsetForPip(input: {
  pipVisible: boolean;
  pipMode: AgentPipSizeMode;
  pipCorner: PipCorner;
  pipWidth?: number;
  defaultRight?: number;
}): JumpFabYieldLayout {
  const defaultRight = input.defaultRight ?? 18;
  if (!input.pipVisible) {
    return { extraBottom: 0, rightOffset: defaultRight };
  }
  if (input.pipMode === 'hidden') {
    return { extraBottom: 52, rightOffset: defaultRight };
  }
  if (input.pipMode === 'compact' && input.pipCorner === 'bottomEnd') {
    const occupiedWidth = Math.max(COMPACT_PIP_WIDTH, Math.round(input.pipWidth ?? COMPACT_PIP_WIDTH));
    return { extraBottom: 0, rightOffset: PIP_EDGE_MARGIN + occupiedWidth + 10 };
  }
  return { extraBottom: 0, rightOffset: defaultRight };
}

export interface AgentPipViewModel {
  visible: boolean;
  connecting: boolean;
  connected: boolean;
  mode: AgentPipSizeMode;
  displayId: number;
  displayBadge: string;
  title: string;
  statusLabel: string;
  isAgentOperating: boolean;
  canZoomIn: boolean;
  canZoomOut: boolean;
  canHide: boolean;
  dimensions: AgentPipDimensions;
}

export function clampPipAspectRatio(aspectRatio?: number | null): number {
  if (typeof aspectRatio === 'number' && Number.isFinite(aspectRatio) && aspectRatio > 0) {
    return Math.min(MAX_PIP_ASPECT_RATIO, Math.max(MIN_PIP_ASPECT_RATIO, aspectRatio));
  }
  return DEFAULT_PIP_ASPECT_RATIO;
}

export function framePipAspectRatio(width: number, height: number): number {
  const ratio = height / width;
  return width > 0 && height > 0 && Number.isFinite(ratio) ? ratio : DEFAULT_PIP_ASPECT_RATIO;
}

export function resolvePipDimensions(
  mode: AgentPipSizeMode,
  aspectRatio?: number | null,
): AgentPipDimensions {
  if (mode === 'hidden') {
    return { cardWidth: 0, viewportWidth: 0, viewportHeight: 0 };
  }
  const width = mode === 'expanded' ? EXPANDED_PIP_WIDTH : COMPACT_PIP_WIDTH;
  const clampedRatio = clampPipAspectRatio(aspectRatio);
  return {
    cardWidth: width,
    viewportWidth: width,
    viewportHeight: Math.round(width * clampedRatio),
  };
}

export const COMPACT_PIP_DIMENSIONS: AgentPipDimensions = resolvePipDimensions('compact');

export const EXPANDED_PIP_DIMENSIONS: AgentPipDimensions = resolvePipDimensions('expanded');

export const HIDDEN_PIP_DIMENSIONS: AgentPipDimensions = resolvePipDimensions('hidden');

const SCREEN_CONTROL_TOOL_NAMES = new Set([
  'phone_open',
  'app_shortcut_open',
  'phone_screen',
  'phone_screenshot',
  'phone_tap',
  'phone_tap_xy',
  'phone_gesture',
  'phone_wait_for',
  'phone_type',
  'phone_scroll',
  'phone_key',
]);

export function isScreenControlToolName(toolName: string | null | undefined): boolean {
  if (!toolName) return false;
  return SCREEN_CONTROL_TOOL_NAMES.has(toolName.trim());
}

export function hasActiveScreenControlEvent(
  events: readonly AgentRunEvent[] | null | undefined,
): boolean {
  if (!events || events.length === 0) return false;
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const evt = events[i];
    if (isScreenControlToolName(evt.toolName)) {
      return true;
    }
  }
  return false;
}

export function nextPipModeOnToggleZoom(current: AgentPipSizeMode): AgentPipSizeMode {
  return current === 'expanded' ? 'compact' : 'expanded';
}

export function framePollIntervalForPip(input: {
  visible: boolean;
  connected: boolean;
  mode: AgentPipSizeMode;
  isAgentOperating: boolean;
}): number | null {
  if (!input.visible || !input.connected || input.mode === 'hidden') {
    return null;
  }
  if (input.mode === 'expanded' || input.isAgentOperating) {
    return 650;
  }
  return 1100;
}

export function resolveAgentPipViewModel(input: {
  background: BackgroundDisplayStatus | null | undefined;
  mode: AgentPipSizeMode;
  running: boolean;
  runBackgroundDisplayId?: number | null;
  latestEventLabel?: string | null;
  events?: readonly AgentRunEvent[] | null;
  screenAspectRatio?: number | null;
}): AgentPipViewModel {
  const bg = input.background ?? null;
  const connected = Boolean(bg && bg.connected && bg.displayId > 0);
  const connecting = Boolean(
    bg && !connected && ['starting', 'binding', 'retrying'].includes(bg.state),
  );
  const visible = connected || connecting;
  const displayId = connected ? bg!.displayId : -1;
  const displayBadge = connected ? `#${displayId}` : '启动中';

  const isAgentOperating = Boolean(
    visible &&
      input.running &&
      (connecting ||
        (connected && input.runBackgroundDisplayId === displayId) ||
        hasActiveScreenControlEvent(input.events)),
  );

  const title = connected ? `副屏 #${displayId}` : '正在唤醒副屏…';
  const statusLabel = connecting
    ? bg?.state === 'retrying'
      ? '副屏重连中…'
      : 'Agent 正在按需唤醒副屏…'
    : isAgentOperating
      ? input.latestEventLabel
        ? `执行中 · ${input.latestEventLabel}`
        : 'Agent 正在副屏操作'
      : '副屏就绪 · 不抢主屏';

  const dimensions = resolvePipDimensions(input.mode, input.screenAspectRatio);

  return {
    visible,
    connecting,
    connected,
    mode: input.mode,
    displayId,
    displayBadge,
    title,
    statusLabel,
    isAgentOperating,
    canZoomIn: input.mode === 'compact',
    canZoomOut: input.mode === 'expanded',
    canHide: input.mode !== 'hidden',
    dimensions,
  };
}
