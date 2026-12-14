/**
 * R27.14 设置文案表。
 *
 * 页面、首页行、搜索索引都只存这里的 **字符串 key**，不存字面量：
 * 要加一门语言只需要补一张表，索引、路径和匹配自动跟上，不用重建。
 *
 * 这里只放设置骨架用到的字；各子页内部的表单文案仍归各自组件。
 */

export const SETTINGS_STRINGS = {
  // 页面标题
  'page.home': '设置',
  'page.model': '模型与搜索',
  'page.phone': '手机与副屏',
  'page.packs': '工具包',
  'page.persona': '人格与记忆',
  'page.safety': '安全与审批',
  'page.access': '应用访问',
  'page.appearance': '外观与品牌',
  'page.advanced': '高级与诊断',
  'page.data': '文件与备份',
  'page.phoneData': '手机数据权限',
  'page.about': '关于',

  // 首页分组
  'group.model': '模型',
  'group.capability': '能力',
  'group.preference': '偏好',
  'group.data': '数据',
  'group.advanced': '高级',
  'group.phoneCommon': '手机操作',
  'group.phonePreferences': '运行偏好',
  'group.phoneDiagnostics': '状态与诊断',

  // 首页行
  'row.model': '模型与搜索',
  'row.phone': '手机与副屏',
  'row.packs': '工具包',
  'row.access': '应用访问',
  'row.nodes': '远程 MCP',
  'row.sandbox': 'Linux 沙箱',
  'row.skills': '技能',
  'row.workspace': '手机工作台',
  'row.reminders': '定时任务',
  'row.speech': '语音与通话',
  'row.appearance': '外观与品牌',
  'row.haptics': '交互手感',
  'row.persona': '人格与记忆',
  'row.safety': '安全与审批',
  'row.data': '文件与备份',
  'row.quickpass': '快捷通过',
  'row.memory': '记忆',
  'row.people': '常聊对象',
  'row.history': '任务历史',
  'row.playbooks': '应用手册',
  'row.outputs': '产出文件库',
  'row.backup': '备份与迁移',
  'row.mcplog': 'MCP 调用日志',
  'row.phoneData': '手机数据权限',
  'row.advanced': '高级与诊断',
  'row.pause': '暂停 Rurea',
  'row.about': '关于 Rurea',

  // 页内条目（搜索定位用）
  'item.theme': '外观主题',
  'item.brand': '品牌与标识',
  'item.haptics': '交互触感反馈',
  'item.hapticIntensity': '震感档位',
  'item.approvalMode': '审批策略',
  'item.wechatTransfer': '允许自动发送到微信文件传输助手',
  'item.accessibility': '无障碍开关',
  'item.background': '后台副屏',
  'item.battery': '后台保活',
  'item.assistant': '默认数字助理',
  'item.phoneData': '手机数据权限',
  'item.outputs': '产出文件库',
  'item.backup': '备份与迁移',
  'item.version': '版本号',
  'item.diagnostics': '副屏连接参数与诊断',

  // 状态卡
  'status.title': '需要处理',
  'status.ready': '一切就绪',
  'status.fix': '去处理',
  'status.checking': '检查中',

  // 搜索
  'search.placeholder': '搜索设置',
  'search.empty': '没有匹配的设置',
  'search.clear': '清空搜索',

  // 行尾值的兜底字
  'value.unset': '待配置',
  'value.on': '已开启',
  'value.off': '已关闭',
  'value.ready': '已就绪',
  'value.disabled': '已停用',
  'value.missing': '未安装',
  'value.unknown': '检查中',

  // 关于
  'about.version': '版本号',
  'about.updateAvailable': '可更新',
  'about.upToDate': '已是最新',

  // 危险开关（各自独立成卡）
  'danger.wechat.title': '允许自动发送到微信文件传输助手',
  'danger.wechat.hint': '均衡模式下，仅在核实唯一收件人为文件传输助手时自动发送文档',
  'danger.wechat.footnote': '开启后，核实唯一收件人是文件传输助手时会自动发出文档，不再逐次询问。',
  'danger.repair.title': '自动重连无障碍服务',
  'danger.repair.footnote': '无线调试配对且后台服务运行时，Rurea 会尝试重连已获授权的无障碍服务。授权失效时，需要在系统设置中重新确认。',

  // 同类低风险开关（合并进一张卡）
  'lowrisk.mute.title': '副屏运行时自动静音目标应用',
  'lowrisk.capsule.title': '全局悬浮胶囊',
  'search.alias.floatingCapsule': '悬浮球',
  'lowrisk.group.footnote': '这两项随时可以改回，不影响任务能否执行。',
  'danger.confirm.title': '确认开启？',
  'danger.confirm.body': '这一项会让 Rurea 做出平时不会做的操作，请确认当前任务可信。',
  'danger.confirm.cancel': '取消',
  'danger.confirm.ok': '开启',

  // 前置条件
  'preflight.model.title': '还没有配置主模型',
  'preflight.model.detail': '配置模型与密钥后才能执行云端任务。',
  'preflight.oldSystem.title': '系统版本太旧',
  'preflight.oldSystem.detail': '手机操作需要 Android 12 及以上。',
  'preflight.background.pairing.title': '后台副屏需要配对',
  'preflight.background.pairing.detail': '在后台副屏中完成无线调试配对。',
  'preflight.background.connection.title': '后台副屏暂未连接',
  'preflight.background.connection.detail': '打开后台副屏，按页面提示检查授权或重连。',
  'preflight.accessibility.title': '无障碍服务没有打开',
  'preflight.accessibility.detail': '读屏与代点都依赖无障碍服务。',
  'preflight.accessibilityStuck.title': '无障碍服务开着却没有运行',
  'preflight.accessibilityStuck.detail': '关掉再打开一次即可恢复。',
  'preflight.notifications.title': '通知总开关关着',
  'preflight.notifications.detail': '任务进度与审批都收不到。',
  'preflight.notificationChannel.title': '通知被调低了',
  'preflight.notificationChannel.detail': '任务进度可能不会提醒你。',
  'preflight.focusLeak.title': '焦点可能被其他应用抢走',
  'preflight.focusLeak.detail': '这只影响个别机型上的输入体验，不影响任务执行。',
} as const;

export type SettingsStringKey = keyof typeof SETTINGS_STRINGS;

/** 取字；key 写错直接报错，免得搜索索引里藏着永远取不到字的条目。 */
export function settingsText(key: string): string {
  const value = (SETTINGS_STRINGS as Record<string, string | undefined>)[key];
  if (value === undefined) throw new Error(`未登记的设置文案 key：${key}`);
  return value;
}

/** 所有已登记的 key。 */
export const SETTINGS_STRING_KEYS: readonly string[] = Object.keys(SETTINGS_STRINGS);
