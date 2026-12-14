import type {
  AgentApprovalMode,
  BackgroundDisplayStatus,
  AgentThinkingEffort,
  AgentTokenUsage,
  PhoneCapabilities,
} from './agent';

export interface ThinkingEffortOption {
  value: AgentThinkingEffort;
  label: string;
  hint: string;
}

export const THINKING_EFFORT_OPTIONS: readonly ThinkingEffortOption[] = [
  { value: 'auto', label: '自动', hint: '跟随服务商与模型默认推理策略' },
  { value: 'off', label: '关闭', hint: '优先快速直出，不附加额外推理预算' },
  { value: 'low', label: '轻度', hint: '简短思考后快速给出答复' },
  { value: 'medium', label: '均衡', hint: '兼顾推理深度与手机端响应速度' },
  { value: 'high', label: '深度', hint: '分配充分推理预算，适合复杂多步任务' },
];

export interface ApprovalModeOption {
  value: AgentApprovalMode;
  label: string;
  summary: string;
}

export const APPROVAL_MODE_OPTIONS: readonly ApprovalModeOption[] = [
  {
    value: 'strict',
    label: '严格模式',
    summary: '打开应用快捷路径、屏幕点击、坐标点击、文字输入、工作区写入、剪贴板写入、定时提醒和长期记忆保存均逐次确认。',
  },
  {
    value: 'balanced',
    label: '均衡模式（默认）',
    summary: '自动执行本地可逆操作、第三方 App 内常规浏览/导航/详情点击和搜索框短查询输入。通过安全校验的只读快捷路径可在目标应用内自动打开。外发、发布、删除、账号安全设置、外链、聊天/评论/表单输入和坐标点击仍需确认。系统敏感页需人工接管，支付类操作一律禁止。',
  },
  {
    value: 'full_access',
    label: '完全访问（高风险）',
    summary: '最大限度自主完成全流程手机与工作区操作：常规点击、输入、手势、跨应用/社交互动、文件导出与分享、外链均自动执行，审批中断最少。三大铁律永不松动：真实付钱/支付与银行 App 永不执行、密码框永远禁填与脱敏、严禁对 Rurea 自身界面执行写操作。仅在你充分信任任务内容时开启。',
  },
];

export function formatThinkingDuration(durationMs?: number | null): string {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs <= 0) {
    return '';
  }
  if (durationMs < 1000) {
    return `${Math.round(durationMs)}ms`;
  }
  const seconds = durationMs / 1000;
  return `${seconds >= 10 ? seconds.toFixed(0) : seconds.toFixed(1)}s`;
}

export function formatTokenUsage(usage?: AgentTokenUsage | null): string | null {
  if (!usage) return null;
  const input = Number.isFinite(usage.inputTokens) ? Math.max(0, Math.round(usage.inputTokens)) : 0;
  const output = Number.isFinite(usage.outputTokens) ? Math.max(0, Math.round(usage.outputTokens)) : 0;
  const total =
    Number.isFinite(usage.totalTokens) && usage.totalTokens > 0
      ? Math.round(usage.totalTokens)
      : input + output;
  if (total <= 0) return null;
  const compact = (n: number): string => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
  const tokens = input > 0 || output > 0
    ? `↑${compact(input)} ↓${compact(output)} · ${compact(total)} tok`
    : `${compact(total)} tok`;
  if (!usage.attempts || usage.cacheReadReports == null) return tokens;
  const measured = usage.measuredInputTokens ?? 0;
  const read = usage.cachedInputTokens;
  const rate = measured > 0 && read != null && read >= 0 && read <= measured
    ? (100 * read / measured).toFixed(1) + '%'
    : '未计';
  return `${tokens} · 缓存 ${rate}（回报 ${usage.cacheReadReports}/${usage.attempts}）`;
}

