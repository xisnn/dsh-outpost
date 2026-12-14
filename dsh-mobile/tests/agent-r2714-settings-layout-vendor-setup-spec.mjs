/**
 * Rurea R27.14 专项回归与契约测试。
 *
 * 交付 A：设置页排版重构（5 组 + 3 张独立卡骨架 / 首页只留入口与实时状态 / 删静态副标题 /
 *         颜色只标记需要你处理 / 行尾四形态 / 设置搜索 / 页内定位 / 单张 parent 返回表 /
 *         门控共用枚举 / 危险开关独立成卡）。
 * 交付 B：手机设置自动化三层（厂商适配表四张 / 无障碍代点编排 + 11 条铁律 / 直接写系统设置 /
 *         高亮跳转 / 读厂商 ROM 字符串 / 检测改推送 / 前置条件 / 引导页永不卡死 / 配对码 /
 *         明确不做的边界 / 文案纪律）。
 *
 * 模拟器上没有小米系统助手、也没有真实 ROM 差异，所以厂商适配表与代点只能靠
 * **agent-core JVM 单测 + 这里的源码契约**覆盖 —— 不得把模拟器结果冒充真机验证。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  ALL_HOME_ROWS,
  HOME_ABOUT_ROW,
  HOME_GROUPS,
  HOME_MASTER_SWITCH,
  HOME_ROWS,
  homeRowsOf,
} from '../src/core/settingsHome.ts';
import {
  CAPSULE_DISCRETE_LEVELS,
  HOME_CAPSULE_BUDGET,
  ROW_TRAILING_FORMS,
  SETTINGS_CARD_RADIUS,
  SETTINGS_FOCUS_FADE_IN_MS,
  SETTINGS_FOCUS_FADE_OUT_MS,
  SETTINGS_FOCUS_HOLD_MS,
  SETTINGS_FOCUS_SCROLL_PADDING,
  SETTINGS_PAGE_MARGIN,
  SETTINGS_ROW_MIN_HEIGHT,
  SETTINGS_SWITCH_HEIGHT,
  SETTINGS_SWITCH_WIDTH,
  capsuleOverBudget,
  rowTone,
  rowTrailingForm,
} from '../src/core/settingsLayout.ts';
import {
  ALL_FOCUS_KEYS,
  FOCUS_KEYS,
  FocusTargetHost,
} from '../src/core/settingsFocus.ts';
import {
  ALL_SETTINGS_REQUIREMENTS,
  SETTINGS_PAGES,
  settingsDepth,
  settingsPageChain,
  settingsPageVisible,
  settingsParent,
  settingsParentHasCycle,
  settingsRequirementMet,
  settingsResolveVisiblePage,
} from '../src/core/settingsPages.ts';
import {
  PATH_SEPARATOR,
  SEARCH_RANK,
  SETTINGS_SEARCH_INDEX,
  UNINDEXED_PAGES,
  availableSearchEntries,
  indexedPages,
  resolveSearchItems,
  searchSettings,
  settingsHomeCoverage,
  settingsSearchCoverage,
} from '../src/core/settingsSearch.ts';
import {
  DANGEROUS_SWITCHES,
  DEFERRED_DANGER_SWITCHES,
  LOW_RISK_SWITCH_GROUP,
  dangerSwitchNeedsConfirm,
  dangerSwitchesShareCard,
} from '../src/core/settingsDanger.ts';
import {
  PHONE_MIN_SDK,
  STATUS_CARD_EXCLUDED_IDS,
  blocksTask,
  buildPreconditions,
  phoneReady,
  statusCardProblem,
  subPageProblems,
} from '../src/core/settingsPreflight.ts';
import {
  GUIDE_FAILURE_HINT_KEYS,
  GUIDE_STEP_ORDER,
  SKIPPABLE_STEPS,
  guideAlwaysHasWayOut,
  vendorSetupGuide,
} from '../src/core/vendorSetupGuide.ts';
import {
  VENDOR_SETUP_COPY,
  VENDOR_SETUP_COPY_BANNED,
  vendorSetupCopyViolations,
} from '../src/core/vendorSetupCopy.ts';
import { settingsText } from '../src/core/settingsStrings.ts';
import { containsExternalReference } from './support/reference-check.mjs';

const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8');
/** 相对 tests/ 目录直接给路径（用于 android/ 下的胶水层）。 */
const readFromTests = (rel) => fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
const kotlin = (rel) =>
  fs.readFileSync(
    new URL('../android/agent-core/src/main/kotlin/com/dshpocket/agent/core/' + rel, import.meta.url),
    'utf8',
  );
const kotlinTest = (rel) =>
  fs.readFileSync(
    new URL('../android/agent-core/src/test/kotlin/com/dshpocket/agent/core/' + rel, import.meta.url),
    'utf8',
  );

// ── 交付 A ────────────────────────────────────────────────────

// ── 复审补：页内定位的滚动坐标 ──────────────────────────────────

