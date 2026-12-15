import type { AgentPhase, AgentRunCheckpoint } from './agent';

export function formatContextWindowLabel(tokens?: number | null): string {
  if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens <= 0) {
    return '32K';
  }
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    return Number.isInteger(m) ? `${m}M` : `${m.toFixed(1)}M`;
  }
  return `${Math.max(1, Math.round(tokens / 1000))}K`;
}

export interface ContextMeter {
  label: string;
  percent: number;
  tone: 'ok' | 'warning' | 'danger';
}

export function computeContextMeter(
  estimatedTokens?: number | null,
  contextWindow?: number | null,
): ContextMeter | null {
  if (typeof contextWindow !== 'number' || !Number.isFinite(contextWindow) || contextWindow <= 0) {
    return null;
  }
  const est =
    typeof estimatedTokens === 'number' && Number.isFinite(estimatedTokens) && estimatedTokens >= 0
      ? Math.round(estimatedTokens)
      : 0;
  const pct = Math.min(100, Math.max(0, Math.round((est / contextWindow) * 100)));
  const estText = est >= 1000 ? `${(est / 1000).toFixed(1)}K` : String(est);
  const winLabel = formatContextWindowLabel(contextWindow);
  const tone: ContextMeter['tone'] =
    pct >= 80 ? 'danger' : pct >= 58 ? 'warning' : 'ok';
  return {
    label: `上下文约 ${estText} / ${winLabel} (${pct}%)`,
    percent: pct,
    tone,
  };
}

export function willSwitchShrinkContext(
  estimatedTokens?: number | null,
  targetWindow?: number | null,
): boolean {
  if (
    typeof estimatedTokens !== 'number' ||
    typeof targetWindow !== 'number' ||
    !Number.isFinite(estimatedTokens) ||
    !Number.isFinite(targetWindow) ||
    estimatedTokens <= 0 ||
    targetWindow <= 0
  ) {
    return false;
  }
  return estimatedTokens > targetWindow * 0.72;
}

export function formatCheckpointSummary(checkpoint?: AgentRunCheckpoint | null): string | null {
  if (!checkpoint || checkpoint.step <= 0) return null;
  const parts: string[] = [`检查点第 ${checkpoint.step} 步`];
  if (checkpoint.modelName) parts.push(checkpoint.modelName);
  const lastLine = checkpoint.summaryLines?.[checkpoint.summaryLines.length - 1];
  if (lastLine) parts.push(lastLine);
  return parts.join(' · ');
}

export function shouldOfferFailoverResume(params: {
  phase: AgentPhase;
  error: string | null;
  resumable?: boolean;
  profileCount: number;
}): boolean {
  if (!params.resumable || params.profileCount <= 1) return false;
  if (params.phase !== 'failed' && params.phase !== 'interrupted') return false;
  const err = (params.error ?? '').toLowerCase();
  if (!err) return true;
  // Offer switching backup profile cleanly on provider/model/transport issues or interruptions.
  return (
    err.includes('http-') ||
    err.includes('model-transport') ||
    err.includes('rate') ||
    err.includes('timeout') ||
    params.phase === 'interrupted'
  );
}
