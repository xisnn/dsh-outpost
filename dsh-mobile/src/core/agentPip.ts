/**
 * 聊天界面副屏悬浮小窗（PiP）状态与尺寸纯逻辑：
 * - 平时纯聊天（副屏 idle / stopped 且未连接）完全不显示悬浮窗；
 * - 当 Agent 调用手机工具按需唤醒副屏（binding / retrying / connected）时自动浮出；
 * - 支持「缩小（compact）」「放大（expanded）」「隐藏（hidden 侧边胶囊）」三态切换；
 * - 隐藏态下暂停缩略帧轮询，放大态或任务执行中加快帧刷新。
 *
 * 严格约束：只能使用 `import type` 引入类型，零 `react-native` 运行时依赖。
 */
import type { AgentRunEvent, BackgroundDisplayStatus } from './agent';

export type AgentPipSizeMode = 'compact' | 'expanded' | 'hidden';

export interface AgentPipDimensions {
  cardWidth: number;
  viewportWidth: number;
  viewportHeight: number;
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

export const DEFAULT_PIP_ASPECT_RATIO = 2.14;
export const MIN_PIP_ASPECT_RATIO = 1.65;
export const MAX_PIP_ASPECT_RATIO = 2.35;
export const COMPACT_PIP_WIDTH = 118;
export const EXPANDED_PIP_WIDTH = 232;

export function clampPipAspectRatio(aspectRatio?: number | null): number {
  if (typeof aspectRatio === 'number' && Number.isFinite(aspectRatio) && aspectRatio > 0) {
    return Math.min(MAX_PIP_ASPECT_RATIO, Math.max(MIN_PIP_ASPECT_RATIO, aspectRatio));
  }
  return DEFAULT_PIP_ASPECT_RATIO;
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
  // 无边框贴边设计：卡片宽度与视口宽度一致（零外框留边）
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