test('页内定位滚动：按「行 − 内容容器」量，不拿父级相对 y；排版没落地时不乱滚', async () => {
  const { componentHarness } = await import('./support/component-harness.mjs');
  const focusHost = new FocusTargetHost();
  focusHost.request(FOCUS_KEYS.THEME);
  const scrolls = [];
  const scrollRef = { current: { scrollTo: (options) => scrolls.push(options) } };
  // 内容容器顶在窗口 y=1000（上面还有搜索框 / 状态卡 / 组标题）；行嵌在卡片里，父级相对 y 永远 ≈0
  const contentRef = { current: { measureInWindow: (cb) => cb(0, 1000, 360, 4000) } };
  const pendingFrames = [];
  const originalRaf = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = (fn) => (pendingFrames.push(fn), pendingFrames.length);
  try {
    let context;
    // 把 context 对象抓出来：wrapReact 包出来的仍是本 harness 的那一份桩，hooks 闭包不会串
    const harness = componentHarness(
      'components/SettingsRows.tsx',
      'SettingsRow',
      { title: '外观主题', trailing: 'arrow', focusKey: FOCUS_KEYS.THEME },
      {},
      (react) => ({ ...react, createContext: (initial) => (context = { _currentValue: initial, Provider: 'Context.Provider' }) }),
    );
    context._currentValue = { host: focusHost, scrollRef, contentRef, request: focusHost.current };
    // harness 构造时已经渲染过一次（那时还没有 context），这里重新渲染以收集本轮 effect
    harness.render();
    const overlay = harness.find((node) => node.type === 'Animated.View' && node.props.onLayout);
    assert.ok(overlay, '行里必须有一个带 onLayout 的高亮层');
    let rowY = 0;
    overlay.props.ref.current = { measureInWindow: (cb) => cb(0, rowY, 360, rowY ? 44 : 0) };
    for (const effect of harness.effects) effect();
    assert.equal(focusHost.current, null, '目标行接手后消费掉这次请求');
    // 量测 → Promise.all → then 要跨好几跳微任务，这里等一个宏任务让它们全部落地
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    pendingFrames.splice(0).forEach((fn) => fn());
    await settle();
    assert.deepEqual(scrolls, [], '还没排版（高度 0）时不乱滚');
    rowY = 1230;
    overlay.props.onLayout();
    await settle();
    // 对象是 vm 沙箱里创建的（原型不同），按 JSON 比较
    assert.equal(
      JSON.stringify(scrolls),
      JSON.stringify([{ y: 1230 - 1000 - SETTINGS_FOCUS_SCROLL_PADDING, animated: true }]),
    );
  } finally {
    globalThis.requestAnimationFrame = originalRaf;
  }
});


test('设置首页骨架：5 组 + 独立卡，首页行不传静态副标题', () => {
  assert.equal(HOME_GROUPS.length, 5);
  assert.deepEqual(
    HOME_GROUPS.map((group) => group.id),
    ['model', 'capability', 'preference', 'data', 'advanced'],
  );
  // Wave 3 瘦身：5 组共 10 行高频日常项 + 2 张独立卡 = 12 项，零重复入口
  assert.equal(homeRowsOf('model').length, 1);
  assert.equal(homeRowsOf('capability').length, 3);
  assert.equal(homeRowsOf('preference').length, 3);
  assert.equal(homeRowsOf('data').length, 2);
  assert.equal(homeRowsOf('advanced').length, 1);
  assert.ok(ALL_HOME_ROWS.length >= 10 && ALL_HOME_ROWS.length <= 12);

  // 独立卡：少用的总闸 + 关于（状态卡由屏幕单独画）
  assert.equal(ALL_HOME_ROWS.length, HOME_ROWS.length + 2);
  assert.equal(HOME_MASTER_SWITCH.trailing, 'switch');
  assert.equal(HOME_ABOUT_ROW.trailing, 'value');

  // 首页行**不传静态副标题**：注册表里根本没有 subtitle 这个字段
  for (const row of ALL_HOME_ROWS) {
    assert.ok(!('subtitle' in row), `${row.key} 不得带静态副标题`);
    assert.ok(!('subtitleKey' in row), `${row.key} 不得带静态副标题`);
  }
  assert.doesNotMatch(read('src/core/settingsHome.ts'), /subtitle/i);

  // 逐条断言被删掉的静态文案不存在
  const settingsSrc = read('src/screens/AgentSettingsScreen.tsx');
  const removed = [
    '手机准备',
    '查看手机准备情况',
    '系统健康',
    'healthSummaryPill',
    'healthTag',
    '通话与离线包',
    '按需加载',
    '称呼与口吻',
    '管理名单',
    '版本与自检',
    '提醒与计划',
    '偏好与事实',
    '已学能力',
    '时间线与恢复',
    '节点与工具',
    '脚本与隔离',
  ];
  for (const text of removed) {
    assert.ok(!settingsSrc.includes(text), `设置页不得再出现静态文案：${text}`);
  }
  // 首页只留入口与实时状态
  assert.match(settingsSrc, /HOME_GROUPS/);
  assert.match(settingsSrc, /SettingsStatusCard/);
  assert.match(settingsSrc, /statusCardProblem/);
});

test('行尾四形态：规则写死，规则之外直接报错', () => {
  assert.deepEqual([...ROW_TRAILING_FORMS], ['arrow', 'value', 'capsule', 'switch']);
  assert.equal(rowTrailingForm({ hasSubPage: true }), 'arrow');
  assert.equal(rowTrailingForm({ hasSubPage: true, valueHiddenOnHome: true }), 'value');
  assert.equal(
    rowTrailingForm({ hasSubPage: true, discreteLevels: CAPSULE_DISCRETE_LEVELS, needsColor: true }),
    'capsule',
  );
  assert.equal(rowTrailingForm({ hasSubPage: false, toggleOnly: true }), 'switch');

  // 规则之外：开关形态不能同时有子页；没有子页也不是纯切换的行不属于四种形态
  assert.throws(() => rowTrailingForm({ hasSubPage: true, toggleOnly: true }));
  assert.throws(() => rowTrailingForm({ hasSubPage: false }));

  // 胶囊全首页限一处
  assert.equal(HOME_CAPSULE_BUDGET, 1);
  const forms = ALL_HOME_ROWS.map((row) => row.trailing);
  assert.equal(forms.filter((form) => form === 'capsule').length, 1);
  assert.equal(capsuleOverBudget(forms), false);
  assert.equal(capsuleOverBudget(['capsule', 'capsule']), true);
  for (const form of forms) assert.ok(ROW_TRAILING_FORMS.includes(form));

  // 颜色只标记「需要你处理」
  assert.equal(rowTone('ok'), 'neutral');
  assert.equal(rowTone('enabled'), 'neutral');
  assert.equal(rowTone('available'), 'neutral');
  assert.equal(rowTone('warn'), 'warn');
  assert.equal(rowTone('bad'), 'bad');
});

