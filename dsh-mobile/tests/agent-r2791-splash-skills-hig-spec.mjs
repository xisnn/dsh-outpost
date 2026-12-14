/**
 * Rurea R27.9.1 回归与契约测试：
 * 1. 暗黑模式开屏零黑边（方案 A）：无论 isDark=false 或 isDark=true，Rurea 与 Hotaru 开屏
 *    始终锁定各自原画同源浅纸底色（#F9EFF0 / #F4E4E5），绝不切回暗夜黑底；状态栏在开屏期间
 *    保持 dark-content + 原画同源浅纸底色，退场后立刻切回主界面浅/暗状态栏；完整尊重 Reduce Motion。
 * 2. R27.9「技能」全链路界面 HIG 视觉统一：对齐 R27.8.1–R27.8.4 五大标准（Apple HIG Inset Grouped、
 *    同心圆角、OpticalCapsule 光学胶囊、R27.8.4 暗夜表面灰阶与耳语级描边、全站文字大减法、MotionModal 连续动效）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';

import {
  BRAND_SPLASH_SURFACES,
  resolveBrandSplashSurface,
  resolveSplashStatusBar,
} from '../src/core/brandSplash.ts';
import { RUREA_SPLASH_PALETTE } from '../src/core/rureaSplash.ts';
import { containsExternalReference } from './support/reference-check.mjs';
import { componentHarness } from './support/component-harness.mjs';

const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8');

function flattenStyle(style) {
  if (!style) return {};
  if (Array.isArray(style)) return Object.assign({}, ...style.map(flattenStyle));
  return typeof style === 'object' ? style : {};
}

function parseColor(color, bgRgb = [255, 255, 255]) {
  if (color.startsWith('#')) {
    const hex = color.slice(1);
    return [
      parseInt(hex.slice(0, 2), 16),
      parseInt(hex.slice(2, 4), 16),
      parseInt(hex.slice(4, 6), 16),
    ];
  }
  const match = color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
  assert.ok(match, `unrecognized color format: ${color}`);
  const [r, g, b] = [+match[1], +match[2], +match[3]];
  const a = match[4] !== undefined ? +match[4] : 1;
  return [
    r * a + bgRgb[0] * (1 - a),
    g * a + bgRgb[1] * (1 - a),
    b * a + bgRgb[2] * (1 - a),
  ];
}

function luminance([r, g, b]) {
  const linear = (v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

function contrastRatio(a, b) {
  const l1 = luminance(a);
  const l2 = luminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function createSplashRnMock() {
  return {
    ActivityIndicator: 'ActivityIndicator',
    Image: 'Image',
    Pressable: 'Pressable',
    ScrollView: 'ScrollView',
    Text: 'Text',
    View: 'View',
    StyleSheet: {
      create: (v) => v,
      hairlineWidth: 1,
      absoluteFillObject: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 },
    },
    Platform: { OS: 'android', select: (v) => v.android ?? v.default },
    Easing: { out: () => () => 0, inOut: () => () => 0, cubic: () => 0, sin: () => 0 },
    Animated: {
      Value: class {
        interpolate() { return 0; }
        setValue() {}
      },
      View: 'Animated.View',
      timing: () => ({ start: (cb) => cb?.({ finished: true }), stop: () => {} }),
      parallel: (arr) => ({
        start: (cb) => {
          arr.forEach((a) => a.start?.());
          cb?.({ finished: true });
        },
        stop: () => {},
      }),
      sequence: () => ({ start: () => {}, stop: () => {} }),
      loop: () => ({ start: () => {}, stop: () => {} }),
    },
    useWindowDimensions: () => ({ width: 390, height: 844 }),
  };
}

describe('R27.9.1 Scheme A dark-mode zero-black-bar splash', () => {
  it('locks both brands to their native light-paper edge colors in both light and dark modes with AA readability', () => {
    for (const isDark of [false, true]) {
      const rurea = resolveBrandSplashSurface('rurea', isDark);
      assert.equal(rurea.bg, RUREA_SPLASH_PALETTE.bg);
      assert.equal(rurea.bg, '#F9EFF0');
      assert.notEqual(rurea.bg, '#131118');
      assert.equal(rurea.statusBarStyle, 'dark-content');

      const hotaru = resolveBrandSplashSurface('hotaru', isDark);
      assert.equal(hotaru.bg, '#F4E4E5');
      assert.notEqual(hotaru.bg, '#171219');
      assert.equal(hotaru.statusBarStyle, 'dark-content');
    }

    // Tagline & whisper pill text must keep >= 4.5:1 WCAG AA contrast on both splash paper and pill
    for (const [brand, surface] of Object.entries(BRAND_SPLASH_SURFACES)) {
      const paperRgb = parseColor(surface.bg);
      const pillRgb = parseColor(surface.pillBg, paperRgb);
      const subRgb = parseColor(surface.subtitle, paperRgb);
      const onPaper = contrastRatio(subRgb, paperRgb);
      const onPill = contrastRatio(subRgb, pillRgb);
      assert.ok(onPaper >= 4.5, `${brand} splash tagline contrast ${onPaper.toFixed(2)} < 4.5`);
      assert.ok(onPill >= 4.5, `${brand} splash pill text contrast ${onPill.toFixed(2)} < 4.5`);
    }
  });

  it('keeps StatusBar dark-content on brand splash paper while active and restores light-content on dark chat after exit', () => {
    const rureaDarkSplash = resolveSplashStatusBar({
      splashActive: true,
      brand: 'rurea',
      isDark: true,
      themeBg: '#131118',
    });
    assert.deepEqual(rureaDarkSplash, { barStyle: 'dark-content', backgroundColor: '#F9EFF0' });

    const hotaruDarkSplash = resolveSplashStatusBar({
      splashActive: true,
      brand: 'hotaru',
      isDark: true,
      themeBg: '#171219',
    });
    assert.deepEqual(hotaruDarkSplash, { barStyle: 'dark-content', backgroundColor: '#F4E4E5' });

    const rureaDarkMain = resolveSplashStatusBar({
      splashActive: false,
      brand: 'rurea',
      isDark: true,
      themeBg: '#131118',
    });
    assert.deepEqual(rureaDarkMain, { barStyle: 'light-content', backgroundColor: '#131118' });

    const hotaruLightMain = resolveSplashStatusBar({
      splashActive: false,
      brand: 'hotaru',
      isDark: false,
      themeBg: '#FDF7F8',
    });
    assert.deepEqual(hotaruLightMain, { barStyle: 'dark-content', backgroundColor: '#FDF7F8' });
  });

  it('renders RureaSplashOverlay with native light-paper bg for Rurea and Hotaru under both isDark=false and isDark=true and honors Reduce Motion', () => {
    const rureaArt = Symbol('rurea-splash');
    const hotaruArt = Symbol('hotaru-splash');

    for (const [brand, isDark, expectedBg, expectedArt] of [
      ['rurea', false, '#F9EFF0', rureaArt],
      ['rurea', true, '#F9EFF0', rureaArt],
      ['hotaru', false, '#F4E4E5', hotaruArt],
      ['hotaru', true, '#F4E4E5', hotaruArt],
    ]) {
      let finished = 0;
      const h = componentHarness(
        'rurea/RureaSplashOverlay.tsx',
        'RureaSplashOverlay',
        { ready: true, onFinished: () => { finished += 1; } },
        {
          'react-native': createSplashRnMock(),
          '../core/brandArt': { brandArt: { rurea: { splash: rureaArt }, hotaru: { splash: hotaruArt } } },
          '../core/useBrand': {
            useBrandIdentity: () => ({ brand, customName: null, customIcon: null }),
            useDisplayName: () => (brand === 'hotaru' ? 'Hotaru' : 'Rurea'),
          },
          '../design/theme': { useTheme: () => ({ isDark }) },
          '../design/useReduceMotion': { useReduceMotion: () => true },
        },
      );

      const root = h.nodes().find((node) => node.type === 'Animated.View');
      assert.ok(root, `root Animated.View must render for ${brand} isDark=${isDark}`);
      const rootStyle = flattenStyle(root.props.style);
      assert.equal(
        rootStyle.backgroundColor,
        expectedBg,
        `${brand} (isDark=${isDark}) splash root must use native paper ${expectedBg}, never dark letterbox`,
      );

      const img = h.find((node) => node.type === 'Image');
      assert.equal(img.props.source, expectedArt);

      // Under Reduce Motion, tap-to-dismiss completes immediately
      const label = `${brand === 'hotaru' ? 'Hotaru' : 'Rurea'} 开屏动画，轻触跳过`;
      h.button(label).props.onPress();
      assert.equal(finished, 1);
    }

    const overlaySrc = read('src/rurea/RureaSplashOverlay.tsx');
    assert.doesNotMatch(overlaySrc, /#131118|#171219/, 'RureaSplashOverlay must never paint dark letterbox colors');
    assert.match(overlaySrc, /needsOffscreenAlphaCompositing/, 'RureaSplashOverlay must flatten alpha during fade-out over dark chat');
    const appSrc = read('src/rurea/RureaApp.tsx');
    assert.match(appSrc, /resolveSplashStatusBar\(/, 'RureaApp must wire brand-aware splash StatusBar');
  });
});

describe('R27.9.1 Skills full-chain HIG & Capsule Optics polish', () => {
  const workspaceSrc = read('src/screens/AgentWorkspaceScreen.tsx');
  const traySrc = read('src/components/AgentSlashSkillsTray.tsx');

  it('unifies skills header capsules, Inset Grouped sections, concentric sheet corners, and MotionModal sheets', () => {
    // Both top-bar skill actions use OpticalCapsule at uniform height with >=44dp hitSlop
    const headerBlock = workspaceSrc.slice(
      workspaceSrc.indexOf("tab === 'skills' ? ("),
      workspaceSrc.indexOf('showWorkspaceSwitcher ?'),
    );
    assert.equal((headerBlock.match(/<OpticalCapsule/g) ?? []).length, 2, 'skills header must use OpticalCapsule for both 导入 and 新建');
    assert.match(headerBlock, /label="导入"/);
    assert.match(headerBlock, /label="新建"/);

    // Outside-above-card 13sp section headers + Inset Grouped cards + text-aligned dividers
    assert.match(workspaceSrc, /HIG_SECTION_HEADER_SIZE/);
    assert.match(workspaceSrc, /HIG_ROW_TITLE_SIZE/);
    assert.match(workspaceSrc, /HIG_ROW_VALUE_SIZE/);
    assert.match(workspaceSrc, /higConcentricRadius\(SHEET_OUTER_RADIUS, HIG_INSET_MARGIN\)/);
    assert.match(workspaceSrc, /已安装/);
    assert.match(workspaceSrc, /内置技能/);

    // All skill modals use MotionModal sheet continuity (SheetScrim + SheetPanel) & >=44dp close buttons
    assert.ok((workspaceSrc.match(/<SheetPanel style=\{styles\.sheetCard\}>/g) ?? []).length >= 5);
    assert.ok((workspaceSrc.match(/<SheetScrim color=\{tv\.colors\.scrim\} \/>/g) ?? []).length >= 5);
    assert.match(workspaceSrc, /modalCloseBtn: \{ minWidth: 44, minHeight: 44/);

    // 3-way import uses SlideSegmented and OpticalCapsule for attached files
    assert.match(workspaceSrc, /SKILL_IMPORT_MODE_OPTIONS/);
    assert.match(workspaceSrc, /SKILL_SCOPE_OPTIONS/);
    assert.match(workspaceSrc, /style=\{styles\.fileCapsule\}/);

    // Uniform 44dp pill buttons in right-aligned footer rows, no verbose manual copy
    assert.match(workspaceSrc, /sheetPrimaryBtn: \{[\s\S]*?height: 44/);
    assert.match(workspaceSrc, /sheetSecondaryBtn: \{[\s\S]*?height: 44/);
    assert.doesNotMatch(workspaceSrc, /到点后系统会推送离线通知；点开通知即可自动填入该技能指令并一键执行/);
    assert.doesNotMatch(workspaceSrc, /选择该技能时填充给 Rurea 的执行指令/);
  });

  it('aligns AgentSlashSkillsTray to HIG Inset Grouped, whisper border, OpticalCapsule, and slim copy', () => {
    assert.match(traySrc, /HIG_GROUP_RADIUS/);
    assert.match(traySrc, /HIG_INSET_MARGIN/);
    assert.match(traySrc, /<OpticalCapsule/);
    assert.doesNotMatch(traySrc, /borderStrong/, 'slash tray card must use whisper border, not borderStrong');
    assert.doesNotMatch(traySrc, /输入 \/ 检索|管理 \/ 新建|可在工作台创建自定义技能/);
    assert.match(traySrc, /index < visibleMatches\.length - 1/);

    let picked = null;
    let managed = 0;
    const h = componentHarness('components/AgentSlashSkillsTray.tsx', 'AgentSlashSkillsTray', {
      visible: true,
      query: '',
      skills: [
        {
          id: 's1',
          slug: 'brief',
          title: '手机简报',
          description: '汇总电量与待办',
          prompt: 'brief',
          category: 'daily',
          toolHints: [],
          builtin: true,
          enabled: true,
          createdAt: 1,
          updatedAt: 1,
        },
        {
          id: 's2',
          slug: 'off',
          title: '停用项',
          description: '不应显示',
          prompt: 'off',
          category: 'custom',
          toolHints: [],
          builtin: false,
          enabled: false,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      onSelectSkill: (s) => { picked = s.slug; },
      onOpenManage: () => { managed += 1; },
      onClose: () => {},
    });

    const text = h.text();
    assert.match(text, /技能/);
    assert.match(text, /\/brief/);
    assert.doesNotMatch(text, /停用项/);
    assert.doesNotMatch(text, /输入 \/ 检索|管理 \/ 新建/);
    h.button('选择技能 手机简报').props.onPress();
    assert.equal(picked, 'brief');
    h.button('管理全部技能').props.onPress();
    assert.equal(managed, 1);

    // Empty match state renders concise copy + optical capsule CTA
    h.render({ visible: true, query: 'zzz' });
    assert.match(h.text(), /没有匹配的技能/);
    assert.ok(h.button('新建技能'));
  });

  it('keeps zero external references, zero Alert.alert, and zero hardcoded system blues across all R27.9.1 files', () => {
    const forbiddenBlue = /#(?:007aff|5ac8fa|2196f3|3b82f6|0a84ff)\b/i;
    for (const rel of [
      'src/core/brandSplash.ts',
      'src/rurea/RureaSplashOverlay.tsx',
      'src/rurea/RureaApp.tsx',
      'src/screens/AgentWorkspaceScreen.tsx',
      'src/components/AgentSlashSkillsTray.tsx',
    ]) {
      const src = read(rel);
      assert.equal(containsExternalReference(src), false, `${rel} must contain zero external reference names`);
      assert.doesNotMatch(src, /\bAlert\s*\.\s*alert\b/, `${rel} must not use Alert.alert`);
      assert.doesNotMatch(src, forbiddenBlue, `${rel} must not hardcode system blue`);
    }
  });
});
