export interface ToolBlock {
  kind: 'tool';
  callId: string;
  name: string;
  /** 解析后的参数；解析失败时保留原始字符串 */
  input: unknown;
  rawArguments?: string;
  output?: string;
  isError?: boolean;
  /** 还没收到 tool/result */
  pending?: boolean;
  /**
   * 轮次已收尾但始终没收到结果 —— 与「仍在执行」和「已确认失败」都不同。
   * 既不能显示成完成，也不能显示成失败。迟到的真实结果可以覆盖它。
   */
  resultUnconfirmed?: boolean;
}

/**
 * 工具卡状态。
 *
 * unconfirmed 必须排在 failed 之前：轮次收尾时缺失结果的工具可能同时
 * 带着上一轮的 isError，此时诚实的说法是「结果未确认」，不是「失败」。
 */
export type ToolStatus = 'running' | 'unconfirmed' | 'failed' | 'done';

export const TOOL_STATUS_LABEL: Record<ToolStatus, string> = {
  running: '执行中',
  unconfirmed: '结果未确认',
  failed: '失败',
  done: '完成',
};

export function toolStatus(
  block: Pick<ToolBlock, 'pending' | 'isError' | 'resultUnconfirmed'>,
): ToolStatus {
  if (block.resultUnconfirmed) return 'unconfirmed';
  if (block.pending) return 'running';
  return block.isError ? 'failed' : 'done';
}