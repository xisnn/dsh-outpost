import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadSource } from './support/component-harness.mjs';

const root = path.resolve(import.meta.dirname, '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

function parseColor(color, bgRgb = [255, 255, 255]) {
  if (color.startsWith('#')) {
    const hex = color.slice(1);
    return hex.length === 3
      ? hex.split('').map((c) => parseInt(c + c, 16))
      : [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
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

function contrastRatio(fg, bg) {
  const l1 = luminance(fg);
  const l2 = luminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

test('R25.7 all three palettes satisfy WCAG AAA body (>=7:1) and AA semantic/secondary (>=4.5:1) contrast', () => {
  const { palettes } = loadSource('design/tokens.ts');
  for (const [mode, p] of Object.entries(palettes)) {
    const bg = parseColor(p.bg);
    const elevated = parseColor(p.surfaceElevated);
    const bubble = parseColor(p.bubbleUser);

    if (mode === 'dark') {
      assert.notEqual(p.bg.toLowerCase(), '#000000', 'dark theme must not use harsh pure black');
      assert.ok(luminance(parseColor(p.text)) > luminance(parseColor(p.textSecondary)));
      assert.ok(luminance(parseColor(p.textSecondary)) > luminance(parseColor(p.textTertiary)));
      assert.ok(luminance(parseColor(p.textTertiary)) > luminance(parseColor(p.textFaint)));
    }

    for (const [label, fg, surface, min] of [
      ['text on bg', p.text, bg, 7],
      ['text on surfaceElevated', p.text, elevated, 7],
      ['text on bubbleUser', p.text, bubble, 7],
      ['textSecondary on bg', p.textSecondary, bg, 4.5],
      ['textSecondary on surfaceElevated', p.textSecondary, elevated, 4.5],
      ['textSecondary on brandWash/bg', p.textSecondary, parseColor(p.brandWash, bg), 4.5],
      ['textTertiary on bg', p.textTertiary, bg, 4.5],
      ['textTertiary on surfaceElevated', p.textTertiary, elevated, 4.5],
      ['textFaint on bg', p.textFaint, bg, 4.5],
      ['onBrand on brand', p.onBrand, parseColor(p.brand), 4.5],
      ['brand on bg', p.brand, bg, 4.5],
      ['brand on brandWash/bg', p.brand, parseColor(p.brandWash, bg), 4.5],
      ['success on bg', p.success, bg, 4.5],
      ['success on successWash/bg', p.success, parseColor(p.successWash, bg), 4.5],
      ['warning on bg', p.warning, bg, 4.5],
      ['warning on warningWash/bg', p.warning, parseColor(p.warningWash, bg), 4.5],
      ['danger on bg', p.danger, bg, 4.5],
      ['danger on dangerWash/bg', p.danger, parseColor(p.dangerWash, bg), 4.5],
    ]) {
      const ratio = contrastRatio(parseColor(fg, surface), surface);
      assert.ok(ratio >= min, `${mode} ${label} contrast ${ratio.toFixed(2)} < ${min}`);
    }
  }
});

test('R25.7 static zero-violation audit: no Alert.alert, no hardcoded system blues, no streaming LayoutAnimation, DshClient preserved', () => {
  const dirs = ['src/screens', 'src/components', 'src/rurea', 'src/design'];
  const forbiddenBlue = /#(?:007aff|5ac8fa|2196f3|3b82f6|0a84ff)\b/i;

  for (const dir of dirs) {
    const absDir = path.join(root, dir);
    for (const entry of fs.readdirSync(absDir)) {
      if (!entry.endsWith('.ts') && !entry.endsWith('.tsx')) continue;
      const rel = path.join(dir, entry);
      const source = read(rel);
      assert.doesNotMatch(source, /\bAlert\s*\.\s*alert\b/, `${rel} must not use Alert.alert`);
      assert.doesNotMatch(source, forbiddenBlue, `${rel} must not hardcode system blue`);
    }
  }

  for (const streamingFile of ['src/screens/AgentButlerScreen.tsx', 'src/components/AgentThreadMessageRow.tsx', 'src/components/AgentStreamingReply.tsx']) {
    assert.doesNotMatch(read(streamingFile), /LayoutAnimation/, `${streamingFile} must not trigger LayoutAnimation on streaming chat`);
  }

  assert.match(read('src/rurea/RureaApp.tsx'), /case 'DshClient'/);
});

test('R25.7 polished components enforce >=44dp primary touch targets, MotionPressable, and synchronized native overlays', () => {
  for (const rel of [
    'src/components/BatchProgressCard.tsx',
    'src/components/AgentApprovalCard.tsx',
    'src/components/AgentDeliverableCard.tsx',
    'src/components/AssistantSettings.tsx',
    'src/components/LocalConfigurationPanel.tsx',
    'src/components/AppAccessPanel.tsx',
    'src/screens/MiniAppsScreen.tsx',
    'src/screens/BrowserScreen.tsx',
    'src/screens/AgentSandboxScreen.tsx',
    'src/screens/McpCallLogScreen.tsx',
    'src/screens/QuickPassScreen.tsx',
    'src/rurea/SpeechSettingsScreen.tsx',
  ]) {
    const src = read(rel);
    assert.match(src, /MotionPressable/, `${rel} should use MotionPressable`);
    assert.match(src, /minHeight:\s*(?:4[4-9]|[5-9]\d)/, `${rel} should enforce >=44dp touch targets`);
  }

  const a11yUi = read('android/app/src/main/java/com/dshpocket/agent/AccessibilityOverlayUi.kt');
  assert.match(a11yUi, /#756497/);
  assert.match(a11yUi, /#A496C4/);
  assert.match(a11yUi, /#FCF9F8/);
  assert.match(a11yUi, /#1F1C2A/);

  const overlay = read('android/app/src/main/java/com/dshpocket/agent/AgentOverlayController.kt');
  assert.match(overlay, /0xFF756497/);
  assert.match(overlay, /0xFFA496C4/);
});