test('尺寸常量写死一组：留白 / 行高 / 开关 / 高亮三段式', () => {
  assert.equal(SETTINGS_PAGE_MARGIN, 16);
  assert.equal(SETTINGS_ROW_MIN_HEIGHT, 52);
  assert.equal(SETTINGS_CARD_RADIUS, 16);
  assert.equal(SETTINGS_SWITCH_WIDTH, 44);
  assert.equal(SETTINGS_SWITCH_HEIGHT, 26);
  assert.equal(SETTINGS_FOCUS_SCROLL_PADDING, 72);
  assert.equal(SETTINGS_FOCUS_FADE_IN_MS, 180);
  assert.equal(SETTINGS_FOCUS_HOLD_MS, 650);
  assert.equal(SETTINGS_FOCUS_FADE_OUT_MS, 600);
});

test('设置搜索：AND 语义、排序阶梯、路径显示、每个页面都登记', () => {
  // 每个页面都登记：漏登记的页必须为空
  assert.deepEqual(settingsSearchCoverage(), []);
  // 首页每一行在搜索里都要找得到（按目的地核对，直接跳屏的行也算）
  assert.deepEqual(settingsHomeCoverage(), []);
  // 检查器本身要能拦住：首页多一行而搜索没登记 → 报出那一行的 key；
  // 只改 params 的同名屏（技能 / 工作区 / 提醒都走 AgentWorkspace）也要分得清
  const extraRow = { key: 'brandNew', target: { kind: 'screen', screen: 'AgentWorkspace', params: { initialTab: 'brandNew' } } };
  assert.deepEqual(settingsHomeCoverage([...ALL_HOME_ROWS, extraRow]), ['brandNew']);
  assert.deepEqual(settingsHomeCoverage(ALL_HOME_ROWS, SETTINGS_SEARCH_INDEX.filter((entry) => entry.id !== 'speech')), ['speech']);
  assert.deepEqual(settingsHomeCoverage([], []), []);
  const indexed = indexedPages();
  for (const page of SETTINGS_PAGES) {
    if (page.id === 'home') {
      assert.ok(UNINDEXED_PAGES.home && UNINDEXED_PAGES.home.length > 0, '首页不进索引必须写明理由');
      continue;
    }
    assert.ok(indexed.has(page.id), `${page.id} 必须登记搜索条目`);
  }

  // 路径显示：组 › 上级页
  const items = resolveSearchItems(availableSearchEntries(), settingsText);
  assert.ok(items.length > 0);
  const withPath = items.filter((item) => item.path.length > 0);
  assert.ok(withPath.length > 0);
  for (const item of withPath) assert.ok(item.path.includes(PATH_SEPARATOR) || item.path.length > 0);

  // AND 语义：两个词必须都命中
  const two = items.find((item) => item.title.length >= 2 && item.path.length > 0);
  assert.ok(two, '需要一条既有标题又有路径的条目');
  const firstWord = two.title.slice(0, 2);
  const hits = searchSettings(items, `${firstWord} 不存在的词`);
  assert.deepEqual(hits, [], '任何一个词没命中，整条不算');
  const both = searchSettings(items, `${firstWord} ${two.title.slice(-2)}`);
  assert.ok(both.some((hit) => hit.item.entry.id === two.entry.id));

  // 排序阶梯：标题开头 0 > 词首 1 > 中间 2 > 仅路径 3 > 仅别名 4
  const entry = SETTINGS_SEARCH_INDEX[0];
  const ladder = [
    { entry, title: '无线调试', path: '', aliases: [] },
    { entry, title: '打开 无线调试', path: '', aliases: [] },
    { entry, title: '打开无线调试', path: '', aliases: [] },
    { entry, title: '调试', path: '无线调试', aliases: [] },
    { entry, title: '调试', path: '', aliases: ['无线'] },
  ];
  const ranked = searchSettings(ladder, '无线');
  assert.deepEqual(
    ranked.map((hit) => hit.item.title + '|' + hit.item.path + '|' + hit.item.aliases.join(',')),
    [
      '无线调试||',
      '打开 无线调试||',
      '打开无线调试||',
      '调试|无线调试|',
      '调试||无线',
    ],
  );
  assert.equal(SEARCH_RANK.titleStart, 0);
  assert.equal(SEARCH_RANK.aliasOnly, 4);

  // 高亮区间指向原文
  const hit = ranked[0];
  assert.ok(hit.titleRanges.length > 0);
  const [start, end] = hit.titleRanges[0];
  assert.equal(hit.item.title.slice(start, end + 1), '无线');
});

