/**
 * Rurea × CDS UI 语义与配置预设层（纯 TS，零原生依赖，可完整单测）：
 *
 * - 9 个主流模型服务商一键预设与当前配置自动识别（全部预设严格使用 HTTPS）；
 * - 11 个手机/工作区工具的中文动词、图标与类别映射；
 * - 审批动作摘要、执行步骤时间线摘要与模型胶囊徽标格式化；
 * - 首页空白画布引导示例任务（Starter Prompts）。
 *
 * 严格约束：只能使用 `import type` 引入类型，绝不触发 `react-native` 运行时加载。
 */
import type {
  AgentApproval,
  AgentApprovalRisk,
  AgentModelSettings,
  AgentProtocol,
  AgentRunEvent,
  AgentWebSearchMode,
  AgentWebSearchProvider,
} from './agent';

export type ModelProviderPresetId =
  | 'deepseek'
  | 'openai'
  | 'anthropic'
  | 'gemini'
  | 'qwen'
  | 'zhipu'
  | 'minimax'
  | 'siliconflow'
  | 'openrouter'
  | 'custom';

export interface ModelProviderPreset {
  id: ModelProviderPresetId;
  name: string;
  badge: string;
  protocol: AgentProtocol;
  baseUrl: string;
  defaultModel: string;
  models: readonly string[];
  keyPlaceholder: string;
  description: string;
}

export const MODEL_PROVIDER_PRESETS: readonly ModelProviderPreset[] = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    badge: '性价比推荐',
    protocol: 'OPENAI_COMPAT',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    models: ['deepseek-chat', 'deepseek-reasoner'],
    keyPlaceholder: 'sk-...',
    description: 'DeepSeek 官方接口（OpenAI 兼容），适合日常手机任务与工具调用',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    badge: 'Responses',
    protocol: 'OPENAI_RESPONSES',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o',
    models: ['gpt-4o', 'gpt-4o-mini', 'gpt-5'],
    keyPlaceholder: 'sk-proj-...',
    description: 'OpenAI 官方 Responses 接口',
  },
  {
    id: 'anthropic',
    name: 'Claude',
    badge: 'Anthropic',
    protocol: 'ANTHROPIC',
    baseUrl: 'https://api.anthropic.com',
    defaultModel: 'claude-sonnet-4-20250514',
    models: [
      'claude-sonnet-4-20250514',
      'claude-3-7-sonnet-latest',
      'claude-3-5-haiku-latest',
    ],
    keyPlaceholder: 'sk-ant-...',
    description: 'Anthropic Messages 原生接口',
  },
  {
    id: 'gemini',
    name: 'Gemini',
    badge: 'Google',
    protocol: 'GEMINI',
    baseUrl: 'https://generativelanguage.googleapis.com',
    defaultModel: 'gemini-2.5-flash',
    models: ['gemini-2.5-flash', 'gemini-2.5-pro'],
    keyPlaceholder: 'AIza...',
    description: 'Google Gemini generateContent 原生接口',
  },
  {
    id: 'qwen',
    name: '通义千问',
    badge: '阿里云',
    protocol: 'OPENAI_COMPAT',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
    models: ['qwen-max', 'qwen-plus', 'qwen-turbo'],
    keyPlaceholder: 'sk-...',
    description: '阿里云百炼通义千问 OpenAI 兼容端点',
  },
  {
    id: 'zhipu',
    name: '智谱 GLM',
    badge: 'BigModel',
    protocol: 'OPENAI_COMPAT',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-4-plus',
    models: ['glm-4-plus', 'glm-4-flash'],
    keyPlaceholder: '输入智谱 API Key',
    description: '智谱开放平台 BigModel V4 接口',
  },
  {
    id: 'minimax',
    name: 'MiniMax',
    badge: '长文与推理',
    protocol: 'OPENAI_COMPAT',
    baseUrl: 'https://api.minimax.chat/v1',
    defaultModel: 'MiniMax-M2.5',
    models: ['MiniMax-M2.5', 'MiniMax-M1', 'MiniMax-Text-01'],
    keyPlaceholder: '输入 MiniMax API Key',
    description: 'MiniMax 官方接口，支持长文处理与分档思考',
  },
  {
    id: 'siliconflow',
    name: '硅基流动',
    badge: '多模型聚合',
    protocol: 'OPENAI_COMPAT',
    baseUrl: 'https://api.siliconflow.cn/v1',
    defaultModel: 'deepseek-ai/DeepSeek-V3',
    models: ['deepseek-ai/DeepSeek-V3', 'Qwen/Qwen2.5-72B-Instruct'],
    keyPlaceholder: 'sk-...',
    description: 'SiliconFlow 多模型推理托管端点',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    badge: '全球路由',
    protocol: 'OPENAI_COMPAT',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'anthropic/claude-sonnet-4',
    models: ['anthropic/claude-sonnet-4', 'openai/gpt-4o', 'google/gemini-2.5-flash'],
    keyPlaceholder: 'sk-or-v1-...',
    description: 'OpenRouter 统一路由多种海内外大模型',
  },
  {
    id: 'custom',
    name: '自定义',
    badge: '中转 / 本地',
    protocol: 'OPENAI_COMPAT',
    baseUrl: '',
    defaultModel: '',
    models: [],
    keyPlaceholder: '输入对应服务商 API Key',
    description: '手动指定接口协议、HTTPS 中转站地址（或本机回环测试地址）及模型名',
  },
];

