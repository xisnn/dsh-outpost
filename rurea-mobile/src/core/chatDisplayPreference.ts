/**
 * 「聊天精简模式」开关：默认关闭，持久化，重启保留。
 *
 * 开启后，聊天页隐藏模型思考过程与中间工具执行步骤卡片，仅保留干净的用户对话、
 * 助手最终回复、产出文件卡、以及安全红线（审批卡与人工接管卡永不隐藏）。
 * 纯展示层过滤：关闭后立即恢复完整思考过程与执行轨迹，绝不删除底层数据。
 */
import { createSingleKeyAtom } from './persistedAtom';

const COMPACT_MODE_KEY = 'rurea.chatCompactMode.v1';

const atom = createSingleKeyAtom<boolean>({
  key: COMPACT_MODE_KEY,
  initial: false,
  // 只有显式存过 'true' 才开启；任何其它值（含缺失）均默认关闭。
  parse: (raw) => raw === 'true',
  serialize: (next) => (next ? 'true' : 'false'),
});

export function subscribeCompactMode(listener: () => void) {
  return atom.subscribe(listener);
}

export function getCompactModeSnapshot(): boolean {
  return atom.getSnapshot();
}

export function isCompactModeHydrated(): boolean {
  return atom.isHydrated();
}

/** 首次读取已持久化的开关；重复调用复用同一个 Promise。 */
export function hydrateCompactMode(): Promise<boolean> {
  return atom.hydrate();
}

export async function setCompactModeEnabled(next: boolean): Promise<boolean> {
  await atom.hydrate();
  return atom.set(next);
}

/** 测试用：重置内存状态（不触碰存储）。 */
export function __resetCompactModeForTests(): void {
  atom.reset(false);
}

export interface ChatCompactVisibility {
  readonly showThinking: boolean;
  readonly showExecutionTimeline: boolean;
  readonly showBatchProgress: boolean;
  readonly showRuntimeNotices: boolean;
  readonly showUsagePill: boolean;
  readonly showStreamingEventDetail: boolean;
  /** 安全红线：审批卡永不隐藏。 */
  readonly showApprovalCard: true;
  /** 安全红线：人工接管卡永不隐藏。 */
  readonly showHandoffCard: true;
  /** 产出文件卡与助手最终回复始终保留。 */
  readonly showDeliverables: true;
  readonly showFinalReply: true;
}

/**
 * 纯函数：根据精简模式状态返回聊天区各模块的展示可见性。
 * 安全审批卡与人工接管卡恒为 true，绝不受精简模式隐藏。
 */
export function resolveChatCompactVisibility(compactMode: boolean): ChatCompactVisibility {
  return {
    showThinking: !compactMode,
    showExecutionTimeline: !compactMode,
    showBatchProgress: !compactMode,
    showRuntimeNotices: !compactMode,
    showUsagePill: !compactMode,
    showStreamingEventDetail: !compactMode,
    showApprovalCard: true,
    showHandoffCard: true,
    showDeliverables: true,
    showFinalReply: true,
  };
}