test('phone settings search resolves the capsule, secondary display and data permissions to their actual destinations', () => {
  const items = resolveSearchItems(availableSearchEntries(), settingsText);
  for (const query of ['悬浮胶囊', '全局悬浮胶囊', '悬浮球']) {
    const [hit] = searchSettings(items, query);
    assert.equal(hit.item.title, '全局悬浮胶囊');
    assert.deepEqual(hit.item.entry.destination, { kind: 'page', page: 'phone', focus: FOCUS_KEYS.FLOATING_CAPSULE });
  }
  assert.deepEqual(searchSettings(items, '后台副屏')[0].item.entry.destination,
    { kind: 'screen', screen: 'BackgroundDisplay' });
  assert.deepEqual(searchSettings(items, '手机数据权限')[0].item.entry.destination,
    { kind: 'page', page: 'phoneData' });
  const unsupported = resolveSearchItems(availableSearchEntries(new Set(['phoneData'])), settingsText);
  assert.equal(searchSettings(unsupported, '悬浮球').length, 0);
});

test('页内定位：nonce 连点两次仍触发，只清匹配的 target', () => {
  const host = new FocusTargetHost();
  assert.equal(host.current, null);

  host.request(FOCUS_KEYS.ACCESSIBILITY);
  const first = host.current;
  assert.ok(first);
  assert.equal(first.id, FOCUS_KEYS.ACCESSIBILITY);

  // 连点两次：nonce 必须变，第二次仍能触发
  host.request(FOCUS_KEYS.ACCESSIBILITY);
  const second = host.current;
  assert.notEqual(second.nonce, first.nonce);

  // 只清匹配的 target：拿旧请求来消费不影响新请求
  host.consume(first);
  assert.deepEqual(host.current, second);

  // 别的行来消费也不影响
  host.consume({ id: FOCUS_KEYS.BATTERY, nonce: second.nonce });
  assert.deepEqual(host.current, second);

  host.consume(second);
  assert.equal(host.current, null);

  host.request(FOCUS_KEYS.THEME);
  host.clear();
  assert.equal(host.current, null);

  // 搜索索引里用到的 focus key 必须都在常量表里
  const focusValues = new Set(ALL_FOCUS_KEYS);
  for (const entry of SETTINGS_SEARCH_INDEX) {
    const focus = entry.destination.kind === 'page' ? entry.destination.focus : undefined;
    if (focus) assert.ok(focusValues.has(focus), `未登记的 focus key：${focus}`);
  }
});

test('返回栈：单张 parent 表、无环、每页都能回首页', () => {
  assert.equal(settingsParentHasCycle(), false);
  assert.equal(settingsParent('home'), 'home');
  assert.equal(settingsDepth('home'), 0);
  // 手机数据权限由首页数据分组直达，返回栈不能插入手机与副屏。
  assert.equal(settingsParent('phoneData'), 'home');
  assert.equal(settingsDepth('phoneData'), 1);

  for (const page of SETTINGS_PAGES) {
    const chain = settingsPageChain(page.id);
    assert.equal(chain[0], page.id);
    assert.equal(chain[chain.length - 1], 'home', `${page.id} 必须能一路回到首页`);
    // Wave 3 精简层级：除 packs -> advanced、access -> safety 两处二级子页外，其余直接挂在首页下
    if (page.id === 'packs') {
      assert.equal(settingsParent(page.id), 'advanced');
      assert.equal(settingsDepth(page.id), 2);
    } else if (page.id === 'access') {
      assert.equal(settingsParent(page.id), 'safety');
      assert.equal(settingsDepth(page.id), 2);
    } else if (page.id !== 'home') {
      assert.equal(settingsParent(page.id), 'home');
    }
  }
});

test('门控：能力不在时入口不显示、搜索也不出现，共用同一个判定', () => {
  const none = new Set();
  const all = new Set(ALL_SETTINGS_REQUIREMENTS);

  // 共用枚举
  assert.deepEqual([...ALL_SETTINGS_REQUIREMENTS], ['speech', 'phoneData', 'floatingCapsule']);
  assert.equal(settingsRequirementMet(undefined, none), true);
  assert.equal(settingsRequirementMet('speech', none), false);
  assert.equal(settingsRequirementMet('speech', all), true);

  // 入口不显示
  assert.equal(settingsPageVisible('phoneData', none), false);
  assert.equal(settingsPageVisible('phoneData', all), true);
  // 能力消失时不允许停在隐藏页
  assert.equal(settingsResolveVisiblePage('phoneData', none), 'home');

  // 搜索也不出现
  const gated = SETTINGS_SEARCH_INDEX.filter((entry) => entry.requires);
  assert.ok(gated.length > 0);
  const available = availableSearchEntries(none).map((entry) => entry.id);
  for (const entry of gated) {
    assert.ok(!available.includes(entry.id), `${entry.id} 能力不在时不得出现在搜索里`);
  }
  assert.equal(availableSearchEntries(all).length, SETTINGS_SEARCH_INDEX.length);

  // 首页行同样走门控
  const homeGated = HOME_ROWS.filter((row) => row.requires);
  assert.ok(homeGated.length > 0);
  assert.ok(homeGated.some((row) => row.requires === 'speech'));
});