function normalizeUrlForMatch(raw: string): string {
  return raw.trim().toLowerCase().replace(/\/+$/, '');
}

export function detectProviderPreset(
  protocol: AgentProtocol,
  baseUrl: string,
): ModelProviderPresetId {
  const clean = normalizeUrlForMatch(baseUrl);
  if (!clean) return 'custom';
  for (const preset of MODEL_PROVIDER_PRESETS) {
    if (preset.id === 'custom' || !preset.baseUrl) continue;
    const presetBase = normalizeUrlForMatch(preset.baseUrl);
    if (clean === presetBase || clean.startsWith(`${presetBase}/`)) {
      if (preset.protocol === protocol) return preset.id;
    }
  }
  for (const preset of MODEL_PROVIDER_PRESETS) {
    if (preset.id === 'custom' || !preset.baseUrl) continue;
    const presetBase = normalizeUrlForMatch(preset.baseUrl);
    if (clean === presetBase || clean.startsWith(`${presetBase}/`)) {
      return preset.id;
    }
  }
  return 'custom';
}

export interface AgentToolVisualMeta {
  title: string;
  icon: string;
  category: 'phone' | 'workspace' | 'remote' | 'other';
}

export const AGENT_TOOL_META: Record<string, AgentToolVisualMeta> = {
  phone_screen: { title: '读取当前屏幕', icon: '◎', category: 'phone' },
  phone_screenshot: { title: '截取当前屏幕', icon: '▣', category: 'phone' },
  phone_apps: { title: '查看已安装应用', icon: '⊞', category: 'phone' },
  phone_open: { title: '打开应用', icon: '↗', category: 'phone' },
  app_shortcut_open: { title: '打开应用快捷路径', icon: '↗', category: 'phone' },
  phone_tap: { title: '点击屏幕元素', icon: '◉', category: 'phone' },
  phone_tap_xy: { title: '坐标点击屏幕', icon: '⊕', category: 'phone' },
  phone_gesture: { title: '长按或拖拽', icon: '↕', category: 'phone' },
  phone_wait_for: { title: '等待屏幕或新文件', icon: '◷', category: 'phone' },
  phone_type: { title: '输入文本', icon: '✎', category: 'phone' },
  phone_scroll: { title: '滑动屏幕', icon: '↕', category: 'phone' },
  phone_key: { title: '按键操作', icon: '⌨', category: 'phone' },
  phone_handoff: { title: '请求人工接管', icon: '✋', category: 'phone' },
  phone_device_info: { title: '查看手机状态', icon: '◐', category: 'phone' },
  phone_clipboard_read: { title: '读取剪贴板', icon: '⎘', category: 'phone' },
  phone_clipboard_write: { title: '写入剪贴板', icon: '✎', category: 'phone' },
  phone_open_url: { title: '打开外部链接', icon: '↗', category: 'phone' },
  phone_share: { title: '调起系统分享', icon: '⤴', category: 'phone' },
  phone_share_file: { title: '分享工作区文件', icon: '⤴', category: 'phone' },
  phone_remind: { title: '设定本地提醒', icon: '⏰', category: 'phone' },
  phone_calendar_list: { title: '查询日程', icon: '▦', category: 'phone' },
  phone_calendar_create: { title: '创建日程', icon: '▦', category: 'phone' },
  phone_contacts_search: { title: '检索联系人', icon: '☏', category: 'phone' },
  phone_gallery_list: { title: '查找照片', icon: '▧', category: 'phone' },
  phone_gallery_copy_to_workspace: { title: '复制照片到工作区', icon: '▧', category: 'phone' },
  schedule_task: { title: '管理定时任务', icon: '⏰', category: 'phone' },
  workspace_list: { title: '列出工作区文件', icon: '☰', category: 'workspace' },
  workspace_read: { title: '读取工作区文件', icon: '◷', category: 'workspace' },
  video_inspect: { title: '本地视频抽帧', icon: '▶', category: 'workspace' },
  workspace_write: { title: '写入工作区文件', icon: '✎', category: 'workspace' },
  workspace_append: { title: '追加工作区笔记', icon: '✎', category: 'workspace' },
  workspace_export_public: { title: '导出文档到下载目录', icon: '⤴', category: 'workspace' },
  workspace_export_media: { title: '导出到系统媒体库', icon: '⤴', category: 'workspace' },
  media_latest_output: { title: '查找外部应用新文件', icon: '⌕', category: 'workspace' },
  doc_create_word: { title: '生成 Word 文档', icon: '▤', category: 'workspace' },
  doc_create_excel: { title: '生成 Excel 工作簿', icon: '▦', category: 'workspace' },
  doc_create_ppt: { title: '生成 PowerPoint 演示文稿', icon: '▣', category: 'workspace' },
  doc_create_pdf: { title: '生成 PDF 文档', icon: '▤', category: 'workspace' },
  doc_edit_word: { title: '编辑 Word 文档', icon: '▤', category: 'workspace' },
  doc_edit_excel: { title: '编辑 Excel 工作簿', icon: '▦', category: 'workspace' },
  doc_edit_ppt: { title: '编辑 PowerPoint 演示文稿', icon: '▣', category: 'workspace' },
  memory_search: { title: '检索本机记忆', icon: '⌕', category: 'workspace' },
  memory_save: { title: '写入本机记忆', icon: '✦', category: 'workspace' },
  sandbox_status: { title: '检查本地 Linux 沙箱状态', icon: '▣', category: 'workspace' },
  sandbox_exec: { title: '在本地 Linux 沙箱执行命令', icon: '⌘', category: 'workspace' },
  web_search: { title: '联网搜索', icon: '🌐', category: 'other' },
  web_fetch: { title: '读取网页正文', icon: '◪', category: 'other' },
  miniapp_create: { title: '创建离线小工具', icon: '◫', category: 'other' },
  miniapp_update: { title: '更新离线小工具', icon: '◫', category: 'other' },
  miniapp_list: { title: '查看离线小工具', icon: '◫', category: 'other' },
  miniapp_read_data: { title: '读取小工具数据', icon: '◫', category: 'other' },
  miniapp_write_data: { title: '写入小工具数据', icon: '◫', category: 'other' },
  miniapp_delete: { title: '删除离线小工具', icon: '◫', category: 'other' },
};

