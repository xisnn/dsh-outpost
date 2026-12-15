import type { AgentPhase, AgentReminder, AgentThreadMessage, BackgroundDisplayStatus } from './agent';
import { isActiveAgentPhase, snapshotPollIntervalMs } from './agentStream';

function sameFields<T extends object>(previous: T, next: T): boolean {
  const keys = Object.keys(previous) as Array<keyof T>;
  return keys.length === Object.keys(next).length &&
    keys.every((key) => Object.hasOwn(next, key) && previous[key] === next[key]);
}

export function sameBackgroundStatus(previous: BackgroundDisplayStatus | null, next: BackgroundDisplayStatus): boolean {
  return previous !== null && sameFields(previous, next);
}

export function reconcileAgentThread(previous: AgentThreadMessage[], next: AgentThreadMessage[]): AgentThreadMessage[] {
  let changed = previous.length !== next.length;
  const retained = new Map(previous.filter(row => row.anchor).map(row => [row.anchor, row]));
  const messages = next.map((message, index) => {
    const old = message.anchor ? retained.get(message.anchor) : previous[index];
    if (old !== previous[index]) changed = true;
    const oldFiles = old?.attachments ?? [];
    const files = message.attachments ?? [];
    const oldDeliverables = old?.deliverables ?? [];
    const deliverables = message.deliverables ?? [];
    if (
      old && old.anchor === message.anchor && old.role === message.role && old.text === message.text && old.at === message.at &&
      old.runId === message.runId && old.steerStatus === message.steerStatus && old.childId === message.childId &&
      old.dataBrief === message.dataBrief && old.miniApps === message.miniApps &&
      oldFiles.length === files.length && oldFiles.every((file, i) => sameFields(file, files[i])) &&
      oldDeliverables.length === deliverables.length &&
      oldDeliverables.every((file, i) => sameFields(file, deliverables[i]))
    ) {
      return old;
    }
    changed = true;
    return message;
  });
  return changed ? messages : previous;
}

export function agentScreenPollIntervals(
  phase: AgentPhase,
  hasWorkQueued: boolean,
  background: BackgroundDisplayStatus | null,
  backgroundBusy: boolean,
) {
  const working = isActiveAgentPhase(phase) || phase === 'stopping' || hasWorkQueued;
  const connecting = backgroundBusy || ['starting', 'binding', 'retrying'].includes(background?.state ?? '');
  return {
    snapshotMs: working ? snapshotPollIntervalMs(phase) : 5_000,
    backgroundMs: working || connecting ? 1_500 : 15_000,
  };
}

/** Keep at most one native read in flight per polling loop. */
export function startAgentScreenPoll(
  read: () => Promise<void>,
  intervalMs: number,
  isForeground: () => boolean,
): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  const schedule = () => {
    timer = setTimeout(async () => {
      if (stopped || !isForeground()) return;
      await read();
      if (!stopped && isForeground()) schedule();
    }, intervalMs);
  };
  schedule();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

/** Match the next visible countdown change (hours are displayed to the minute). */
export function nextReminderTickMs(reminders: readonly AgentReminder[], now: number): number | null {
  let delay = Infinity;
  for (const reminder of reminders) {
    const left = reminder.triggerAt - now;
    if (reminder.status !== 'scheduled' || !Number.isFinite(left) || left <= 0) continue;
    const seconds = Math.ceil(left / 1000);
    const nextSeconds = seconds >= 3600 ? Math.floor(seconds / 60) * 60 - 1 : seconds - 1;
    const untilNext = left - nextSeconds * 1000;
    delay = Math.min(delay, untilNext);
  }
  return Number.isFinite(delay) ? delay : null;
}