test('危险开关独立成卡，未做的边界写明原因', () => {
  assert.equal(dangerSwitchesShareCard(), false);
  assert.ok(DANGEROUS_SWITCHES.length >= 2);
  for (const item of DANGEROUS_SWITCHES) {
    assert.ok(item.footnoteKey, `${item.id} 独立成卡必须带脚注`);
  }
  assert.ok(LOW_RISK_SWITCH_GROUP.length >= 2);
  // 危险开关与低风险开关不共用一张卡
  const dangerIds = new Set(DANGEROUS_SWITCHES.map((item) => item.id));
  for (const item of LOW_RISK_SWITCH_GROUP) assert.ok(!dangerIds.has(item.id));

  // 明确不做的四项必须写明原因（会削弱既有红线，等拍板）
  assert.equal(DEFERRED_DANGER_SWITCHES.length, 4);
  for (const item of DEFERRED_DANGER_SWITCHES) {
    assert.ok(item.reason && item.reason.length > 0, `${item.id} 必须写明没做的原因`);
  }
  assert.deepEqual(
    DEFERRED_DANGER_SWITCHES.map((item) => item.id),
    ['rootCommand', 'selfConfig', 'selfOperate', 'externalSchedule'],
  );
  assert.equal(dangerSwitchNeedsConfirm(undefined), false);
});

// ── 交付 B：TS 侧模型 ─────────────────────────────────────────

test('前置条件：顺序即严重度，Android 11 及以下只报系统太旧', () => {
  const ready = {
    modelReady: true,
    sdkInt: 34,
    backgroundIssue: null,
    accessibility: 'on',
    notificationsEnabled: true,
    notificationChannelMuted: false,
    focusMayLeak: false,
  };
  assert.deepEqual(buildPreconditions(ready), []);
  assert.equal(phoneReady(buildPreconditions(ready)), true);
  assert.equal(blocksTask(buildPreconditions(ready)), false);

  // blocker：无主模型挡任务，且排在最前
  const noModel = buildPreconditions({ ...ready, modelReady: false });
  assert.equal(noModel[0].severity, 'blocker');
  assert.equal(blocksTask(noModel), true);

  // Android 11 及以下只报一个「系统太旧」，不再追问助手和无障碍
  const old = buildPreconditions({
    ...ready,
    sdkInt: PHONE_MIN_SDK - 1,
    backgroundIssue: 'pairing',
    accessibility: 'off',
  });
  assert.equal(old.length, 1);
  assert.equal(old[0].id, 'oldSystem');
  assert.equal(phoneReady(old), false);

  // 无障碍三态：开着但没在跑要单独报
  const stuck = buildPreconditions({ ...ready, accessibility: 'enabledNotRunning' });
  assert.ok(stuck.some((item) => item.id === 'accessibilityStuck'));

  // 通知降级链：总开关关着时只报总开关
  const muted = buildPreconditions({
    ...ready,
    notificationsEnabled: false,
    notificationChannelMuted: true,
  });
  const notificationProblems = muted.filter((item) => item.id.startsWith('notification'));
  assert.equal(notificationProblems.length, 1);

  // 状态卡只显示第一个问题；焦点泄漏显式排除在状态卡外
  const messy = buildPreconditions({
    ...ready,
    modelReady: false,
    accessibility: 'off',
    focusMayLeak: true,
  });
  assert.deepEqual([...STATUS_CARD_EXCLUDED_IDS], ['focusLeak']);
  const focusLeak = messy.find((item) => item.id === 'focusLeak');
  assert.ok(focusLeak);
  assert.equal(focusLeak.statusCardExcluded, true);
  const first = statusCardProblem(messy);
  assert.equal(first.id, 'model');
  assert.ok(!messy.slice(0, 1).some((item) => item.statusCardExcluded));
  assert.ok(subPageProblems(messy).some((item) => item.id === 'focusLeak'));
});

test('引导页永不卡死：无状态纯函数 + 三条逃生通道 + 死路只给说明卡', () => {
  assert.deepEqual([...GUIDE_STEP_ORDER], ['accessibility', 'developer', 'usb', 'wireless', 'pairing']);
  assert.deepEqual([...SKIPPABLE_STEPS], ['accessibility']);

  const base = {
    developerOptionsPageAvailable: true,
    developerOptionsEnabled: false,
    wirelessDebuggingAvailable: true,
    wirelessDebuggingEnabled: false,
    usbDebuggingEnabled: false,
    accessibility: 'off',
    assistantRunning: true,
    pairingNeeded: true,
    confirmed: [],
    skipped: [],
    lastFailure: null,
  };

  // 死路：开发者选项页打不开 且 没有无线调试 且 助手没在跑 → 只给一张说明卡
  const dead = vendorSetupGuide({
    ...base,
    developerOptionsPageAvailable: false,
    wirelessDebuggingAvailable: false,
    assistantRunning: false,
  });
  assert.equal(dead.deadEnd, true);
  assert.deepEqual(dead.steps, []);
  assert.equal(guideAlwaysHasWayOut(dead), true);

  // 第一步可跳过（只有无障碍）
  const start = vendorSetupGuide(base);
  assert.equal(start.currentId, 'accessibility');
  assert.equal(start.steps[0].canSkip, true);
  assert.equal(start.steps[1].blocked, true);
  assert.equal(guideAlwaysHasWayOut(start), true);

  // confirmed：用户点「已打开，下一步」
  const confirmed = vendorSetupGuide({ ...base, confirmed: ['accessibility'] });
  assert.equal(confirmed.currentId, 'developer');

  // skipped：只有无障碍能跳过
  const skipped = vendorSetupGuide({ ...base, skipped: ['accessibility'] });
  assert.equal(skipped.currentId, 'developer');

  // revisit：前面的步骤可以点回去重做
  const later = vendorSetupGuide({
    ...base,
    accessibility: 'on',
    developerOptionsEnabled: true,
    usbDebuggingEnabled: true,
  });
  assert.equal(later.currentId, 'wireless');
  assert.equal(later.steps[0].revisitable, true);
  assert.equal(later.steps[3].revisitable, false);

  // 失败时指出最可能的原因
  const failed = vendorSetupGuide({ ...base, lastFailure: 'turnedBack' });
  assert.equal(failed.failureHintKey, GUIDE_FAILURE_HINT_KEYS.turnedBack);
  assert.ok(GUIDE_FAILURE_HINT_KEYS.noPermission.length > 0);

  // 穷举一遍：任何输入下都必须有出路
  const bools = [true, false];
  const states = ['off', 'enabledNotRunning', 'on', null];
  for (const developerOptionsPageAvailable of bools) {
    for (const wirelessDebuggingAvailable of bools) {
      for (const assistantRunning of [true, false, null]) {
        for (const accessibility of states) {
          for (const pairingNeeded of bools) {
            const model = vendorSetupGuide({
              ...base,
              developerOptionsPageAvailable,
              wirelessDebuggingAvailable,
              assistantRunning,
              accessibility,
              pairingNeeded,
              developerOptionsEnabled: !developerOptionsPageAvailable,
              wirelessDebuggingEnabled: !wirelessDebuggingAvailable,
            });
            assert.equal(guideAlwaysHasWayOut(model), true);
          }
        }
      }
    }
  }
});