export function describeAgentTool(toolName: string | null | undefined): AgentToolVisualMeta {
  const clean = toolName?.trim() ?? '';
  if (!clean) return { title: '执行工具', icon: '•', category: 'other' };
  if (clean.startsWith('mcp__')) {
    const secondSep = clean.indexOf('__', 5);
    const remoteName = secondSep > 5 ? clean.slice(secondSep + 2).trim() : '';
    return {
      title: `远端 · ${remoteName || clean}`,
      icon: '⌁',
      category: 'remote',
    };
  }
  return AGENT_TOOL_META[clean] ?? { title: clean, icon: '•', category: 'other' };
}

function formatArgValue(val: unknown, maxLen = 48): string {
  if (val === null || val === undefined) return '';
  const text = typeof val === 'string' ? val.replace(/\s+/g, ' ').trim() : JSON.stringify(val);
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen - 1)}…`;
}

const ARG_LABEL_MAP: Record<string, string> = {
  package: '应用包名',
  packageName: '应用包名',
  app: '目标应用',
  nodeId: '目标元素',
  element: '目标元素',
  x: '横坐标 X',
  y: '纵坐标 Y',
  width: '参考宽度',
  height: '参考高度',
  text: '输入内容',
  direction: '滚动方向',
  key: '按键',
  path: '文件路径',
  pages: '页码范围',
  file: '文件路径',
  content: '写入内容',
  reason: '说明',
  query: '筛选关键词',
  command: '执行命令',
  timeoutMs: '超时上限(ms)',
  networkAllowed: '允许联网',
  cwd: '工作目录',
  repo: '代码仓库',
  branch: '分支',
  url: '目标地址',
  delaySeconds: '倒计时(秒)',
  title: '标题',
  body: '内容',
  subject: '主题',
  value: '记忆内容',
  kind: '分类',
  pinned: '置顶',
  freshness: '时效范围',
  count: '结果条数',
  maxChars: '最大字数',
};

const RISK_META: Record<
  AgentApprovalRisk,
  { label: string; tone: 'accent' | 'warning' | 'danger' }
> = {
  read: { label: '只读查询', tone: 'accent' },
  write: { label: '写入文件', tone: 'warning' },
  phone: { label: '手机操作', tone: 'warning' },
  dangerous: { label: '高风险操作', tone: 'danger' },
};

export interface ApprovalActionSummary {
  toolTitle: string;
  toolIcon: string;
  headline: string;
  riskLabel: string;
  riskTone: 'accent' | 'warning' | 'danger';
  previewArgs: Array<{ label: string; value: string }>;
}

export function summarizeApprovalAction(
  approval: Pick<AgentApproval, 'toolName' | 'arguments' | 'risk'>,
): ApprovalActionSummary {
  const meta = describeAgentTool(approval.toolName);
  const args = approval.arguments ?? {};
  const riskInfo = RISK_META[approval.risk] ?? RISK_META.phone;

  let headline = meta.title;
  const xyTarget =
    approval.toolName === 'phone_tap_xy' && args.x !== undefined && args.y !== undefined
      ? `(${args.x}, ${args.y})${args.reason ? ` · ${formatArgValue(args.reason, 20)}` : ''}`
      : '';
  const target =
    xyTarget ||
    formatArgValue(args.command, 44) ||
    formatArgValue(args.package ?? args.packageName ?? args.app, 36) ||
    formatArgValue(args.path ?? args.file, 36) ||
    formatArgValue(args.url, 36) ||
    formatArgValue(args.query, 36) ||
    formatArgValue(args.title ?? args.key, 32) ||
    formatArgValue(args.nodeId ?? args.element, 24) ||
    formatArgValue(args.text, 28) ||
    formatArgValue(args.direction ?? args.kind, 24);
  if (target) {
    headline = `${meta.title} · ${target}`;
  }

  const previewArgs = approval.toolName === 'phone_calendar_create' ? [
    { label: '标题', value: String(args.title ?? '') },
    { label: '开始', value: new Date(Number(args.startMs)).toLocaleString() },
    { label: '结束', value: new Date(Number(args.endMs)).toLocaleString() },
    { label: '地点', value: String(args.location || '未指定') },
  ] : Object.entries(args)
    .filter(([, value]) => value !== undefined && value !== null && String(value).length > 0)
    .slice(0, 2)
    .map(([key, value]) => ({
      label:
        key === 'key' && approval.toolName === 'memory_save'
          ? '记忆键'
          : key === 'query' && approval.toolName === 'web_search'
            ? '搜索词'
            : ARG_LABEL_MAP[key] ?? key,
      value: formatArgValue(value, 64),
    }));

  return {
    toolTitle: meta.title,
    toolIcon: meta.icon,
    headline,
    riskLabel: approval.toolName === 'phone_calendar_create' ? '写入系统日历' : riskInfo.label,
    riskTone: riskInfo.tone,
    previewArgs,
  };
}

export interface TimelineStepSummary {
  title: string;
  stepCount: number;
  statusTone: 'brand' | 'success' | 'warning' | 'danger';
  hasAlerts: boolean;
}

export function summarizeTimelineSteps(
  events: readonly AgentRunEvent[],
  running: boolean,
): TimelineStepSummary {
  if (events.length === 0) {
    return {
      title: running ? '正在规划步骤…' : '暂无工具调用记录',
      stepCount: 0,
      statusTone: running ? 'brand' : 'success',
      hasAlerts: false,
    };
  }

  let finishedCount = 0;
  let startedCount = 0;
  let hasError = false;
  let hasWarning = false;
  let latestActiveTool: string | null = null;

  for (const event of events) {
    if (event.type === 'tool_started') {
      startedCount += 1;
      latestActiveTool = event.toolName;
    } else if (event.type === 'tool_finished') {
      finishedCount += 1;
      if (event.status === 'ERROR') hasError = true;
      else if (event.status === 'DENIED') hasWarning = true;
    } else if (event.type === 'approval_expired') {
      hasWarning = true;
    }
  }

  const stepCount = Math.max(finishedCount, startedCount, events.length);
  const hasAlerts = hasError || hasWarning;

  if (running) {
    const activeMeta = describeAgentTool(latestActiveTool ?? events[events.length - 1]?.toolName);
    return {
      title: `正在${activeMeta.title}…`,
      stepCount,
      statusTone: hasError ? 'danger' : 'brand',
      hasAlerts,
    };
  }

  if (hasError) {
    return {
      title: `部分步骤执行异常（共 ${stepCount} 步）`,
      stepCount,
      statusTone: 'danger',
      hasAlerts: true,
    };
  }
  if (hasWarning) {
    return {
      title: `已拦截或中止部分动作（共 ${stepCount} 步）`,
      stepCount,
      statusTone: 'warning',
      hasAlerts: true,
    };
  }
  return {
    title: `已完成 ${stepCount} 个执行步骤`,
    stepCount,
    statusTone: 'success',
    hasAlerts: false,
  };
}

export interface TimelineTurnStep {
  id: string;
  seq: number;
  toolName: string | null;
  status: 'busy' | 'ok' | 'warning' | 'error';
  label: string;
  argsPreview: string | null;
  fullOutput: string | null;
  durationMs: number | null;
  at: number;
}

function normalizeStepSnippet(raw: string | null | undefined, maxLen = 88): string {
  const clean = (raw ?? '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

export function pairTimelineSteps(events: readonly AgentRunEvent[]): TimelineTurnStep[] {
  const steps: TimelineTurnStep[] = [];
  for (const event of events) {
    if (event.type === 'tool_started') {
      steps.push({
        id: `${event.seq}-${event.toolName ?? 'tool'}`,
        seq: event.seq,
        toolName: event.toolName ?? null,
        status: 'busy',
        label: '正在执行工具…',
        argsPreview: event.argsPreview?.trim() || null,
        fullOutput: null,
        durationMs: null,
        at: event.at,
      });
      continue;
    }

    if (event.type === 'tool_finished') {
      const nextStatus: TimelineTurnStep['status'] =
        event.status === 'ERROR'
          ? 'error'
          : event.status === 'DENIED'
            ? 'warning'
            : 'ok';
      const prefix =
        nextStatus === 'error' ? '失败' : nextStatus === 'warning' ? '已拦截' : '完成';
      const brief = normalizeStepSnippet(event.detail);
      const label = brief ? `${prefix} · ${brief}` : prefix;
      const fullOut = event.fullDetail?.trim() || event.detail?.trim() || null;

      let pairedIndex = -1;
      for (let i = steps.length - 1; i >= 0; i -= 1) {
        if (steps[i].status === 'busy' && steps[i].toolName === (event.toolName ?? null)) {
          pairedIndex = i;
          break;
        }
      }
      if (pairedIndex >= 0) {
        const existing = steps[pairedIndex];
        steps[pairedIndex] = {
          ...existing,
          status: nextStatus,
          label,
          argsPreview: event.argsPreview?.trim() || existing.argsPreview,
          fullOutput: fullOut,
          durationMs:
            typeof event.durationMs === 'number'
              ? event.durationMs
              : Math.max(0, event.at - existing.at) || null,
        };
      } else {
        steps.push({
          id: `${event.seq}-${event.toolName ?? 'tool'}`,
          seq: event.seq,
          toolName: event.toolName ?? null,
          status: nextStatus,
          label,
          argsPreview: event.argsPreview?.trim() || null,
          fullOutput: fullOut,
          durationMs: typeof event.durationMs === 'number' ? event.durationMs : null,
          at: event.at,
        });
      }
      continue;
    }

    const msg =
      event.type === 'approval_expired'
        ? '审批已超时自动拒绝'
        : normalizeStepSnippet(event.detail) || event.type;
    steps.push({
      id: `${event.seq}-${event.type}`,
      seq: event.seq,
      toolName: event.toolName ?? null,
      status: event.type === 'approval_expired' ? 'warning' : 'ok',
      label: msg,
      argsPreview: event.argsPreview?.trim() || null,
      fullOutput: event.fullDetail?.trim() || event.detail?.trim() || null,
      durationMs: typeof event.durationMs === 'number' ? event.durationMs : null,
      at: event.at,
    });
  }
  return steps;
}

export function formatModelBadge(
  settings: Pick<AgentModelSettings, 'model' | 'hasKey'> | null | undefined,
): { text: string; ready: boolean } {
  const cleanModel = settings?.model?.trim() ?? '';
  if (settings?.hasKey && cleanModel) {
    return { text: cleanModel, ready: true };
  }
  if (cleanModel) {
    return { text: `${cleanModel} · 缺 Key`, ready: false };
  }
  return { text: '配置模型', ready: false };
}

export interface RureaStarterPrompt {
  id: string;
  title: string;
  subtitle: string;
  goal: string;
}

/**
 * 新对话欢迎页的四条「你可以这样」。
 *
 * 每条都是可以直接开始的日常任务，并把「做完之后你拿到什么」写清楚 ——
 * 不再用「查看工作区 / 识别当前屏幕 / 检查系统设置」这类开发味文案。
 */
export const RUREA_STARTER_PROMPTS: readonly RureaStarterPrompt[] = [
  {
    id: 'collect_guide',
    title: '收集小红书攻略',
    subtitle: '整理成一份可离线看的文档',
    goal: '请去小红书搜集「周末两天一夜周边游」的攻略，把交通、住宿、景点路线和花费整理成一份 Markdown 文档存到工作区，写完把文档发给我。',
  },
  {
    id: 'offline_mini_tool',
    title: '做一个离线小工具',
    subtitle: '一句话造个不用联网的小应用',
    goal: '请帮我做一个可以离线使用的小工具：输入金额和人数，自动算出每人应付和四舍五入后的零钱。做好后放到小工具里，我点开就能用。',
  },
  {
    id: 'morning_brief',
    title: '设每日早间简报',
    subtitle: '每天早上定时把重点送到手机上',
    goal: '请设一个每天早上 8 点的定时简报：把当天的天气、我在工作区里的待办和最近三条重要记忆汇总成一段话推送到手机上。',
  },
  {
    id: 'browser_compare',
    title: '浏览器比价整理成表',
    subtitle: '查完资料汇总成一张对比表',
    goal: '请用内置浏览器查一下「降噪耳机」在几个主流电商的价格和主要参数，整理成一张对比表（型号、价格、续航、降噪深度、优缺点）存到工作区，并把表格发给我。',
  },
];

export interface WebSearchModeOption {
  value: AgentWebSearchMode;
  label: string;
  hint: string;
}

export const WEB_SEARCH_MODE_OPTIONS: readonly WebSearchModeOption[] = [
  {
    value: 'auto',
    label: '按需自动',
    hint: '默认交给模型按问题时效性自主决定是否联网搜索，无需任何手动开关',
  },
  {
    value: 'ask',
    label: '每次询问',
    hint: '模型准备联网搜索或抓取网页前先弹出审批确认卡',
  },
  {
    value: 'off',
    label: '关闭',
    hint: '完全卸载联网工具，仅使用大模型先验知识、工作区与本机能力',
  },
];

export interface WebSearchProviderPreset {
  id: AgentWebSearchProvider;
  name: string;
  badge: string;
  defaultBaseUrl: string;
  requiresKey: boolean;
  keyPlaceholder: string;
  description: string;
}

export const WEB_SEARCH_PROVIDER_PRESETS: readonly WebSearchProviderPreset[] = [
  {
    id: 'free_auto',
    name: '免 Key 自动',
    badge: '默认零配置',
    defaultBaseUrl: '',
    requiresKey: false,
    keyPlaceholder: '无需 API Key',
    description: '优先使用轻量公共搜索源并自动回退；若遇频控可随时切换下方付费 API 引擎',
  },
  {
    id: 'bocha',
    name: '博查 Bocha',
    badge: '国内直连',
    defaultBaseUrl: 'https://api.bochaai.com/v1/web-search',
    requiresKey: true,
    keyPlaceholder: 'sk-...',
    description: '中文网页与实时资讯友好，国内网络直连稳定（需博查 Web Search API Key）',
  },
  {
    id: 'tavily',
    name: 'Tavily',
    badge: 'AI 搜索',
    defaultBaseUrl: 'https://api.tavily.com/search',
    requiresKey: true,
    keyPlaceholder: 'tvly-...',
    description: '面向 Agent 的结构化摘要检索（需 Tavily API Key）',
  },
  {
    id: 'brave',
    name: 'Brave',
    badge: '独立索引',
    defaultBaseUrl: 'https://api.search.brave.com/res/v1/web/search',
    requiresKey: true,
    keyPlaceholder: 'BSA...',
    description: 'Brave Search 官方 JSON 索引（需 X-Subscription-Token）',
  },
  {
    id: 'searxng',
    name: 'SearXNG',
    badge: '自建聚合',
    defaultBaseUrl: '',
    requiresKey: false,
    keyPlaceholder: '可选 Bearer Token',
    description: '连接自己部署在公网 HTTPS 或局域网/Tailscale 上的 SearXNG 实例',
  },
];
