/**
 * Rurea Phase R3 脱离电脑独立助理与 CDS 工作台回归测试（归入 test:agentChain）：
 *
 * 覆盖：
 *   1. 纯逻辑（src/core/agentSkills.ts / agentUi.ts / agentRecovery.ts）：
 *      - `/` 快捷技能检索、填充草稿与页面回填交接；
 *      - 本地提醒倒计时、文件体积与步骤耗时格式化；
 *      - 8 个新增独立本机工具中文语义映射（合计 19 个原生工具，Starter Prompts 保持 4 项）；
 *      - CDS v5 TurnStatus 步骤配对（pairTimelineSteps）与多组审批摘要；
 *   2. CDS 组件行为（componentHarness）：
 *      - AgentExecutionTimeline 保持折叠不变式 + 单步入参/完整输出折叠展开；
 *      - AgentSlashSkillsTray 关键词匹配、仅显示启用技能与交互回调；
 *   3. 跨层接线与安全边界（agent-core / app Kotlin / AndroidManifest / RN / App isolation）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { componentHarness, loadSource } from './support/component-harness.mjs';

const agentSkills = loadSource('core/agentSkills.ts');
const agentUi = loadSource('core/agentUi.ts');
const agentRecovery = loadSource('core/agentRecovery.ts');

const {
  SKILL_CATEGORIES,
  SKILL_CATEGORY_LABELS,
  applySkillToDraft,
  consumePendingSkillDraft,
  filterSkillsByQuery,
  formatFileSize,
  formatReminderCountdown,
  formatStepDuration,
  parseSlashSkillQuery,
  setPendingSkillDraft,
} = agentSkills;

const {
  AGENT_TOOL_META,
  RUREA_STARTER_PROMPTS,
  describeAgentTool,
  pairTimelineSteps,
  summarizeApprovalAction,
} = agentUi;

const { hasRunSideEffects } = agentRecovery;

test('agentSkills handles slash query parsing, filtering, draft composition, and countdown formatting', () => {
  assert.deepEqual(Array.from(SKILL_CATEGORIES), ['daily', 'note', 'phone', 'custom']);
  assert.equal(SKILL_CATEGORY_LABELS.daily, '日常');

  assert.equal(parseSlashSkillQuery('/'), '');
  assert.equal(parseSlashSkillQuery('/Bri'), 'bri');
  assert.equal(parseSlashSkillQuery('/brief'), 'brief');
  assert.equal(parseSlashSkillQuery('/brief extra'), null);
  assert.equal(parseSlashSkillQuery('hello'), null);

  const sampleSkills = [
    {
      id: 's1',
      slug: 'brief',
      title: '手机状态简报',
      description: '查看电量与提醒',
      prompt: '生成手机状态简报',
      category: 'daily',
      toolHints: ['phone_device_info'],
      builtin: true,
      enabled: true,
      createdAt: 1,
      updatedAt: 1,
    },
    {
      id: 's2',
      slug: 'clip',
      title: '剪贴板笔记',
      description: '保存剪贴板',
      prompt: '整理剪贴板',
      category: 'note',
      toolHints: ['phone_clipboard_read'],
      builtin: true,
      enabled: false,
      createdAt: 1,
      updatedAt: 1,
    },
  ];

  assert.deepEqual(
    filterSkillsByQuery(sampleSkills, '').map((s) => s.id),
    ['s1'],
  );
  assert.deepEqual(
    filterSkillsByQuery(sampleSkills, 'clip', { onlyEnabled: false }).map((s) => s.id),
    ['s2'],
  );

  assert.equal(applySkillToDraft(sampleSkills[0], '/bri'), '生成手机状态简报');
  assert.equal(
    applySkillToDraft(sampleSkills[0], '顺便查一下工作区'),
    '生成手机状态简报\n顺便查一下工作区',
  );

  const now = 1_700_000_000_000;
  assert.equal(formatReminderCountdown(now + 15_000, 'scheduled', now), '15 秒后');
  assert.equal(formatReminderCountdown(now + 125_000, 'scheduled', now), '2 分 5 秒后');
  assert.equal(formatReminderCountdown(now - 5_000, 'fired', now), '已触发');
  assert.equal(formatReminderCountdown(now + 5_000, 'cancelled', now), '已取消');

  assert.equal(formatFileSize(512), '512 B');
  assert.equal(formatFileSize(2048), '2.0 KB');
  assert.equal(formatStepDuration(145), '145ms');
  assert.equal(formatStepDuration(1650), '1.7s');
  assert.equal(formatStepDuration(null), null);

  setPendingSkillDraft('请分析当前屏幕');
  assert.equal(consumePendingSkillDraft(), '请分析当前屏幕');
  assert.equal(consumePendingSkillDraft(), null);
});

test('agentUi maps all 8 R3 local tools, pairs TurnStatus steps, and formats approval summaries', () => {
  const newTools = [
    'phone_device_info',
    'phone_clipboard_read',
    'phone_clipboard_write',
    'phone_open_url',
    'phone_share',
    'phone_remind',
    'memory_search',
    'memory_save',
  ];
  for (const name of newTools) {
    assert.ok(AGENT_TOOL_META[name], `missing AGENT_TOOL_META for ${name}`);
    assert.ok(describeAgentTool(name).title.length >= 4);
  }
  assert.equal(RUREA_STARTER_PROMPTS.length, 4);

  const paired = pairTimelineSteps([
    {
      seq: 1,
      type: 'tool_started',
      toolName: 'phone_device_info',
      status: null,
      detail: 'call-1',
      argsPreview: '{}',
      at: 1000,
    },
    {
      seq: 2,
      type: 'tool_finished',
      toolName: 'phone_device_info',
      status: 'OK',
      detail: '{"batteryPercent":88}',
      argsPreview: '{}',
      fullDetail: '{\n  "batteryPercent": 88\n}',
      durationMs: 42,
      at: 1042,
    },
    {
      seq: 3,
      type: 'tool_started',
      toolName: 'memory_search',
      status: null,
      detail: 'call-2',
      argsPreview: '{"query":"rurea"}',
      at: 1100,
    },
  ]);

  assert.equal(paired.length, 2);
  assert.equal(paired[0].status, 'ok');
  assert.equal(paired[0].durationMs, 42);
  assert.match(paired[0].fullOutput, /batteryPercent/);
  assert.equal(paired[1].status, 'busy');
  assert.equal(paired[1].argsPreview, '{"query":"rurea"}');

  const remindApproval = summarizeApprovalAction({
    toolName: 'phone_remind',
    risk: 'write',
    arguments: { title: '开会提醒', delaySeconds: 300 },
  });
  assert.match(remindApproval.headline, /设定本地提醒 · 开会提醒/);
  assert.equal(remindApproval.previewArgs[1].label, '倒计时(秒)');

  assert.equal(
    hasRunSideEffects([
      { seq: 1, type: 'tool_finished', toolName: 'phone_device_info', status: 'OK', detail: 'ok', at: 1 },
      { seq: 2, type: 'tool_finished', toolName: 'phone_clipboard_read', status: 'OK', detail: 'ok', at: 2 },
      { seq: 3, type: 'tool_finished', toolName: 'memory_search', status: 'OK', detail: 'ok', at: 3 },
    ]),
    false,
  );
  assert.equal(
    hasRunSideEffects([
      { seq: 4, type: 'tool_finished', toolName: 'phone_remind', status: 'OK', detail: 'ok', at: 4 },
    ]),
    true,
  );
});

test('AgentExecutionTimeline expands per-step TurnStatus disclosure with args and full output', () => {
  const events = [
    {
      seq: 1,
      type: 'tool_started',
      toolName: 'memory_search',
      status: null,
      detail: 'c1',
      argsPreview: '{"query":"偏好"}',
      at: 1000,
    },
    {
      seq: 2,
      type: 'tool_finished',
      toolName: 'memory_search',
      status: 'OK',
      detail: '- [preference] 回复风格: 简洁',
      fullDetail: '- [preference] 回复风格: 简洁\n- [project] Rurea: standalone',
      durationMs: 28,
      at: 1028,
    },
  ];

  const h = componentHarness('components/AgentExecutionTimeline.tsx', 'AgentExecutionTimeline', {
    events,
    running: false,
  });

  // Outer timeline starts collapsed on clean completion.
  assert.ok(h.button('展开执行步骤'));
  h.button('展开执行步骤').props.onPress();
  h.render();

  assert.match(h.text(), /检索本机记忆/);
  assert.match(h.text(), /28ms/);
  assert.doesNotMatch(h.text(), /Rurea: standalone/);

  const stepBtn = h.button('展开步骤详情 检索本机记忆');
  assert.ok(stepBtn);
  stepBtn.props.onPress();
  h.render();

  assert.match(h.text(), /\{"query":"偏好"\}/);
  assert.match(h.text(), /Rurea: standalone/);
  assert.ok(h.button('复制步骤输出 检索本机记忆'));
});

test('AgentSlashSkillsTray filters skills by slash query and triggers callbacks cleanly', () => {
  let picked = null;
  let managed = 0;
  const skills = [
    {
      id: 'builtin-brief',
      slug: 'brief',
      title: '手机状态简报',
      description: '查看电量与提醒',
      prompt: '生成简报',
      category: 'daily',
      toolHints: [],
      builtin: true,
      enabled: true,
      createdAt: 1,
      updatedAt: 1,
    },
    {
      id: 'disabled-1',
      slug: 'hidden',
      title: '停用技能',
      description: '不应出现',
      prompt: 'hidden',
      category: 'custom',
      toolHints: [],
      builtin: false,
      enabled: false,
      createdAt: 1,
      updatedAt: 1,
    },
  ];

  const h = componentHarness('components/AgentSlashSkillsTray.tsx', 'AgentSlashSkillsTray', {
    visible: false,
    query: '',
    skills,
    onSelectSkill: (s) => { picked = s.slug; },
    onOpenManage: () => { managed += 1; },
    onClose: () => undefined,
  });
  assert.equal(h.text(), '');

  h.render({ visible: true, query: 'bri' });
  assert.match(h.text(), /\/brief/);
  assert.doesNotMatch(h.text(), /停用技能/);

  h.button('选择技能 手机状态简报').props.onPress();
  assert.equal(picked, 'brief');

  h.button('管理全部技能').props.onPress();
  assert.equal(managed, 1);
});

test('Phase R3 cross-layer Kotlin, AndroidManifest, RN bridge, and useApp isolation checks', () => {
  const manifest = fs.readFileSync(
    new URL('../android/app/src/main/AndroidManifest.xml', import.meta.url),
    'utf8',
  );
  assert.match(manifest, /AgentReminderReceiver/);

  const safetyPolicy = fs.readFileSync(
    new URL('../android/agent-core/src/main/kotlin/com/dshpocket/agent/core/ActionSafetyPolicy.kt', import.meta.url),
    'utf8',
  );
  for (const branch of [
    '"phone_clipboard_write"',
    '"phone_open_url"',
    '"phone_share"',
    '"phone_remind"',
    '"memory_save"',
  ]) {
    assert.ok(safetyPolicy.includes(branch), `ActionSafetyPolicy missing branch ${branch}`);
  }

  const runtime = fs.readFileSync(
    new URL('../android/app/src/main/java/com/dshpocket/agent/AgentRuntime.kt', import.meta.url),
    'utf8',
  );
  assert.match(runtime, /localUtilityTools\.all\(\)/);
  assert.match(runtime, /fun runLocalToolDirect\(/);
  assert.match(runtime, /fun listSkills\(/);
  assert.match(runtime, /fun scheduleReminder\(/);

  const moduleKt = fs.readFileSync(
    new URL('../android/app/src/main/java/com/dshpocket/agent/AgentModule.kt', import.meta.url),
    'utf8',
  );
  for (const fn of [
    'fun listWorkspaceFiles(',
    'fun saveSkill(',
    'fun scheduleReminder(',
    'fun runLocalToolDirect(',
  ]) {
    assert.ok(moduleKt.includes(fn), `AgentModule missing ${fn}`);
  }

  const reminderStore = fs.readFileSync(
    new URL('../android/app/src/main/java/com/dshpocket/agent/AgentReminderStore.kt', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(reminderStore, /setExact/, 'Must use inexact setAndAllowWhileIdle without exact alarm permission');

  for (const rel of [
    '../src/screens/AgentWorkspaceScreen.tsx',
    '../src/screens/AgentButlerScreen.tsx',
    '../src/components/AgentSlashSkillsTray.tsx',
    '../src/components/AgentExecutionTimeline.tsx',
  ]) {
    const src = fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /useApp\(/, `${rel} must remain isolated from dsh AppContext`);
  }

  const rureaApp = fs.readFileSync(new URL('../src/rurea/RureaApp.tsx', import.meta.url), 'utf8');
  const appTsx = fs.readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.match(rureaApp, /case 'AgentWorkspace':/);
  assert.match(appTsx, /case 'AgentWorkspace':/);
});
