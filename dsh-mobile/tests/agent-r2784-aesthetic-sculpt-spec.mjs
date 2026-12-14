/**
 * Rurea R27.8.4 回归与契约测试 · 第二双眼睛终极美学微雕：留白、视觉层级与双主题质感：
 * 1. 暗夜三层表面灰阶梯次（页面底色 → 浮起卡片 → 悬浮控制层）按可感知亮度台阶拉开，
 *    浮起卡片相对页面底色 ≥1.2:1（低于该阈值人眼读不出「浮起」，整屏发平发灰）；
 * 2. 暗夜描边退为辅助：细描边相对卡片仅 ~1.16:1（耳语级），强描边 ~1.38:1（克制强调），
 *    不再用亮描边割裂卡片；
 * 3. 空会话叠卡景深：背卡必须比正卡更退后（暗夜下不得出现背卡比正卡更亮的深度线索反转）；
 * 4. 双品牌四套色板全部维持正文 ≥7:1、辅助/语义 ≥4.5:1，四级文字亮度严格递减。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  warmPalette,
  lightPalette,
  darkPalette,
  hotaruLightPalette,
  hotaruDarkPalette,
} from '../src/design/tokens.ts';
import { containsExternalReference } from './support/reference-check.mjs';

const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8');

function parseColor(color, bgRgb = [255, 255, 255]) {
  if (color.startsWith('#')) {
    const hex = color.slice(1);
    return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
  }
  const match = color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
  assert.ok(match, `unrecognized color format: ${color}`);
  const [r, g, b] = [+match[1], +match[2], +match[3]];
  const a = match[4] !== undefined ? +match[4] : 1;
  return [r * a + bgRgb[0] * (1 - a), g * a + bgRgb[1] * (1 - a), b * a + bgRgb[2] * (1 - a)];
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

/** 两个已解析 RGB 数组之间的对比度 */
const ratioRgb = (a, b) => contrastRatio(a, b);
/** 颜色字符串叠在已解析底色上的实际渲染色 */
const over = (color, bgRgb) => parseColor(color, bgRgb);

test('dark themes lift raised cards off the page with a perceptible luminance step (no flat grey cast)', () => {
  for (const [label, p] of [
    ['rurea-dark', darkPalette],
    ['hotaru-dark', hotaruDarkPalette],
  ]) {
    // 浮起卡片必须真正「浮起」：相对页面底色 ≥1.2:1
    const raised = ratioRgb(parseColor(p.surfaceElevated), parseColor(p.bg));
    assert.ok(raised >= 1.2, `${label} surfaceElevated must lift ≥1.2:1 off page bg, got ${raised.toFixed(2)}`);

    // 三层灰阶严格递增：页面底色 < 次级面 < 浮起卡片 < 悬浮控制层 < 按压态
    const ladder = ['bg', 'bgRaised', 'surfaceElevated', 'bgCard', 'bgOverlay', 'bgHover'].map((k) =>
      luminance(parseColor(p[k])),
    );
    for (let i = 1; i < ladder.length; i++) {
      assert.ok(
        ladder[i] > ladder[i - 1],
        `${label} surface ladder must strictly ascend at step ${i} (got ${ladder[i - 1]} -> ${ladder[i]})`,
      );
    }

    // 悬浮控制层（雾底胶囊）必须比它依托的浮起卡片再亮一级，读得出「悬浮」
    const cardRgb = parseColor(p.surfaceElevated);
    const floating = ratioRgb(over(p.brandWash, cardRgb), cardRgb);
    assert.ok(floating >= 1.15, `${label} floating mist control must lift ≥1.15:1 off its card, got ${floating.toFixed(2)}`);
  }
});

test('dark theme hairlines recede to a whisper instead of outlining cards with bright edges', () => {
  for (const [label, p] of [
    ['rurea-dark', darkPalette],
    ['hotaru-dark', hotaruDarkPalette],
  ]) {
    const cardRgb = parseColor(p.surfaceElevated);
    const hairline = ratioRgb(over(p.border, cardRgb), cardRgb);
    assert.ok(
      hairline >= 1.08 && hairline <= 1.25,
      `${label} hairline border on a raised card must stay whisper-level (1.08–1.25:1), got ${hairline.toFixed(2)}`,
    );
    const strong = ratioRgb(over(p.borderStrong, cardRgb), cardRgb);
    assert.ok(
      strong > hairline && strong <= 1.5,
      `${label} strong border must stay restrained (≤1.5:1) while above hairline, got ${strong.toFixed(2)}`,
    );
  }
});