test('文案纪律：只出现手机设置里本来就有的词', () => {
  assert.deepEqual(vendorSetupCopyViolations(), []);
  // 黑名单本身必须包含这些词（测试按片段拼，避免这份文件自己被扫到）
  for (const word of ['ad' + 'b', '端' + '口', 'sh' + 'ell', 'm' + 'DNS', 'T' + 'LS', 'Bin' + 'der', 'u' + 'id', '进' + '程']) {
    assert.ok(VENDOR_SETUP_COPY_BANNED.includes(word), `黑名单必须锁死：${word}`);
  }
  // 检查器真的能拦住
  const dirty = vendorSetupCopyViolations({ 'x.y': `用 adb 连上` });
  assert.equal(dirty.length, 1);
  assert.equal(dirty[0].key, 'x.y');

  // 引导文案必须说到手机设置里本来就有的词
  const all = Object.values(VENDOR_SETUP_COPY).join(' ');
  for (const word of ['开发者选项', 'USB 调试', '无线调试', '配对码']) {
    assert.ok(all.includes(word), `文案必须提到：${word}`);
  }
  assert.ok(VENDOR_SETUP_COPY['guide.failure.noPermission'].includes('电脑'));
});

// ── 交付 B：Kotlin 侧契约（行为由 :agent-core:test 证明） ──────

test('厂商适配表：四张表 + 不在核对区间返回 null + 连点上限 9 / 7', () => {
  const src = kotlin('VendorSetupProfile.kt');
  // 表 1 · 厂商族
  for (const family of ['GOOGLE', 'XIAOMI', 'OPLUS', 'VIVO', 'HONOR', 'HUAWEI', 'SAMSUNG', 'GENERIC']) {
    assert.ok(src.includes(family), `厂商族必须包含 ${family}`);
  }
  assert.match(src, /sdk_gphone/);
  assert.match(src, /sdk_phone/);
  // 表 2 · 皮肤属性
  for (const prop of [
    'ro.mi.os.version.name',
    'ro.miui.ui.version.name',
    'ro.build.version.realmeui',
    'ro.oxygen.version',
    'ro.build.version.oplusrom',
    'ro.honor.version.magic',
    'ro.vivo.os.build.display.id',
    'ro.build.version.oneui',
    'hw_sc.build.platform.version',
    'ro.build.version.emui',
  ]) {
    assert.ok(src.includes(prop), `皮肤属性必须包含 ${prop}`);
  }
  // 大版本正则 + 两个特例
  assert.match(src, /\^\(\?:V\|OS\)\?/);
  assert.match(src, /OriginOS Ocean/);
  assert.match(src, /10_000/);
  // getprop：500ms 超时 + 后台线程
  assert.match(src, /\/system\/bin\/getprop/);
  assert.match(src, /DEFAULT_TIMEOUT_MS = 500L/);
  assert.match(src, /newSingleThreadExecutor/);
  // 表 3 · 走法：核对过的大版本区间
  for (const range of ['major in 1..4', 'in 11..15', '16, 17 ->', 'in 2..6', '7 ->', 'major in 7..11', 'major in 1..7']) {
    assert.ok(src.includes(range), `走法必须覆盖区间：${range}`);
  }
  for (const label of ['OS 版本', 'MIUI 版本', '软件信息', '版本信息', '开发者选项']) {
    assert.ok(src.includes(label), `走法必须覆盖：${label}`);
  }
  // 不在核对区间一律 null 走手动
  assert.ok((src.match(/null/g) || []).length >= 10);
  // 连点上限
  assert.match(src, /DEFAULT_MAX_TAPS = 9/);
  assert.match(src, /AOSP_MAX_TAPS = 7/);
  // OriginOS 不连点版本号，直接开总开关
  assert.match(src, /RouteAction\.ENABLE_SWITCH/);
  // 表 4 · 调试授权失败提示
  assert.match(src, /OPLUS_PERMISSION_MONITOR/);
  assert.match(src, /XIAOMI_SECURE_USB_DEBUGGING/);
  assert.match(src, /AuthFailureHint\.GENERIC/);

  // 行为证明：JVM 单测必须存在
  const tests = kotlinTest('R2714VendorSetupProfileTest.kt');
  assert.match(tests, /rangesOutsideVerifiedListReturnNull/);
  assert.match(tests, /tapLimitsAreNineWithAospOverrideSeven/);
});

