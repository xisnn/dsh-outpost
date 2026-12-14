export interface AgentTouchFeedbackEvent {
  id: string;
  kind: 'tap' | 'long_press' | 'scroll' | 'drag';
  displayId: number;
  x: number;
  y: number;
  toX?: number | null;
  toY?: number | null;
  label: string;
  timestamp: number;
}

export const TOUCH_FEEDBACK_TTL_MS = 900;

export function normalizeTouchFeedbackEvent(raw: unknown): AgentTouchFeedbackEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.id !== 'string' || !['tap', 'long_press', 'scroll', 'drag'].includes(String(value.kind))) return null;
  const coords = ['x', 'y', 'toX', 'toY'].map(key => value[key]);
  if (coords.some((item, index) => index < 2 ? typeof item !== 'number' || !Number.isFinite(item) || item < 0 || item > 1
    : item != null && (typeof item !== 'number' || item < 0 || item > 1))) return null;
  return {
    id: value.id, kind: value.kind as AgentTouchFeedbackEvent['kind'], displayId: Number(value.displayId ?? 0),
    x: value.x as number, y: value.y as number, toX: value.toX as number | null, toY: value.toY as number | null,
    label: typeof value.label === 'string' ? value.label.slice(0, 48) : '', timestamp: Number(value.timestamp),
  };
}

export function mergeTouchFeedbackEvents(
  previous: readonly AgentTouchFeedbackEvent[], incoming: readonly AgentTouchFeedbackEvent[], now = Date.now(),
): AgentTouchFeedbackEvent[] {
  const merged = new Map(previous.filter(event => now - event.timestamp < TOUCH_FEEDBACK_TTL_MS).map(event => [event.id, event]));
  incoming.forEach(event => { if (now - event.timestamp < TOUCH_FEEDBACK_TTL_MS) merged.set(event.id, event); });
  return [...merged.values()].slice(-16);
}

export function touchFeedbackForDisplay(events: readonly AgentTouchFeedbackEvent[], displayId: number, now = Date.now()): AgentTouchFeedbackEvent[] {
  return events.filter(event => event.displayId === displayId && now - event.timestamp >= 0 && now - event.timestamp < TOUCH_FEEDBACK_TTL_MS);
}
