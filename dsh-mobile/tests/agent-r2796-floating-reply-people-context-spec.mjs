import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { componentHarness, loadSource } from './support/component-harness.mjs';

const peopleContext = loadSource('core/peopleContext.ts', {
  'react-native': { NativeModules: {}, Platform: { OS: 'android' } },
});

const root = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

// 交付 1：独立轻量后台拟回复通道（绝不写入主会话、绝不共享 Prompt Cache、异常保留素材）
test('1. FloatingCapsuleController routes 帮我拟回复 to stateless FloatingReplyService instead of AgentService.launchCloud', () => {
  const controller = read('android/app/src/main/java/com/dshpocket/agent/FloatingCapsuleController.kt');
  assert.match(controller, /"帮我拟回复" -> openFloatingReply\(\)/);
  assert.match(controller, /"总结要点" -> openQuickCard/);
  assert.match(controller, /"提炼待办" -> openQuickCard/);
  assert.match(controller, /private val replyService = FloatingReplyService\(service\)/);
  assert.match(controller, /private val replyOverlay = FloatingReplyOverlay\(/);

  const replyService = read('android/app/src/main/java/com/dshpocket/agent/FloatingReplyService.kt');
  const replyServiceCode = replyService.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  assert.doesNotMatch(replyServiceCode, /AgentService|launchCloud|AgentThreadStore|FileRunStore/);
  assert.match(replyService, /settings\.modelConfig\(\)/);
  assert.match(replyService, /CloudModelClient\(lightConfig,\s*transport,\s*sessionId = null\)/);
  assert.match(replyService, /FloatingReplyPrompt\.buildRequest\(/);
  assert.match(replyService, /FloatingReplyPrompt\.parse\(/);
});

// 交付 2：原位 3 选 1 悬浮回复卡（暖白/暗夜双主题 + 双品牌强调色 + CapsuleOptics + 顶部对象胶囊 + 换一批/收起）
test('2. FloatingReplyOverlay renders in-place 3-reply cards with contact capsule, relationship picker, and brand-aware theme', () => {
  const overlay = read('android/app/src/main/java/com/dshpocket/agent/FloatingReplyOverlay.kt');
  assert.match(overlay, /正在构思 3 条回复…/);
  assert.match(overlay, /当前：\$\{person\.displayName\}/);
  assert.match(overlay, /识别到：\$detected · 使用我的回话风格 ▾/);
  assert.match(overlay, /使用我的回话风格 · 选对象 ▾/);
  assert.match(overlay, /PeopleContextPolicy\.PRESET_RELATIONSHIPS/);
  assert.match(overlay, /换一批/);
  assert.match(overlay, /收起/);
  assert.match(overlay, /CapsuleOptics\.compute\(/);
  assert.match(overlay, /FLAG_WATCH_OUTSIDE_TOUCH/);
  assert.match(overlay, /MotionEvent\.ACTION_OUTSIDE/);

  // Brand-aware palette lives inside BrandLauncher and flows into AccessibilityOverlayUi
  const overlayUi = read('android/app/src/main/java/com/dshpocket/agent/AccessibilityOverlayUi.kt');
  assert.match(overlayUi, /BrandLauncher\.overlayPalette\(service, dark, light, defaultPalette\)/);
  const brandLauncher = read('android/app/src/main/java/com/dshpocket/agent/BrandLauncher.kt');
  assert.match(brandLauncher, /fun overlayPalette\(/);
});

// 交付 3：点选直填当前输入框 + 剪贴板兜底 + 绝对安全铁律（禁填密码/支付/禁用名单/自身UI，永不自动点发送）
test('3. OutpostAccessibilityService enforces clipboard fallback, safe ACTION_SET_TEXT, and never auto-clicks Send', () => {
  const a11y = read('android/app/src/main/java/com/dshpocket/agent/OutpostAccessibilityService.kt');
  const fnStart = a11y.indexOf('internal fun fillChatReplySafely(');
  const fnEnd = a11y.indexOf('private fun customInputFallback(', fnStart);
  assert.ok(fnStart > 0 && fnEnd > fnStart, 'fillChatReplySafely must exist');
  const fnBody = a11y.slice(fnStart, fnEnd);

  assert.match(fnBody, /check\(!SafeChatInputPolicy\.ALLOW_AUTO_SEND\)/);
  assert.match(fnBody, /ClipboardManager::class\.java/);
  assert.match(fnBody, /setPrimaryClip\(ClipData\.newPlainText\("rurea-reply", cleanText\)\)/);
  assert.match(fnBody, /SafeChatInputPolicy\.evaluateWindow\(/);
  assert.match(fnBody, /SafeChatInputPolicy\.selectSafeChatInput\(/);
  assert.match(fnBody, /targetNode\.isPassword/);
  assert.match(fnBody, /isPaymentTarget\(root, targetNode\)/);
  assert.match(fnBody, /performSetText\(targetNode, cleanText\)/);
  assert.doesNotMatch(fnBody, /ACTION_CLICK|ACTION_IME_ENTER|KEYCODE_ENTER|sendButton|发送/);

  const controller = read('android/app/src/main/java/com/dshpocket/agent/FloatingCapsuleController.kt');
  assert.match(controller, /已填入输入框（已同步复制）/);
  assert.match(controller, /已复制到剪贴板，粘贴即可发送/);

  const engine = read('android/agent-core/src/main/kotlin/com/dshpocket/agent/core/FloatingReplyEngine.kt');
  assert.match(engine, /const val ALLOW_AUTO_SEND = false/);
  const peopleCore = read('android/agent-core/src/main/kotlin/com/dshpocket/agent/core/PeopleContextStore.kt');
  assert.doesNotMatch(peopleCore, /Files\.(readString|writeString)\(/, 'Android ART compatibility: avoid Java 11 Files.readString/writeString');
});

// 交付 4：分人上下文关系记忆（按人隔离 + 加密备份接入 + Bridge + HIG 管理页）
test('4. PeopleContext is wired into LocalConfiguration backup, AgentModule bridge, RureaApp, AgentMemoryScreen, and AgentSettingsScreen', () => {
  const localCfg = read('android/app/src/main/java/com/dshpocket/agent/LocalConfiguration.kt');
  assert.match(localCfg, /\.put\("peopleContext",\s*JSONObject\(people\.exportJson\(\)\)\)/);
  assert.match(localCfg, /people\.validateBackupJson\(it\)/);
  assert.match(localCfg, /peopleBackup\?\.let\(people::restoreBackupJson\)/);

  const moduleKt = read('android/app/src/main/java/com/dshpocket/agent/AgentModule.kt');
  for (const method of [
    'fun getPeopleContext(',
    'fun savePersonContext(',
    'fun deletePersonContext(',
    'fun deletePersonFact(',
    'fun clearPersonFacts(',
    'fun setPeopleAutoRecord(',
  ]) {
    assert.ok(moduleKt.includes(method), `AgentModule must expose ${method}`);
  }

  assert.match(read('src/rurea/RureaApp.tsx'), /case 'PeopleContext':/);
  assert.match(read('src/screens/AgentMemoryScreen.tsx'), /nav\.push\('PeopleContext'\)/);
  // 设置首页入口改成注册表驱动：常聊对象这一行在 settingsHome 里，屏幕按注册表 push。
  assert.match(read('src/core/settingsHome.ts'), /screen: 'PeopleContext'/);
  assert.match(read('src/screens/AgentSettingsScreen.tsx'), /nav\.push\(row\.target\.screen, row\.target\.params\)/);

  // HIG compliance for PeopleContextScreen
  const screenSrc = read('src/screens/PeopleContextScreen.tsx');
  assert.match(screenSrc, /<Header\s+title="常聊对象"/);
  assert.doesNotMatch(screenSrc, /<Header\b[^>]*\bsubtitle=/);
  assert.match(screenSrc, /<OpticalCapsule[\s\S]*?height=\{34\}/);
  assert.match(screenSrc, /<Switch[\s\S]*?\{\.\.\.switchColors\(tv\.colors,\s*state\.autoRecordFacts\)\}/);
  assert.ok(screenSrc.includes('HIG_ACTION_ROW'));
  assert.ok(screenSrc.includes('HIG_GROUP_RADIUS'));
  assert.ok(screenSrc.includes('useDialog'));
  assert.doesNotMatch(screenSrc, /["'`]Rurea["'`]|>Rurea</);
});

test('5. peopleContext pure helpers parse aliases, validate drafts, and filter per-person records accurately', () => {
  assert.deepEqual(Array.from(peopleContext.parseAliasesInput('张经理，老张, 张经理、  阿张 ')), ['张经理', '老张', '阿张']);
  assert.equal(peopleContext.validatePersonDraft({ displayName: '   ', relationship: '', toneNote: '' }), '请填写对象名称');
  assert.equal(peopleContext.validatePersonDraft({ displayName: '张哥', relationship: '同事', toneNote: '简短干脆' }), null);

  const normalized = peopleContext.normalizePeopleState(
    JSON.stringify({
      autoRecordFacts: true,
      people: [
        { id: 'p1', displayName: '妈妈', aliases: ['老妈'], relationship: '家人', toneNote: '温柔', recentFacts: ['周末回家'], updatedAt: 2 },
        { id: 'p2', displayName: '张哥', aliases: [], relationship: '同事', toneNote: '干脆', recentFacts: ['周五评审'], updatedAt: 1 },
      ],
    }),
  );
  assert.equal(normalized.people.length, 2);
  assert.equal(peopleContext.filterPeopleContext(normalized.people, '评审').length, 1);
  assert.equal(peopleContext.filterPeopleContext(normalized.people, '老妈')[0].id, 'p1');
  assert.equal(peopleContext.formatPersonMeta(normalized.people[0]), '家人 · 1 条前情');
});

test('6. PeopleContextScreen renders saved contacts, toggles auto-record switch, and deletes individual facts cleanly', async () => {
  let state = {
    autoRecordFacts: true,
    presets: ['家人', '朋友', '同事', '领导', '伴侣', '客户'],
    maxRecentFacts: 6,
    people: [
      {
        id: 'p-mom',
        displayName: '妈妈',
        aliases: [],
        relationship: '家人',
        toneNote: '温柔耐心',
        recentFacts: ['周日回家吃饺子'],
        updatedAt: 1000,
      },
    ],
  };
  let savedAutoRecord = null;
  let deletedFactArgs = null;

  const bridge = {
    getPeopleContext: async () => JSON.stringify(state),
    setPeopleAutoRecord: async (enabled) => {
      savedAutoRecord = enabled;
      state = { ...state, autoRecordFacts: enabled };
      return JSON.stringify(state);
    },
    deletePersonFact: async (id, index) => {
      deletedFactArgs = [id, index];
      state = {
        ...state,
        people: state.people.map((p) =>
          p.id === id ? { ...p, recentFacts: p.recentFacts.filter((_, i) => i !== index) } : p,
        ),
      };
      return JSON.stringify(state);
    },
  };

  const screen = componentHarness('screens/PeopleContextScreen.tsx', 'PeopleContextScreen', { active: true }, {
    'react-native': {
      NativeModules: { OutpostAgent: bridge },
      Platform: { OS: 'android', select: (v) => v.android },
      ScrollView: 'ScrollView',
      Switch: 'Switch',
      Text: 'Text',
      View: 'View',
      StyleSheet: { create: (s) => s, hairlineWidth: 1 },
    },
    '../components/MotionPressable': { MotionPressable: 'Button' },
    './MotionPressable': { MotionPressable: 'Button' },
    '../components/RureaDialog': { useDialog: () => () => {} },
    'react-native-safe-area-context': {
      useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
    },
    '../nav/NavHost': {
      useNav: () => ({ canGoBack: true, pop: () => {}, push: () => {} }),
    },
  });

  screen.effects.forEach((fn) => fn());
  await new Promise((r) => setImmediate(r));
  screen.render();

  assert.match(screen.text(), /常聊对象/);
  assert.match(screen.text(), /妈妈/);
  assert.match(screen.text(), /周日回家吃饺子/);

  const toggle = screen.button('拟回复后自动记录前情');
  assert.ok(toggle);
  toggle.props.onValueChange(false);
  await new Promise((r) => setImmediate(r));
  assert.equal(savedAutoRecord, false);

  screen.render();
  const removeFactBtn = screen.button('删除前情：周日回家吃饺子');
  assert.ok(removeFactBtn);
  removeFactBtn.props.onPress();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(deletedFactArgs, ['p-mom', 0]);
});
