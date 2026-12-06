/**
 * Rurea C2/B3 手机端技能（Slash Skills）、工作区文件与本地提醒纯 TS 辅助层：
 * - `/` 快捷技能匹配、过滤与草稿填充；
 * - 本地提醒倒计时、文件体积与步骤耗时格式化；
 * - 从工作台页一键带回草稿到对话页。
 *
 * 严格约束：只能使用 `import type` 引入类型，绝不触发 `react-native` 运行时加载。
 */
import type { AgentSkill, AgentSkillCategory } from './agent';

export const SKILL_CATEGORIES: readonly AgentSkillCategory[] = [
  'daily',
  'note',
  'phone',
  'custom',
];

export const SKILL_CATEGORY_LABELS: Record<AgentSkillCategory, string> = {
  daily: '日常',
  note: '笔记',
  phone: '控屏',
  custom: '自定义',
};

export interface SkillLoadCoordinator {
  begin: () => number;
  invalidate: () => void;
  isCurrent: (requestId: number) => boolean;
}

export function createSkillLoadCoordinator(): SkillLoadCoordinator {
  let currentRequest = 0;
  return {
    begin: () => ++currentRequest,
    invalidate: () => { currentRequest += 1; },
    isCurrent: (requestId) => requestId === currentRequest,
  };
}

export async function commitLatestSkillLoad<T>(
  coordinator: SkillLoadCoordinator,
  load: () => Promise<T>,
  commit: (value: T) => void,
): Promise<boolean> {
  const requestId = coordinator.begin();
  const value = await load();
  if (!coordinator.isCurrent(requestId)) return false;
  commit(value);
  return true;
}

export function isSkillVisibleForBuddy(
  skill: Pick<AgentSkill, 'scope' | 'buddyId'>,
  buddyId?: string | null,
): boolean {
  return skill.scope !== 'buddy' || Boolean(buddyId && skill.buddyId === buddyId);
}

export function visibleSkillsForBuddy<T extends Pick<AgentSkill, 'scope' | 'buddyId'>>(
  skills: readonly T[],
  buddyId?: string | null,
): T[] {
  return skills.filter((skill) => isSkillVisibleForBuddy(skill, buddyId));
}

export function canUseSkillInBuddy(
  skill: Pick<AgentSkill, 'scope' | 'buddyId' | 'enabled'>,
  buddyId?: string | null,
): boolean {
  return skill.enabled && isSkillVisibleForBuddy(skill, buddyId);
}

let pendingSkillDraft: string | null = null;

export function setPendingSkillDraft(text: string): void {
  const clean = text.trim();
  pendingSkillDraft = clean.length > 0 ? text : null;
}

export function consumePendingSkillDraft(): string | null {
  const next = pendingSkillDraft;
  pendingSkillDraft = null;
  return next;
}

/**
 * Extracts active slash filter query when draft starts with `/` and has no whitespace yet.
 * Examples: `"/"` -> `""`, `"/bri"` -> `"bri"`, `"/brief extra"` -> `null`, `"hello"` -> `null`.
 */
export function parseSlashSkillQuery(draft: string): string | null {
  if (!draft.startsWith('/')) return null;
  const rest = draft.slice(1);
  if (/[\s\n\r]/.test(rest)) return null;
  return rest.toLowerCase();
}

export function filterSkillsByQuery(
  skills: readonly AgentSkill[],
  query: string | null | undefined,
  options: { onlyEnabled?: boolean } = {},
): AgentSkill[] {
  const onlyEnabled = options.onlyEnabled ?? true;
  const clean = (query ?? '').trim().replace(/^\/+/, '').toLowerCase();
  return skills.filter((skill) => {
    if (onlyEnabled && !skill.enabled) return false;
    if (!clean) return true;
    return (
      skill.slug.toLowerCase().includes(clean) ||
      skill.title.toLowerCase().includes(clean) ||
      skill.description.toLowerCase().includes(clean)
    );
  });
}

export function applySkillToDraft(
  skill: Pick<AgentSkill, 'prompt'> & Partial<Pick<AgentSkill, 'slug' | 'format'>>,
  existingDraft = '',
): string {
  const trimmed = existingDraft.trim();
  if (skill.format === 'standard') {
    const command = `/${skill.slug ?? ''}`;
    return trimmed && parseSlashSkillQuery(existingDraft) === null ? `${command} ${trimmed}` : command;
  }
  if (!trimmed || parseSlashSkillQuery(existingDraft) !== null) {
    return skill.prompt;
  }
  if (skill.prompt.includes('{{value}}')) return skill.prompt.replace(/{{value}}/g, () => trimmed);
  return `${skill.prompt}\n${trimmed}`;
}

export function formatReminderCountdown(
  triggerAtMs: number,
  status: string,
  nowMs = Date.now(),
): string {
  if (status === 'cancelled') return '已取消';
  if (status === 'fired') return '已触发';
  const remainingSec = Math.max(0, Math.ceil((triggerAtMs - nowMs) / 1000));
  if (remainingSec <= 0) return '即将触发';
  if (remainingSec < 60) return `${remainingSec} 秒后`;
  const mins = Math.floor(remainingSec / 60);
  const secs = remainingSec % 60;
  if (mins < 60) {
    return secs > 0 ? `${mins} 分 ${secs} 秒后` : `${mins} 分钟后`;
  }
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `${hours} 小时 ${remMins} 分后` : `${hours} 小时后`;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatStepDuration(durationMs: number | null | undefined): string | null {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) {
    return null;
  }
  if (durationMs < 1000) return `${Math.round(durationMs)}ms`;
  return `${(Math.round(durationMs / 100) / 10).toFixed(1)}s`;
}
