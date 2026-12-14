/**
 * Rurea R27.8.3 回归与契约测试 · 全站文字大减法、表单按钮右对齐、空会话叠卡折叠感与苹果 HIG 结构收敛：
 * 1. Apple HIG 五条组件结构铁律（higLayout.ts：Inset Grouped 16dp 留白/圆角、≥48dp 行高、58/33dp 文字左缘对齐分割线、
 *    13sp 卡片外组标题、同心圆角嵌套、右对齐操作栏）；
 * 2. 全站去多余副标题（侧边抽屉去模型名副标题、二级子页统一单行居中顶栏）；
 * 3. 空会话折叠单卡去「^ 上滑」改上下层叠背卡折叠感 + 默认收起态光学垂直居中（~45% 黄金中点）+
 *    1:1 水平左/右滑划掉当前建议卡（不删底层记忆、严格轴向锁、左屏边 ≤28dp 让位侧边抽屉、Reduce Motion）；
 * 4. 设置首页、记忆页与全站文字大减法 + 表单/卡片主按钮统一右对齐（次左主右）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  HIG_ACTION_ROW,
  HIG_DOT_ROW_DIVIDER_INSET,
  HIG_GROUP_RADIUS,
  HIG_ICON_ROW_DIVIDER_INSET,
  HIG_INSET_MARGIN,
  HIG_ROW_MIN_HEIGHT,
  HIG_ROW_TITLE_SIZE,
  HIG_ROW_VALUE_SIZE,
  HIG_SECTION_HEADER_SIZE,
  higConcentricRadius,
  higDividerInset,
} from '../src/design/higLayout.ts';
import {
  computeWelcomeOpticalTopPadding,
  computeWelcomeStackFoldState,
  isWelcomeCardDismissGesture,
  isWelcomeSwipeGesture,
  shouldDismissWelcomeCard,
  WELCOME_COLLAPSED_MIN_TOP_PX,
  WELCOME_OPTICAL_CENTER_RATIO,
  WELCOME_SIDEBAR_EDGE_YIELD_PX,
} from '../src/core/welcomeCardGesture.ts';
import { settingsGroups, settingsHealth } from '../src/core/settingsHealth.ts';
import { containsExternalReference } from './support/reference-check.mjs';
import { componentHarness, loadSource } from './support/component-harness.mjs';

const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8');
const physics = loadSource('core/gesturePhysics.ts');

const THREE_CARD_WELCOME_CACHE = {
  version: 2,
  isBuddy: false,
  personaTone: 'warm',
  greetings: {
    morning: '早上好，我是 Rurea',
    afternoon: '下午好，我是 Rurea',
    evening: '晚上好，我是 Rurea',
    night: '夜深了，我是 Rurea',
  },
  subtitle: '',
  hasMemory: true,
  collapsedTitle: '聊聊「周末京都行程」',
  collapsedPreview: '围绕清水寺与岚山两日慢游路线，接着理成要点？',
  rotation: 0,
  generatedAt: 1733600000000,
  cards: [
    {
      id: 'c1',
      icon: '❖',
      badge: '手头进展',
      title: '聊聊「周末京都行程」',
      reason: '围绕清水寺与岚山两日慢游路线，接着理成要点？',
      ctaLabel: '立刻开聊',
      prompt: '聊聊周末京都行程并整理要点。',
      sourceTopic: '手头进展',
    },
    {
      id: 'c2',
      icon: '✦',
      badge: '习惯偏好',
      title: '顺手安排「手冲咖啡豆」',
      reason: '按浅烘耶加雪菲的偏好挑一份本周推荐清单。',
      ctaLabel: '按习惯安排',
      prompt: '按浅烘耶加雪菲的偏好挑一份本周推荐清单。',
      sourceTopic: '习惯偏好',
    },
    {
      id: 'c3',
      icon: '✧',
      badge: '日常',
      title: '核对「本周阅读摘录」',
      reason: '把最近收藏的三篇文章汇成一页简明笔记。',
      ctaLabel: '开始整理',
      prompt: '把最近收藏的三篇文章汇成一页简明笔记。',
      sourceTopic: '日常',
    },
  ],
};

function flattenStyle(style) {
  if (!style) return {};
  if (Array.isArray(style)) return Object.assign({}, ...style.map(flattenStyle));
  return typeof style === 'object' ? style : {};
}

test('Apple HIG layout primitives enforce Inset Grouped geometry, aligned dividers, concentric radii, and right-aligned actions', () => {
  assert.equal(HIG_INSET_MARGIN, 16);
  assert.equal(HIG_GROUP_RADIUS, 16);
  assert.ok(HIG_ROW_MIN_HEIGHT >= 44 && HIG_ROW_MIN_HEIGHT <= 48);
  assert.ok(HIG_ROW_TITLE_SIZE >= 16 && HIG_ROW_TITLE_SIZE <= 17);
  assert.ok(HIG_ROW_VALUE_SIZE >= 14 && HIG_ROW_VALUE_SIZE <= 15);
  assert.equal(HIG_SECTION_HEADER_SIZE, 13);

  assert.equal(HIG_ICON_ROW_DIVIDER_INSET, 58);
  assert.equal(HIG_DOT_ROW_DIVIDER_INSET, 33);
  assert.equal(higDividerInset({ paddingLeft: 16, leadingWidth: 0 }), 16);
  assert.equal(higDividerInset({ paddingLeft: 16, leadingWidth: 30, gap: 12 }), 58);

  assert.equal(higConcentricRadius(16, 4), 12);
  assert.equal(higConcentricRadius(16, 6), 10);
  assert.equal(higConcentricRadius(8, 20), 0);

  assert.equal(HIG_ACTION_ROW.flexDirection, 'row');
  assert.equal(HIG_ACTION_ROW.justifyContent, 'flex-end');
});

test('empty-session optical centering, upper/lower stack fold, and 1:1 horizontal card dismiss math honor strict axis lock & sidebar edge yield', () => {
  // 1. Optical vertical centering around 44%–46%
  assert.ok(WELCOME_OPTICAL_CENTER_RATIO >= 0.44 && WELCOME_OPTICAL_CENTER_RATIO <= 0.46);
  const topPad = computeWelcomeOpticalTopPadding(680, 260);
  const centerRatio = (topPad + 130) / 680;
  assert.ok(centerRatio >= 0.44 && centerRatio <= 0.46, `expected center ratio ~0.45, got ${centerRatio}`);
  // Compact viewport (e.g. keyboard open) clamps safely
  assert.equal(computeWelcomeOpticalTopPadding(260, 260), WELCOME_COLLAPSED_MIN_TOP_PX);

  // 2. Stacked deck peek cards fan smoothly apart on swipe-up and stay stationary under Reduce Motion
  const folded = computeWelcomeStackFoldState(0, false);
  assert.equal(folded.topOffsetY, 0);
  assert.equal(folded.bottom1OffsetY, 0);
  assert.equal(folded.bottom2OffsetY, 0);
  assert.ok(folded.topOpacity > 0.5 && folded.bottom1Opacity > 0.7 && folded.bottom2Opacity > 0.4);

  const mid = computeWelcomeStackFoldState(0.5, false);
  assert.ok(mid.topOffsetY < 0, 'top peek card must lift upward as stack fans out');
  assert.ok(mid.bottom1OffsetY > 0 && mid.bottom2OffsetY > mid.bottom1OffsetY, 'bottom peek cards must fan downward');
  assert.ok(mid.topScaleX > 1 && mid.bottom1ScaleX > 1);

  const reducedMid = computeWelcomeStackFoldState(0.5, true);
  assert.equal(reducedMid.topOffsetY, 0);
  assert.equal(reducedMid.bottom1OffsetY, 0);
  assert.equal(reducedMid.topScaleX, 1);

  // 3. Horizontal swipe-to-dismiss vs vertical expand/collapse strict axis lock & sidebar edge yield
  assert.equal(WELCOME_SIDEBAR_EDGE_YIELD_PX, 28);
  // Left screen edge right-swipe MUST yield to sidebar drawer
  assert.equal(isWelcomeCardDismissGesture({ startX: 18, dx: 40, dy: 2 }), false);
  assert.equal(isWelcomeCardDismissGesture({ startX: 28, dx: 30, dy: 0 }), false);
  // Away from left edge: both right-swipe and left-swipe claim horizontal dismiss
  assert.equal(isWelcomeCardDismissGesture({ startX: 120, dx: 24, dy: 4 }), true);
  assert.equal(isWelcomeCardDismissGesture({ startX: 120, dx: -24, dy: 4 }), true);
  // Left-swipe even near left edge still dismisses (sidebar only opens on right-swipe)
  assert.equal(isWelcomeCardDismissGesture({ startX: 20, dx: -24, dy: 2 }), true);
  // Vertical gesture NEVER claims horizontal dismiss, and horizontal NEVER claims vertical swipe
  assert.equal(isWelcomeCardDismissGesture({ startX: 160, dx: 10, dy: -36 }), false);
  assert.equal(isWelcomeSwipeGesture({ dx: 10, dy: -36, expanded: false, innerScrollY: 0 }), true);
  assert.equal(isWelcomeSwipeGesture({ dx: 40, dy: -10, expanded: false, innerScrollY: 0 }), false);

  // 4. Release thresholds (~32% card width or same-direction flick)
  assert.equal(shouldDismissWelcomeCard(-120, -0.1, 340), true);
  assert.equal(shouldDismissWelcomeCard(120, 0.1, 340), true);
  assert.equal(shouldDismissWelcomeCard(60, 0.1, 340), false);
  assert.equal(shouldDismissWelcomeCard(-32, -0.7, 340), true);
  // Opposite-direction flick-back cancels dismiss
  assert.equal(shouldDismissWelcomeCard(50, -0.8, 340), false);
});

test('AgentWelcomeCanvas removes ^ 上滑 badge, renders upper/lower stacked fold layers, optically centers, and supports swipe-dismiss backfill without deleting memory', () => {
  const h = componentHarness('components/AgentWelcomeCanvas.tsx', 'AgentWelcomeCanvas', {
    configured: true,
    welcomeCache: THREE_CARD_WELCOME_CACHE,
    viewportHeight: 680,
    sessionKey: 'sess-1',
    onSelectPrompt: () => {},
    onSendSuggestion: () => {},
  });

  // 1. No ^ 上滑 text badge; upper & lower stacked peek layers present
  const collapsedText = h.text();
  assert.doesNotMatch(collapsedText, /上滑|⌃/);
  assert.ok(collapsedText.includes('聊聊「周末京都行程」'));
  assert.ok(h.nodes().some((n) => n.props?.testID === 'welcome-stack-peek-top'), 'top stacked peek card must render');
  assert.ok(h.nodes().some((n) => n.props?.testID === 'welcome-stack-peek-bottom-1'), 'bottom-1 stacked peek card must render');
  assert.ok(h.nodes().some((n) => n.props?.testID === 'welcome-stack-peek-bottom-2'), 'bottom-2 stacked peek card must render for 3 cards');

  // 2. Optical vertical centering top padding applied on wrap
  const rootWrap = h.nodes().find((n) => n.type === 'Animated.View' && flattenStyle(n.props?.style).paddingHorizontal === HIG_INSET_MARGIN);
  assert.ok(rootWrap, 'welcome root wrapper must use HIG 16dp horizontal inset');
  const expectedTop = computeWelcomeOpticalTopPadding(680, 272);
  assert.equal(flattenStyle(rootWrap.props.style).paddingTop, expectedTop);

  // 3. Swipe/dismiss first card -> card 2 smoothly backfills as collapsed top card
  const card1 = h.nodes().find((n) => n.props?.testID === 'welcome-card-c1');
  assert.ok(card1, 'card c1 swipeable wrapper must exist');
  card1.props.onAccessibilityAction({ nativeEvent: { actionName: 'dismiss' } });
  h.render();
  const afterFirstText = h.text();
  assert.ok(!afterFirstText.includes('周末京都行程'), 'dismissed card c1 must disappear');
  assert.ok(afterFirstText.includes('手冲咖啡豆'), 'card c2 must immediately backfill collapsed slot');
  assert.ok(h.nodes().some((n) => n.props?.testID === 'welcome-stack-peek-top'));
  assert.ok(!h.nodes().some((n) => n.props?.testID === 'welcome-stack-peek-bottom-2'), '2 remaining cards show top + bottom-1 stack');

  // 4. Dismiss remaining 2 cards -> R27.18 起统一推荐区回落固定任务兜底（不再留白），且保持默认收起
  h.nodes().find((n) => n.props?.testID === 'welcome-card-c2').props.onAccessibilityAction({ nativeEvent: { actionName: 'dismiss' } });
  h.render();
  h.nodes().find((n) => n.props?.testID === 'welcome-card-c3').props.onAccessibilityAction({ nativeEvent: { actionName: 'dismiss' } });
  h.render();
  const emptyAfterDismiss = h.text();
  assert.match(emptyAfterDismiss, /我是 Rurea/);
  assert.doesNotMatch(emptyAfterDismiss, /周末京都行程|手冲咖啡豆|本周阅读摘录|试着这样安排任务/);
  assert.ok(h.button('展开推荐任务'), 'fixed-task entry must take over instead of leaving a blank region');
  assert.equal(h.button('尝试任务：收集小红书攻略'), undefined, 'fallback must stay collapsed by default');
  assert.equal(h.find((n) => n.props?.testID === 'welcome-recommend-caption')?.children[0], '试试这些 · 4');
});

test('AgentSidebarDrawer removes model subtitle under brand name in top-left header', () => {
  const fakeProgress = { interpolate: (cfg) => cfg };
  const h = componentHarness(
    'components/AgentSidebarDrawer.tsx',
    'AgentSidebarDrawer',
    {
      open: true,
      controller: {
        progress: fakeProgress,
        drawerWidth: 320,
        interactive: true,
        openPanHandlers: {},
        closePanHandlers: {},
      },
      sessions: [{ id: 's1', title: '日常对话', messageCount: 2, updatedAt: Date.now(), runPhase: 'completed' }],
      activeSessionId: 's1',
      sessionControlsLocked: false,
      sessionBusy: false,
      downgradeBlocked: false,
      renamingSessionId: null,
      renameTitle: '',
      running: false,
      configured: true,
      modelLabel: 'gpt-5',
      onClose: () => {},
      onBuddy: () => {},
      onChatHit: () => {},
      onCreate: () => {},
      onSelect: () => {},
      onBeginRename: () => {},
      onRenameTitleChange: () => {},
      onCommitRename: () => {},
      onCancelRename: () => {},
      onDelete: () => {},
      onOpenMiniApps: () => {},
      onOpenBrowser: () => {},
      onOpenFiles: () => {},
      onOpenReminders: () => {},
      onOpenSettings: () => {},
    },
    {
      'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 24, bottom: 16 }) },
      './RureaLiveAvatar': { RureaLiveAvatar: 'RureaLiveAvatar' },
      '../core/useBrand': { useDisplayName: () => 'Rurea' },
      '../core/gesturePhysics': physics,
      '../design/motion': { MOTION: { reducedFade: 120 }, useMotionPreference: () => false },
    },
  );
  const text = h.text();
  assert.ok(text.includes('Rurea'));
  assert.ok(!text.includes('gpt-5'), 'drawer header must not render redundant model subtitle below brand name');
  assert.doesNotMatch(read('src/components/AgentSidebarDrawer.tsx'), /drawerBrandModel/);
});

test('Settings home, LocalConfigurationPanel, and settingsHealth enforce copy slimming and Apple HIG Inset Grouped structure', () => {
  // Clean group titles without technical brackets
  assert.equal(settingsGroups.persona[1], '人格');
  assert.equal(settingsGroups.model[1], '模型与搜索');
  assert.equal(settingsGroups.phone[1], '手机与副屏');
  assert.equal(settingsGroups.safety[1], '安全与审批');

  const health = settingsHealth(true, false, false, false);
  assert.deepEqual(health.items.map((i) => i.label), ['主模型', '无障碍开关', '后台副屏', '后台保活']);
  assert.doesNotMatch(health.items.map((i) => i.label).join(' '), /电池无限制|SOUL\.md/);

  const settingsSrc = read('src/screens/AgentSettingsScreen.tsx');
  // Single-line header on settings home (no brand subtitle)
  assert.match(settingsSrc, /<Header title="设置" \/>/);
  assert.doesNotMatch(settingsSrc, /<Header title="设置" subtitle=/);
  // R27.14：设置首页改成「搜索框 + 总状态卡 + 5 组 + 3 张独立卡」，
  // 旧的「手机准备」逐项清单不再画在首页；状态卡只显示第一个问题。
  assert.doesNotMatch(settingsSrc, /手机准备/);
  assert.doesNotMatch(settingsSrc, /查看手机准备情况|系统健康|healthSummaryPill|healthTag/);
  assert.match(settingsSrc, /SettingsStatusCard/);
  assert.match(settingsSrc, /HOME_GROUPS/);
  // Zero static filler descriptions on right side of settings rows
  assert.doesNotMatch(
    settingsSrc,
    /通话与离线包|按需加载|称呼与口吻|管理名单|版本与自检|提醒与计划|偏好与事实|已学能力|时间线与恢复|节点与工具|脚本与隔离|文件 · 技能 · 自测/,
  );
  // Inset Grouped text-aligned dividers
  assert.ok(settingsSrc.includes('HIG_ICON_ROW_DIVIDER_INSET'));
  assert.ok(settingsSrc.includes('HIG_DOT_ROW_DIVIDER_INSET'));

  // LocalConfigurationPanel: no duplicate [运行中] pill, concise pause hint, short 备份与迁移
  const localCfgSrc = read('src/components/LocalConfigurationPanel.tsx');
  assert.doesNotMatch(localCfgSrc, /运行中|集中检索、预览与清理|口令加密打包人格、记忆、技能、计划与小工具|本机加密备份与迁移/);
  assert.match(localCfgSrc, /暂停后台计划与悬浮胶囊/);
  assert.match(localCfgSrc, /备份与迁移/);
  assert.ok(localCfgSrc.includes('HIG_ACTION_ROW'));
});

test('AgentMemoryScreen enforces single-line header, removes manual badge / 4-line gray notice / prompt-budget jargon, and aligns actions right', () => {
  const memSrc = read('src/screens/AgentMemoryScreen.tsx');
  assert.match(memSrc, /<Header title="记忆" \/>/);
  assert.doesNotMatch(memSrc, /显式偏好与事实笔记|手动整理|提示词注入预算|注入顺序|只保存你主动写下的偏好/);
  assert.match(memSrc, /已用额度 \{budgetView\.usedChars\} \/ \{budgetView\.maxChars\} 字/);
  assert.ok(memSrc.includes('HIG_ACTION_ROW'));
  // Secondary (开启闲时整理) placed before primary (一键整理) inside right-aligned action row
  const reviewBody = memSrc.slice(memSrc.indexOf('记忆整理'));
  const idleIdx = reviewBody.indexOf('开启闲时整理');
  const tidyIdx = reviewBody.indexOf('一键整理');
  assert.ok(idleIdx > 0 && tidyIdx > idleIdx, 'secondary 开启闲时整理 must precede primary 一键整理');
  // Cancel edit placed before primary save button
  const cancelIdx = memSrc.indexOf('取消编辑');
  const saveIdx = memSrc.indexOf("'保存记忆'");
  assert.ok(cancelIdx > 0 && saveIdx > cancelIdx, 'secondary 取消编辑 must precede primary 保存记忆');
});

test('all secondary screens use single-line headers without subtitle bloat, forms align primary CTAs right, and zero external references exist', () => {
  const singleLineHeaderScreens = [
    'src/screens/AgentSettingsScreen.tsx',
    'src/screens/AgentMemoryScreen.tsx',
    'src/screens/ButlerMemoryScreen.tsx',
    'src/rurea/SpeechSettingsScreen.tsx',
    'src/screens/AgentSandboxScreen.tsx',
    'src/screens/AgentHistoryScreen.tsx',
    'src/screens/AgentNodesScreen.tsx',
    'src/screens/AgentWorkspaceScreen.tsx',
    'src/screens/BackgroundDisplayScreen.tsx',
    'src/screens/MiniAppsScreen.tsx',
    'src/screens/McpCallLogScreen.tsx',
    'src/screens/AgentDemoScreen.tsx',
    'src/screens/LocalProfileScreen.tsx',
    'src/screens/ButlerTasksScreen.tsx',
    'src/screens/TaskBoardScreen.tsx',
  ];
  for (const rel of singleLineHeaderScreens) {
    const src = read(rel);
    assert.doesNotMatch(src, /<Header\b[^>]*\bsubtitle=/, `${rel} must use clean single-line Header without subtitle`);
  }

  const rightAlignedForms = [
    'src/screens/AgentMemoryScreen.tsx',
    'src/screens/ButlerMemoryScreen.tsx',
    'src/screens/AgentSettingsScreen.tsx',
    'src/screens/AgentNodesScreen.tsx',
    'src/screens/AgentPlaybooksScreen.tsx',
    'src/screens/AgentSandboxScreen.tsx',
    'src/screens/QuickPassScreen.tsx',
    'src/components/LocalConfigurationPanel.tsx',
    'src/components/SoulPersonaEditor.tsx',
    'src/components/BrandSettingsPanel.tsx',
    'src/components/AgentScheduledTasksPanel.tsx',
    'src/components/BuddyPanel.tsx',
    'src/rurea/SpeechSettingsScreen.tsx',
  ];
  for (const rel of rightAlignedForms) {
    const src = read(rel);
    assert.ok(
      src.includes('HIG_ACTION_ROW') || src.includes("justifyContent: 'flex-end'"),
      `${rel} must right-align form/card action buttons`,
    );
  }

  // Zero Alert.alert and zero external reference identifiers across all R27.8.3 touched files
  const touched = [
    'src/design/higLayout.ts',
    'src/core/welcomeCardGesture.ts',
    'src/core/settingsHealth.ts',
    'src/components/ui.tsx',
    'src/components/AgentWelcomeCanvas.tsx',
    'src/components/AgentSidebarDrawer.tsx',
    'src/components/LocalConfigurationPanel.tsx',
    'src/components/SoulPersonaEditor.tsx',
    'src/components/BrandSettingsPanel.tsx',
    'src/components/ToolPackPanel.tsx',
    'src/components/AssistantSettings.tsx',
    'src/components/AppAccessPanel.tsx',
    'src/components/BuddyPanel.tsx',
    'src/components/AgentMemoryDraftCard.tsx',
    'src/components/AgentScheduledTasksPanel.tsx',
    ...singleLineHeaderScreens,
  ];
  for (const rel of touched) {
    const src = read(rel);
    assert.doesNotMatch(src, /Alert\.alert/, `${rel} must not use native Alert.alert`);
    assert.ok(!containsExternalReference(src), `${rel} must not reference external project names`);
  }
});
