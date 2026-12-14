/**
 * Rurea R27.8.1 回归与契约测试：
 * 1. 灵动岛级胶囊光学对齐引擎（capsuleOptics.ts）：覆盖 24/28/32/36/40/44dp × 5 种布局组合的
 *    同心端帽几何、非对称水平边距补偿、最小安全边距、视觉重心偏斜微偏移与 Android 垂直居中；
 * 2. 全站胶囊统一收口覆盖检查（RN 全站组件 + Android 原生悬浮胶囊）；
 * 3. 侧边抽屉极简瘦身重构（消除重复新建/记忆胶囊与三层标题、合并为「对话」单区、释放标题宽度、⋯/长按主题化菜单）；
 * 4. 全站去「记忆」显性露出（消息流无「存为记忆/转为记忆」，欢迎卡与首句指令 0 露出「基于记忆 / 基于我之前记下的 / 记忆建议」）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  computeCapsuleOptics,
  computeConcentricInset,
  computeConcentricInnerRadius,
  computeGlyphOpticalOffset,
  computeIconEndPadding,
  computeTextEndPadding,
  computeCapsuleGap,
} from '../src/rurea/capsuleOptics.ts';
import { containsExternalReference } from './support/reference-check.mjs';
import { componentHarness, loadSource } from './support/component-harness.mjs';

const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8');
const physics = loadSource('core/gesturePhysics.ts');

const TEST_HEIGHTS = [24, 28, 32, 36, 40, 44];
const TEST_KINDS = ['text-only', 'leading-icon', 'leading-circle', 'trailing-icon', 'both'];

test('capsuleOptics satisfies concentric end-cap geometry, asymmetric padding, min safety margins, and Android vertical centering across all heights and layouts', () => {
  for (const height of TEST_HEIGHTS) {
    const textOnly = computeCapsuleOptics({ height, kind: 'text-only' });
    const leadIcon = computeCapsuleOptics({ height, kind: 'leading-icon', leadingGlyph: '＋' });
    const leadCircle = computeCapsuleOptics({
      height,
      kind: 'leading-circle',
      leadingSize: Math.round(height * 0.65),
    });
    const trailIcon = computeCapsuleOptics({ height, kind: 'trailing-icon', trailingGlyph: '▸' });
    const both = computeCapsuleOptics({
      height,
      kind: 'both',
      leadingSlot: 'dot',
      leadingSize: 6,
      trailingSlot: 'icon',
      trailingGlyph: '›',
    });

    // 1. Text-only: symmetric and >= 10dp breathing room
    assert.equal(textOnly.paddingLeft, textOnly.paddingRight, `H=${height} text-only must be symmetric`);
    assert.equal(textOnly.paddingLeft, computeTextEndPadding(height));
    assert.ok(textOnly.paddingLeft >= 10, `H=${height} text-only padding >= 10dp`);

    // 2. Leading-icon: left tighter than right by 2–4dp, right keeps full text breathing padding
    assert.equal(leadIcon.paddingRight, textOnly.paddingRight);
    assert.equal(leadIcon.paddingLeft, computeIconEndPadding(height));
    const leadDiff = leadIcon.paddingRight - leadIcon.paddingLeft;
    assert.ok(leadDiff >= 2 && leadDiff <= 4, `H=${height} leading-icon diff=${leadDiff} must be 2..4dp`);
    assert.ok(leadIcon.paddingLeft >= 6, `H=${height} leading-icon min safety >= 6dp`);

    // 3. Leading-circle: exact concentric inset p = max(2, round((H - d) / 2)), r_in = max(0, R - p)
    const d = Math.round(height * 0.65);
    const expectedInset = computeConcentricInset(height, d);
    const expectedInnerR = computeConcentricInnerRadius(height, expectedInset);
    assert.equal(leadCircle.paddingLeft, expectedInset, `H=${height} concentric inset mismatch`);
    assert.equal(leadCircle.leadingInnerRadius, expectedInnerR, `H=${height} concentric inner radius mismatch`);
    assert.ok(leadCircle.paddingLeft >= 2, `H=${height} concentric inset >= 2dp`);
    assert.ok(leadCircle.paddingLeft < leadCircle.paddingRight, `H=${height} leading-circle left < right`);
    assert.equal(leadCircle.paddingRight, textOnly.paddingRight);

    // 4. Trailing-icon: left keeps full text breathing padding, right tighter by 2–4dp
    assert.equal(trailIcon.paddingLeft, textOnly.paddingLeft);
    assert.equal(trailIcon.paddingRight, computeIconEndPadding(height));
    const trailDiff = trailIcon.paddingLeft - trailIcon.paddingRight;
    assert.ok(trailDiff >= 2 && trailDiff <= 4, `H=${height} trailing-icon diff=${trailDiff} must be 2..4dp`);

    // 5. Both sides: each side resolved independently
    assert.equal(both.paddingLeft, computeIconEndPadding(height));
    assert.equal(both.paddingRight, computeIconEndPadding(height));

    // 6. Gap & Android vertical optical centering invariants across all 5 combinations
    for (const metrics of [textOnly, leadIcon, leadCircle, trailIcon, both]) {
      assert.equal(metrics.gap, computeCapsuleGap(height));
      assert.ok(metrics.gap >= 4 && metrics.gap <= 8, `H=${height} gap in 4..8dp`);
      assert.equal(metrics.textStyle.includeFontPadding, false);
      assert.equal(metrics.textStyle.textAlignVertical, 'center');
      assert.equal(metrics.containerStyle.alignItems, 'center');
      assert.equal(metrics.containerStyle.borderRadius, 999);
      assert.equal(metrics.containerStyle.minHeight, height);
    }
  }

  // Optical gravity micro-offsets for asymmetric glyphs
  assert.ok(computeGlyphOpticalOffset('▸').translateX > 0);
  assert.ok(computeGlyphOpticalOffset('›').translateX > 0);
  assert.ok(computeGlyphOpticalOffset('‹').translateX < 0);
  assert.ok(computeGlyphOpticalOffset('▾').translateY > 0);
  assert.ok(computeGlyphOpticalOffset('▴').translateY < 0);
  assert.ok(computeGlyphOpticalOffset('↑').translateY < 0);
  assert.deepEqual(computeGlyphOpticalOffset('A'), { translateX: 0, translateY: 0 });
  assert.equal(TEST_KINDS.length, 5);
});

test('capsule optics engine is uniformly applied across RN screens/components and Android native overlays', () => {
  const rnTargets = [
    'src/components/OpticalCapsule.tsx',
    'src/components/ui.tsx',
    'src/components/SlideSegmented.tsx',
    'src/components/ToolPackPanel.tsx',
    'src/components/BuddyFileLibrary.tsx',
    'src/components/ChatComposer.tsx',
    'src/components/AgentModelEffortSheet.tsx',
    'src/components/AgentButlerStyles.ts',
    'src/components/AgentSidebarDrawer.tsx',
    'src/components/AgentWelcomeCanvas.tsx',
    'src/rurea/CallBanner.tsx',
    'src/rurea/SpeechSettingsScreen.tsx',
    'src/screens/AgentSettingsScreen.tsx',
    'src/screens/AgentWorkspaceScreen.tsx',
  ];
  for (const rel of rnTargets) {
    const src = read(rel);
    assert.ok(
      src.includes('capsuleOptics') || src.includes('OpticalCapsule'),
      `${rel} must adopt capsuleOptics or OpticalCapsule`,
    );
  }

  const androidTargets = [
    'android/app/src/main/java/com/dshpocket/agent/AgentOverlayController.kt',
    'android/app/src/main/java/com/dshpocket/agent/FloatingCapsuleController.kt',
    'android/app/src/main/java/com/dshpocket/agent/AccessibilityOverlayUi.kt',
  ];
  for (const rel of androidTargets) {
    const src = read(rel);
    assert.ok(src.includes('CapsuleOptics'), `${rel} must adopt native CapsuleOptics`);
    assert.ok(src.includes('includeFontPadding = false'), `${rel} must disable Android font padding on capsule text`);
  }
});

test('AgentSidebarDrawer merges into clean single 对话 section, removes duplicate +/记忆 pills, and moves rename/delete into themed ⋯/long-press menu', () => {
  const calls = [];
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
      sessions: [
        { id: 'run-1', title: '正在整理每周复盘与项目路线图', messageCount: 6, updatedAt: Date.now(), runPhase: 'running' },
        { id: 'rec-1', title: '周末咖啡馆与出游行程规划', messageCount: 2, updatedAt: Date.now(), runPhase: 'completed' },
      ],
      activeSessionId: 'rec-1',
      sessionControlsLocked: false,
      sessionBusy: false,
      downgradeBlocked: false,
      renamingSessionId: null,
      renameTitle: '',
      running: false,
      configured: true,
      modelLabel: 'GPT-5',
      onClose: () => calls.push('close'),
      onBuddy: () => calls.push('buddy'),
      onChatHit: () => {},
      onCreate: () => calls.push('create'),
      onSelect: (id) => calls.push('select:' + id),
      onBeginRename: (s) => calls.push('rename:' + s.id),
      onRenameTitleChange: () => {},
      onCommitRename: () => {},
      onCancelRename: () => {},
      onDelete: (s) => calls.push('delete:' + s.id),
      onOpenMiniApps: () => calls.push('miniApps'),
      onOpenBrowser: () => calls.push('browser'),
      onOpenFiles: () => calls.push('files'),
      onOpenReminders: () => calls.push('reminders'),
      onOpenSettings: () => calls.push('settings'),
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
  assert.ok(text.includes('伙伴'));
  assert.ok(text.includes('对话'));
  assert.ok(text.includes('正在整理每周复盘与项目路线图'));
  assert.ok(text.includes('周末咖啡馆与出游行程规划'));

  // Streamlined drawer invariants: no 普通对话, no 最近聊天, no drawer 记忆 pill, no inline 改名/删除 buttons
  assert.ok(!text.includes('普通对话'), 'drawer must not render 普通对话 header');
  assert.ok(!text.includes('最近聊天'), 'drawer must not render 最近聊天 header');
  assert.ok(!text.includes('记忆'), 'drawer must not render 记忆 pill');
  assert.ok(!text.includes('改名'), 'session rows must not render inline 改名 button');
  assert.ok(!text.includes('删除'), 'session rows must not render inline 删除 button before menu opens');

  // Opening themed menu via ⋯ button reveals 重命名 and 删除会话
  h.button('会话操作 周末咖啡馆与出游行程规划').props.onPress();
  h.render();
  const menuText = h.text();
  assert.ok(menuText.includes('重命名'));
  assert.ok(menuText.includes('删除会话'));
  h.button('重命名会话 周末咖啡馆与出游行程规划').props.onPress();
  h.render();
  assert.ok(calls.includes('rename:rec-1'));

  // Opening themed menu via long-press on row also works
  h.button('切换到会话 正在整理每周复盘与项目路线图').props.onLongPress();
  h.render();
  assert.ok(h.button('删除会话 正在整理每周复盘与项目路线图'));
  assert.ok(h.text().includes('删除会话'));
});

test('chat bubbles and empty-session welcome canvas contain zero explicit memory jargon or per-message save-to-memory button', () => {
  const rowSrc = read('src/components/AgentThreadMessageRow.tsx');
  const butlerSrc = read('src/screens/AgentButlerScreen.tsx');
  const welcomeSrc = read('src/components/AgentWelcomeCanvas.tsx');
  const cardBuilderSrc = read('android/agent-core/src/main/kotlin/com/dshpocket/agent/core/EmptySessionCardBuilder.kt');

  assert.doesNotMatch(rowSrc, /存为记忆|转为记忆/);
  assert.doesNotMatch(butlerSrc, /onSaveToMemory=|存为记忆|转为记忆/);

  const forbidden = /基于记忆|基于我之前记下|结合我之前记录|记忆建议|记忆推荐卡|来自记忆/;
  assert.doesNotMatch(welcomeSrc, forbidden, 'AgentWelcomeCanvas must not expose memory jargon');
  assert.doesNotMatch(cardBuilderSrc, forbidden, 'EmptySessionCardBuilder must not expose memory jargon');

  // Zero Alert.alert and zero external reference names in all R27.8.1 touched files
  const combined = [
    read('src/rurea/capsuleOptics.ts'),
    read('src/components/OpticalCapsule.tsx'),
    read('src/components/AgentSidebarDrawer.tsx'),
    welcomeSrc,
    rowSrc,
    butlerSrc,
    cardBuilderSrc,
    read('android/agent-core/src/main/kotlin/com/dshpocket/agent/core/CapsuleOptics.kt'),
  ].join('\n');
  assert.ok(!containsExternalReference(combined), 'zero external reference names allowed');
});