test('all four brand palettes keep AAA body / AA secondary contrast and strictly descending text tiers', () => {
  for (const [label, p, isDark] of [
    ['rurea-light', lightPalette, false],
    ['rurea-warm', warmPalette, false],
    ['rurea-dark', darkPalette, true],
    ['hotaru-light', hotaruLightPalette, false],
    ['hotaru-dark', hotaruDarkPalette, true],
  ]) {
    const bg = parseColor(p.bg);
    const elevated = parseColor(p.surfaceElevated);
    const bubble = parseColor(p.bubbleUser);
    for (const [name, fg, surface, min] of [
      ['text on bg', p.text, bg, 7],
      ['text on surfaceElevated', p.text, elevated, 7],
      ['text on bubbleUser', p.text, bubble, 7],
      ['textSecondary on bg', p.textSecondary, bg, 4.5],
      ['textSecondary on surfaceElevated', p.textSecondary, elevated, 4.5],
      ['textTertiary on bg', p.textTertiary, bg, 4.5],
      ['textTertiary on surfaceElevated', p.textTertiary, elevated, 4.5],
      ['textFaint on bg', p.textFaint, bg, 4.5],
    ]) {
      const r = contrastRatio(parseColor(fg, surface), surface);
      assert.ok(r >= min, `${label} ${name} contrast ${r.toFixed(2)} < ${min}`);
    }

    // 暗夜四级文字亮度必须严格递减（与 R25.7 / R26 既有契约一致）
    if (isDark) {
      const tiers = ['text', 'textSecondary', 'textTertiary', 'textFaint'].map((k) => luminance(parseColor(p[k])));
      assert.ok(
        tiers[0] > tiers[1] && tiers[1] > tiers[2] && tiers[2] > tiers[3],
        `${label} four text tiers must strictly descend in luminance`,
      );
    }
  }
});

test('empty-session stacked deck keeps back cards receding behind the front card in both themes', () => {
  const canvas = read('src/components/AgentWelcomeCanvas.tsx');

  // 背卡底色不得再取比正卡更亮的暗夜色（深度线索会反转成「背卡浮到前面」）
  assert.doesNotMatch(
    canvas,
    /const stackBackBg = tv\.isDark \? C\.bgCard/,
    'dark back cards must not use the brighter bgCard token',
  );
  assert.doesNotMatch(
    canvas,
    /const stackDeepBg = tv\.isDark \? C\.bgOverlay/,
    'dark deepest back card must not use the brighter bgOverlay token',
  );

  // 浅色与暗夜都必须满足：正卡比背卡更亮（暗夜下背卡退向页面底色）
  for (const [label, p, isDark] of [
    ['rurea-light', lightPalette, false],
    ['rurea-warm', warmPalette, false],
    ['rurea-dark', darkPalette, true],
    ['hotaru-light', hotaruLightPalette, false],
    ['hotaru-dark', hotaruDarkPalette, true],
  ]) {
    const front = luminance(parseColor(p.surfaceElevated));
    const back = luminance(parseColor(p.bgRaised));
    const deep = luminance(parseColor(isDark ? p.bg : p.bgCard));
    assert.ok(front > back, `${label} front card must be lighter than its back card`);
    assert.ok(front > deep, `${label} front card must be lighter than the deepest back card`);
  }
});

test('R27.8.4 source invariants: no external references, no re-added noise, no logic regressions', () => {
  for (const rel of [
    'src/design/tokens.ts',
    'src/components/AgentWelcomeCanvas.tsx',
  ]) {
    const src = read(rel);
    assert.equal(containsExternalReference(src), false, `${rel} must contain zero external reference names`);
  }

  // 铁律：R27.8.1–R27.8.3 已砍掉的噪音元素不得回退加戏。
  // 渲染文本里不得出现「上滑」文字徽章（源码注释中的历史说明不算）。
  const canvas = read('src/components/AgentWelcomeCanvas.tsx');
  const renderedText = canvas.match(/<Text[^>]*>([^<]*)<\/Text>/g) ?? [];
  for (const node of renderedText) {
    assert.doesNotMatch(node, /上滑|⌃/, 'welcome canvas must not render a ^ 上滑 text badge');
  }
  assert.doesNotMatch(canvas, /statusStrip|此刻可以聊聊|换一批/, 'welcome canvas must not re-add removed chrome');

  const tokens = read('src/design/tokens.ts');
  // R25.7 锚点色不得被微雕破坏
  assert.match(tokens, /bg: '#FDFCFE'/);
  assert.match(tokens, /bg: '#FAF6F5'/);
  assert.match(tokens, /bg: '#131118'/);
  assert.match(tokens, /bg: '#FDF7F8'/);
  assert.match(tokens, /bg: '#171219'/);
  assert.match(tokens, /brand: '#756497'/);
  assert.match(tokens, /brand: '#A496C4'/);
});