export function parseDailyTimeInput(raw: string): { hour: number; minute: number } | null {
  const match = raw.trim().match(/^(\d{1,2})\s*[:：]\s*(\d{2})$/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return { hour, minute };
}

export function formatDailyTime(hour?: number | null, minute?: number | null): string | null {
  if (
    typeof hour !== 'number' ||
    typeof minute !== 'number' ||
    !Number.isInteger(hour) ||
    !Number.isInteger(minute) ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59
  ) {
    return null;
  }
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

export type HealthItemAction =
  | 'openModelSettings'
  | 'openAccessibility'
  | 'openOverlay'
  | 'openNotifications'
  | 'openBattery'
  | 'openBackgroundSetup';

export interface AgentHealthCheckItem {
  key: 'model' | 'accessibility' | 'overlay' | 'notifications' | 'battery';
  label: string;
  ok: boolean;
  detail: string;
  actionLabel: string;
  action: HealthItemAction;
}

export interface BuildHealthChecklistInput {
  modelConfigured: boolean;
  modelSummary?: string | null;
  phone: PhoneCapabilities | null;
  background?: Pick<BackgroundDisplayStatus, 'installed' | 'connected'> | null;
}

export function buildHealthChecklist(input: BuildHealthChecklistInput): AgentHealthCheckItem[] {
  const phone = input.phone;
  const a11yOk = Boolean(phone?.accessibilityEnabled && phone?.accessibilityConnected);
  const overlayOk = Boolean(phone?.overlayAllowed);
  const notifOk = phone?.notificationsEnabled !== false;
  const batteryOk = phone?.ignoringBatteryOptimizations === true;

  return [
    {
      key: 'model',
      label: '云端模型凭据',
      ok: input.modelConfigured,
      detail: input.modelConfigured
        ? input.modelSummary?.trim() || '已配置当前模型方案与 API Key'
        : '尚未完成模型配置，暂时无法发起云端对话',
      actionLabel: input.modelConfigured ? '切换/管理' : '去配置',
      action: 'openModelSettings',
    },
    {
      key: 'accessibility',
      label: '无障碍屏幕控制',
      ok: a11yOk,
      detail: a11yOk
        ? '服务已启用且已连接'
        : phone?.accessibilityDiagnostic === 'ui_automation_conflict'
          ? '无障碍正被调试工具（UiAutomation / uiautomator）占用而无法绑定；请断开调试占用后重开一次开关'
          : phone?.accessibilityEnabled
            ? '系统开关已开启但服务未连接（覆盖更新或省电拦截常见）：点「去重开」将「使用 Rurea」关闭再开一次即可恢复'
            : phone?.accessibilityDiagnostic === 'shortcut_only' || phone?.accessibilityShortcutOnly
              ? '检测到仅开启了「快捷方式」，请点开页面最上方的「使用 Rurea」主开关'
              : '未开启无障碍服务，手机替操受限（小米请在「已下载的应用 → Rurea」开启最上方主开关）',
      actionLabel: a11yOk ? '检查' : phone?.accessibilityEnabled ? '去重开' : '去开启',
      action: 'openAccessibility',
    },
    {
      key: 'overlay',
      label: '悬浮窗与状态胶囊',
      ok: overlayOk,
      detail: overlayOk ? '已允许在其他应用上层显示' : '建议开启悬浮窗权限以便切屏后保留状态感知',
      actionLabel: overlayOk ? '已开启' : '去授权',
      action: 'openOverlay',
    },
    {
      key: 'notifications',
      label: '定时技能系统通知',
      ok: notifOk,
      detail: notifOk ? '通知权限正常，定时 /技能 可送达通知栏' : '通知权限被关闭，定时技能提醒将无法弹出',
      actionLabel: notifOk ? '通知设置' : '去允许',
      action: 'openNotifications',
    },
    {
      key: 'battery',
      label: '后台电池优化豁免',
      ok: batteryOk,
      detail: batteryOk
        ? '已加入电池优化白名单，息屏后定时更稳'
        : '系统省电策略可能延迟 Alarm 定时或回收后台任务',
      actionLabel: batteryOk ? '已放行' : '去放行',
      action: 'openBattery',
    },
  ];
}
