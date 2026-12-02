import type { PipRect } from './agentPip';

export const spring = { response: 0.4, dampingRatio: 1 } as const;
/** Closed form of a unit-mass critically damped spring released from rest. */
export function springProgress(seconds: number): number {
  if (seconds <= 0 || Number.isNaN(seconds)) return 0;
  if (!Number.isFinite(seconds)) return 1;
  const t = seconds * 2 * Math.PI / spring.response;
  return 1 - (1 + t) * Math.exp(-t);
}
export function springRect(from: PipRect, to: PipRect, seconds: number): PipRect {
  const progress = springProgress(seconds);
  const mix = (a: number, b: number) => a + (b - a) * progress;
  return { x: mix(from.x, to.x), y: mix(from.y, to.y), width: mix(from.width, to.width), height: mix(from.height, to.height) };
}
/** Continuous resistance beyond the permitted edge, bounded to 16 dp. */
export function softenEdge(value: number, clamped: number): number {
  return clamped + 16 * Math.tanh((value - clamped) / 16);
}
export function pipLight(operating: boolean, pending: boolean, handoff: boolean) {
  return pending || handoff ? 'attention' : operating ? 'running' : 'idle';
}
