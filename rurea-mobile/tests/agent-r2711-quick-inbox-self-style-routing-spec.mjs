import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { componentHarness, loadSource } from './support/component-harness.mjs';

const root = path.resolve(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const settle = () => new Promise((resolve) => setImmediate(resolve));

function peopleModules(bridge) {
  return {
    'react-native': {
      NativeModules: { OutpostAgent: bridge },
      Platform: { OS: 'android', select: (values) => values.android },
      ScrollView: 'ScrollView',
      Switch: 'Switch',
      Text: 'Text',
      View: 'View',
      StyleSheet: { create: (styles) => styles, hairlineWidth: 1 },
    },
    '../components/MotionPressable': { MotionPressable: 'Button' },
    '../components/RureaDialog': { useDialog: () => () => {} },
    'react-native-safe-area-context': {
      useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
    },
    '../nav/NavHost': {
      useNav: () => ({ canGoBack: true, pop: () => {}, push: () => {} }),
    },
  };
}

test('people snapshot stays backward compatible and reads global and per-person style summaries', () => {
  const client = loadSource('core/peopleContext.ts', {
    'react-native': { NativeModules: {}, Platform: { OS: 'android' } },
  });
  const oldSnapshot = client.normalizePeopleState(JSON.stringify({
    autoRecordFacts: false,
    people: [{ id: 'p1', displayName: '妈妈', relationship: '家人', toneNote: '自然', recentFacts: [] }],
  }));
  assert.equal(oldSnapshot.selfStyleProfile, '');
  assert.equal(oldSnapshot.autoRecordFacts, false);
  assert.equal(oldSnapshot.people[0].styleSummary, '');

  const current = client.normalizePeopleState({
    selfStyleProfile: '短句，少用感叹号，按场景切换语气',
    people: [{
      id: 'p1', displayName: '妈妈', relationship: '家人', toneNote: '自然',
      styleSummary: '叫亲近称呼，语气温和', recentFacts: [],
    }],
  });
  assert.equal(current.selfStyleProfile, '短句，少用感叹号，按场景切换语气');
  assert.equal(current.people[0].styleSummary, '叫亲近称呼，语气温和');
});

test('self style client saves trimmed text and fails clearly when an old native bridge is absent', async () => {
  let saved = null;
  const withBridge = loadSource('core/peopleContext.ts', {
    'react-native': {
      Platform: { OS: 'android' },
      NativeModules: {
        OutpostAgent: {
          setSelfStyleProfile: async (profile) => {
            saved = profile;
            return JSON.stringify({ selfStyleProfile: profile, people: [] });
          },
        },
      },
    },
  });
  const next = await withBridge.peopleContextClient.setSelfStyleProfile('  简短自然  ');
  assert.equal(saved, '简短自然');
  assert.equal(next.selfStyleProfile, '简短自然');

  const withoutBridge = loadSource('core/peopleContext.ts', {
    'react-native': { Platform: { OS: 'android' }, NativeModules: {} },
  });
  await assert.rejects(
    withoutBridge.peopleContextClient.setSelfStyleProfile('简短'),
    /当前版本暂不支持编辑我的回话风格/,
  );
});

test('people screen shows a gentle empty style hint, then edits and clears the saved profile', async () => {
  let state = {
    autoRecordFacts: true,
    selfStyleProfile: '',
    presets: ['家人', '朋友', '同事', '领导', '伴侣', '客户'],
    maxRecentFacts: 6,
    people: [],
  };
  const writes = [];
  const bridge = {
    getPeopleContext: async () => JSON.stringify(state),
    setSelfStyleProfile: async (profile) => {
      writes.push(profile);
      state = { ...state, selfStyleProfile: profile };
      return JSON.stringify(state);
    },
  };
  const screen = componentHarness(
    'screens/PeopleContextScreen.tsx',
    'PeopleContextScreen',
    { active: true },
    peopleModules(bridge),
  );
  screen.effects.forEach((effect) => effect());
  await settle();
  screen.render();
  assert.match(screen.text(), /我的回话风格/);
  assert.match(screen.text(), /自动从你的真实回复里安静学习，无需手动填表/);
  assert.doesNotMatch(screen.text(), /工程摘要|撤销/);

  screen.button('查看或编辑我的回话风格').props.onPress();
  screen.render();
  const editor = screen.button('我的回话风格内容');
  assert.ok(editor);
  assert.equal(editor.props.maxLength, 400);
  editor.props.onChangeText('  短句，熟人自然，工作清晰  ');
  screen.render();
  screen.button('保存我的回话风格').props.onPress();
  await settle();
  screen.render();
  assert.deepEqual(writes, ['短句，熟人自然，工作清晰']);
  assert.match(screen.text(), /短句，熟人自然，工作清晰/);

  screen.button('查看或编辑我的回话风格').props.onPress();
  screen.render();
  screen.button('清空我的回话风格').props.onPress();
  await settle();
  screen.render();
  assert.deepEqual(writes, ['短句，熟人自然，工作清晰', '']);
  assert.match(screen.text(), /安静学习/);
});

const drawerController = {
  progress: { interpolate: () => 0 },
  drawerWidth: 320,
  interactive: true,
  openPanHandlers: {},
  closePanHandlers: {},
};
const drawerBaseProps = {
  open: true,
  controller: drawerController,
  activeSessionId: 'human',
  sessionControlsLocked: false,
  sessionBusy: false,
  downgradeBlocked: false,
  renamingSessionId: null,
  renameTitle: '',
  running: false,
  configured: true,
  modelLabel: 'model',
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
};
const drawerModules = {
  'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 24, bottom: 16 }) },
  './RureaLiveAvatar': { RureaLiveAvatar: 'RureaLiveAvatar' },
  '../core/useBrand': { useDisplayName: () => 'Rurea' },
  '../design/motion': { MOTION: { reducedFade: 120 }, useMotionPreference: () => true },
};
const humanSession = {
  id: 'human', title: '人工对话', messageCount: 2, preview: '', createdAt: 1, updatedAt: 2,
};

test('quick inbox stays hidden without entries and never leaks into human session groups', () => {
  const sessions = [
    humanSession,
    {
      ...humanSession,
      id: 'system-quick-inbox', title: '随手收集箱', messageCount: 0,
      systemInbox: true, excludeFromMemory: true,
    },
  ];
  const drawer = componentHarness('components/AgentSidebarDrawer.tsx', 'AgentSidebarDrawer', {
    ...drawerBaseProps, sessions,
  }, drawerModules);
  assert.equal(drawer.button('打开随手收集箱'), undefined);
  assert.equal(drawer.button('会话操作 system-quick-inbox'), undefined);
  assert.ok(drawer.button('切换到会话 人工对话'));
});

test('quick inbox with entries gets one quiet entry and opens the same isolated session for follow-up chat', () => {
  const selected = [];
  const sessions = [
    humanSession,
    {
      ...humanSession,
      id: 'system-quick-inbox', title: '随手收集箱', messageCount: 3,
      systemInbox: true, excludeFromMemory: true,
    },
  ];
  const drawer = componentHarness('components/AgentSidebarDrawer.tsx', 'AgentSidebarDrawer', {
    ...drawerBaseProps,
    sessions,
    onSelect: (id) => selected.push(id),
  }, drawerModules);
  assert.equal(drawer.nodes().filter((node) => node.props.accessibilityLabel === '打开随手收集箱').length, 1);
  assert.match(drawer.text(), /3 条收集 · 点开继续聊/);
  assert.equal(drawer.button('会话操作 system-quick-inbox'), undefined);
  drawer.button('打开随手收集箱').props.onPress();
  assert.deepEqual(selected, ['system-quick-inbox']);
});

test('front-end contracts keep fixed inbox identity, memory exclusion types, and the style bridge explicit', () => {
  const sidebar = read('src/components/AgentSidebarDrawer.tsx');
  assert.match(sidebar, /QUICK_INBOX_SESSION_ID = 'system-quick-inbox'/);
  assert.match(sidebar, /item\.systemInbox === true && item\.messageCount > 0/);
  assert.match(sidebar, /!item\.systemInbox && isActiveRunPhase/);
  assert.match(sidebar, /随手收集箱/);

  const agent = read('src/core/agent.ts');
  assert.match(agent, /systemInbox\?: boolean/);
  assert.match(agent, /excludeFromMemory\?: boolean/);
  const people = read('src/core/peopleContext.ts');
  assert.match(people, /selfStyleProfile: string/);
  assert.match(people, /styleSummary\?: string/);
  assert.match(people, /setSelfStyleProfile\?\(profile: string\)/);
  assert.match(read('src/screens/PeopleContextScreen.tsx'), /maxLength=\{400\}/);
});

test('native session summary carries the fixed inbox identity and memory exclusion', () => {
  const store = read('android/app/src/main/java/com/dshpocket/agent/AgentThreadStore.kt');
  const collector = read('android/agent-core/src/main/kotlin/com/dshpocket/agent/core/ResearchCollector.kt');
  assert.match(collector, /INBOX_SESSION_ID = "system-quick-inbox"/);
  assert.match(store, /ResearchCollector\.floatingMessage\(card, sourceLabel, requestId\)/);
  assert.match(store, /QUICK_INBOX_TITLE = "随手收集箱"/);
  assert.match(store, /systemInbox = true, excludeFromMemory = true/);
  assert.match(store, /.put\("systemInbox", session\.systemInbox\)/);
  assert.match(store, /.put\("excludeFromMemory", session\.excludeFromMemory\)/);

  const service = read('android/app/src/main/java/com/dshpocket/agent/FloatingQuickCardService.kt');
  assert.match(service, /screens\.takeLast\(3\)/);
  assert.match(service, /sessionId = null/);
});

test('native routes, self style bridge and overlay contracts are connected end to end', () => {
  const runtime = read('android/app/src/main/java/com/dshpocket/agent/AgentRuntime.kt');
  assert.match(runtime, /SystemAssistantBridge\.vendor\(app\)\?\.verified == true/);
  assert.match(runtime, /routingPromptBlock\(/);
  assert.match(runtime, /refineSelfStyle\(background\)/);
  assert.match(read('android/app/src/main/java/com/dshpocket/agent/AgentModule.kt'), /fun setSelfStyleProfile\(profile: String, promise: Promise\)/);
  const capsule = read('android/app/src/main/java/com/dshpocket/agent/FloatingCapsuleController.kt');
  assert.match(capsule, /"总结要点" -> openQuickCard/);
  assert.match(capsule, /"提炼待办" -> openQuickCard/);
  const reply = read('android/app/src/main/java/com/dshpocket/agent/FloatingReplyOverlay.kt');
  assert.match(reply, /按临时关系重拟/);
  assert.match(reply, /管理风格与常聊对象/);
  assert.match(reply, /recordStyleObservation/);
});

test('quick card overlay closes on an outside touch and revalidates the reminder window', () => {
  const overlay = read('android/app/src/main/java/com/dshpocket/agent/FloatingQuickCardOverlay.kt');
  // FLAG_WATCH_OUTSIDE_TOUCH 必须真的被消费，否则悬浮层只能靠按钮收起。
  assert.match(overlay, /FLAG_WATCH_OUTSIDE_TOUCH/);
  assert.match(overlay, /override fun dispatchTouchEvent\(event: MotionEvent\): Boolean/);
  assert.match(overlay, /event\.actionMasked == MotionEvent\.ACTION_OUTSIDE && isShowing/);
  assert.match(overlay, /dismiss\(\)\s*\n\s*return true/);
  assert.match(overlay, /import android\.view\.MotionEvent/);

  // 设提醒的时间边界在 UI 侧再拦一次，不只依赖模型输出解析层。
  assert.match(overlay, /takeIf \{ it in MIN_REMINDER_SECONDS\.\.MAX_REMINDER_SECONDS \}/);
  assert.match(overlay, /const val MIN_REMINDER_SECONDS = 5L/);
  assert.match(overlay, /const val MAX_REMINDER_SECONDS = 7L \* 24L \* 3600L/);
  assert.match(overlay, /runCatching \{ reminders\.schedule\(/);

  const policy = read('android/agent-core/src/main/kotlin/com/dshpocket/agent/core/LocalAssistantPolicy.kt');
  assert.match(policy, /const val MIN_DELAY_SECONDS = 5L/);
  assert.match(policy, /const val MAX_DELAY_SECONDS = 7L \* 24L \* 3600L/);
});

test('auto mounted system assistant never overrides a pack the user turned off', () => {
  const store = read('android/app/src/main/java/com/dshpocket/agent/ToolPackStore.kt');
  assert.match(store, /val auto = enabled && state\.mode\(ToolPacks\.SYSTEM_ASSISTANT\) != "off"/);
  const packs = read('android/agent-core/src/main/kotlin/com/dshpocket/agent/core/ToolPacks.kt');
  assert.match(packs, /state\.mode\(ToolPacks\.SYSTEM_ASSISTANT\) == "catalog" && ToolPacks\.SYSTEM_ASSISTANT in state\.mounted/);
});