test('代点铁律：只认设置包、排除模态框、有歧义不动、点击前重新校验、翻到底放弃', () => {
  const src = kotlin('AssistedVendorSetup.kt');
  // 轮询参数
  assert.match(src, /WINDOW_POLL_MS = 350L/);
  assert.match(src, /AFTER_CLICK_MS = 200L/);
  assert.match(src, /AFTER_SCROLL_MS = 600L/);
  assert.match(src, /MAX_NODES = 400/);
  assert.match(src, /TOTAL_TIMEOUT_MS = 60_000L/);
  assert.match(src, /STABLE_MS = 1_200L/);
  assert.match(src, /MAX_SCROLL_DEVELOPER = 6/);
  assert.match(src, /MAX_SCROLL_OTHER = 10/);
  assert.match(src, /IDLE_SCROLLS_BEFORE_GIVE_UP = 4/);
  assert.match(src, /GESTURE_HOLD_MS = 50L/);
  assert.match(src, /CLICKABLE_ANCESTOR_DEPTH = 3/);
  assert.match(src, /LABEL_SEARCH_DEPTH = 12/);
  // 铁律 1：只认 resolveActivity(ACTION_SETTINGS) 的包
  assert.match(src, /resolveActivity\(ACTION_SETTINGS\)/);
  // 铁律 3：模态 / 密码框整页排除
  for (const id of [
    'alertTitle',
    'button1',
    'button2',
    'password_entry',
    'pinEntry',
    'lockPattern',
    'lockPatternView',
    'lock_password',
  ]) {
    assert.ok(src.includes(id), `模态资源名必须包含 ${id}`);
  }
  assert.match(src, /isPassword/);
  // 铁律 4：其他 App 出现即失败（android / com.android.systemui 不算）
  assert.match(src, /com\.android\.systemui/);
  // 铁律 7：有歧义就不动
  assert.match(src, /distinctBy \{ it\.id \}\.take\(2\)\.singleOrNull\(\)/);
  // 铁律 8：点击前重新校验
  assert.match(src, /isVisibleToUser/);
  assert.match(src, /windowId/);
  assert.match(src, /< 2/);
  // 铁律 9 / 10 / 11
  assert.match(src, /STABLE_MS/);
  assert.match(src, /IDLE_SCROLLS_BEFORE_GIVE_UP/);

  const runner = kotlin('AssistedSetupRunner.kt');
  // 两种点击方式：先 ACTION_CLICK，再手势兜底
  // 手势兜底只点节点与窗口可见交集的中心（复审补），顺序仍是 ACTION_CLICK → 手势
  assert.match(runner, /actionClick\(node\) \|\| host\.gestureClick\(clipToWindow\(node, probe\.root\)\)/);
  // 代点失败把 Rurea 叫回前台
  assert.match(runner, /bringOwnAppToFront/);
  // 浮层提示
  assert.match(runner, /OverlayHint\.WORKING/);
  assert.match(runner, /OverlayHint\.CONFIRM/);
  // 「使用配对码配对设备」
  assert.match(runner, /使用配对码配对设备/);

  const tests = kotlinTest('R2714AssistedVendorSetupTest.kt');
  for (const name of [
    'onlyTheResolvedSettingsPackageCounts',
    'modalAndPasswordNodesBlockTheWholePage',
    'ambiguousCandidatesAreNeverClicked',
    'revalidateRejectsStaleNodes',
    'scrollingToTheBottomGivesUpInsteadOfWaitingForTimeout',
    'blockedPageStopsAndOnlyAsksTheUser',
  ]) {
    assert.match(tests, new RegExp(name));
  }
});

test('安全边界：不代点确认弹窗、密码框整页排除', () => {
  const boundaries = kotlin('VendorSetupBoundaries.kt');
  assert.match(boundaries, /不代点系统安全确认弹窗/);
  assert.match(boundaries, /不碰密码输入框/);
  assert.equal((boundaries.match(/^\s+"/gm) || []).length >= 4, true);

  const src = kotlin('AssistedVendorSetup.kt');
  assert.match(src, /不代点系统安全确认弹窗/);
  assert.match(src, /不碰密码输入框/);
  // 命中模态框只提示用户，不点
  const runner = kotlin('AssistedSetupRunner.kt');
  assert.match(runner, /不代点系统安全确认弹窗 \/ 密码框：只提示用户/);
});

test('直接写系统设置：settle 3 秒、被拨回就停、退避封顶 5 分钟、最多写 3 次、退出码标记', () => {
  const src = kotlin('SystemSettingsAutoWrite.kt');
  assert.match(src, /KEY_WIRELESS = "adb_wifi_enabled"/);
  assert.match(src, /KEY_DEVELOPER = "development_settings_enabled"/);
  assert.match(src, /KEY_USB = "adb_enabled"/);
  assert.match(src, /WRITE_SECURE_SETTINGS/);
  assert.match(src, /SETTLE_OBSERVE_MS = 3_000L/);
  assert.match(src, /BACKOFF_BASE_MS = 10_000L/);
  assert.match(src, /BACKOFF_CAP_MS = 300_000L/);
  assert.match(src, /MAX_WRITES = 3/);
  assert.match(src, /EXIT_MARK/);
  assert.match(src, /2>&1; echo/);
  // 被拨回就停下并记原因，不再反复写
  assert.match(src, /WriteStatus\.REVERTED/);
  assert.match(src, /reason =/);
  // 借来的权限必须收回
  assert.match(src, /revokeAll/);
  assert.match(src, /deviceidle whitelist -/);
  // 「去掉再加回」：加回失败把原列表写回
  assert.match(src, /RebindResult\.RESTORED_ORIGINAL/);
  assert.match(src, /REBIND_GAP_MS/);
  // UI 引导：只能用电脑执行的那一条命令
  assert.match(src, /fun grantCommand/);

  const tests = kotlinTest('R2714SystemSettingsWriteTest.kt');
  for (const name of [
    'revertedSwitchStopsAfterOneWriteAndRecordsWhy',
    'silentFailureRetriesAtMostThreeTimesWithBackoff',
    'backoffIsTenSecondsDoublingAndCappedAtFiveMinutes',
    'borrowedPermissionIsAlwaysRevoked',
    'rebindFailureRestoresTheOriginalList',
    'execCommandsCarryTheirOwnExitCodeMarker',
  ]) {
    assert.match(tests, new RegExp(name));
  }
});

test('高亮跳转 / 读厂商 ROM 字符串 / 检测改推送 / 配对码', () => {
  const intents = kotlin('SettingsIntentPlan.kt');
  assert.match(intents, /:settings:fragment_args_key/);
  assert.match(intents, /:settings:show_fragment_args/);
  assert.match(intents, /"enable_adb"/);
  assert.match(intents, /"toggle_adb_wireless"/);
  assert.match(intents, /android\.settings\.DEVICE_INFO_SETTINGS/);
  assert.match(intents, /android\.settings\.APPLICATION_DEVELOPMENT_SETTINGS/);
  assert.match(intents, /android\.settings\.ACCESSIBILITY_SETTINGS/);
  assert.match(intents, /android\.settings\.WIFI_SETTINGS/);
  assert.match(intents, /android\.settings\.APPLICATION_DETAILS_SETTINGS/);
  assert.match(intents, /android\.settings\.SETTINGS/);
  // 包名钉住防劫持（app 侧胶水）
  const glue = readFromTests('../android/app/src/main/java/com/dshpocket/agent/VendorSetupGlue.kt');
  assert.match(glue, /setPackage\(settingsPackage\)/);
  assert.match(glue, /MATCH_SYSTEM_ONLY/);
  assert.match(glue, /MATCH_DEFAULT_ONLY/);

  const rom = kotlin('VendorRomStrings.kt');
  for (const name of [
    'development_settings_title',
    'enable_adb',
    'adb_wireless_settings',
    'wireless_debugging_main_switch_title',
    'adb_pair_method_code_title',
    'build_number',
    'about_settings',
    'my_device_info',
    'device_info_settings',
  ]) {
    assert.ok(rom.includes(name), `必须取的资源名：${name}`);
  }
  assert.match(rom, /getIdentifier/);

  const probe = kotlin('SetupStateProbe.kt');
  assert.match(probe, /enabled_accessibility_services/);
  assert.match(probe, /development_settings_enabled/);
  assert.match(probe, /adb_wifi_enabled/);
  assert.match(probe, /adb_enabled/);
  assert.match(probe, /ENABLED_NOT_RUNNING/);
  assert.match(probe, /android:access_restricted_settings/);
  assert.match(probe, /APP_OPS_MODE_ALLOWED/);
  // 检测改推送：只有真的变了才推
  assert.match(probe, /fun changed/);
  assert.match(glue, /registerContentObserver/);

  const pairing = kotlin('PairingCode.kt');
  assert.match(pairing, /\\d\{6\}/);
  assert.match(pairing, /singleOrNull/);
  assert.match(pairing, /\\d\{1,3\}/);
  assert.match(pairing, /\\d\{1,5\}/);
});

test('外部参考项目名 0 出现', () => {
  const files = [
    'src/core/settingsLayout.ts',
    'src/core/settingsStrings.ts',
    'src/core/settingsPages.ts',
    'src/core/settingsFocus.ts',
    'src/core/settingsHome.ts',
    'src/core/settingsSearch.ts',
    'src/core/settingsDanger.ts',
    'src/core/settingsPreflight.ts',
    'src/core/vendorSetupCopy.ts',
    'src/core/vendorSetupGuide.ts',
    'src/components/SettingsRows.tsx',
    'src/screens/AgentSettingsScreen.tsx',
    'tests/agent-r2714-settings-layout-vendor-setup-spec.mjs',
  ];
  const kotlinFiles = [
    'VendorSetupProfile.kt',
    'AssistedVendorSetup.kt',
    'AssistedSetupModel.kt',
    'AssistedSetupRunner.kt',
    'SettingsIntentPlan.kt',
    'SystemSettingsAutoWrite.kt',
    'SetupStateProbe.kt',
    'PairingCode.kt',
    'VendorRomStrings.kt',
    'VendorSetupBoundaries.kt',
  ];
  for (const rel of files) {
    assert.ok(!containsExternalReference(read(rel)), `${rel} 不得出现外部参考项目名`);
  }
  for (const rel of kotlinFiles) {
    assert.ok(!containsExternalReference(kotlin(rel)), `${rel} 不得出现外部参考项目名`);
  }
  assert.ok(
    !containsExternalReference(readFromTests('../android/app/src/main/java/com/dshpocket/agent/VendorSetupGlue.kt')),
  );
});
