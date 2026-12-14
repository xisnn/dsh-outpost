import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { componentHarness, loadSource } from './support/component-harness.mjs';

const { HOME_MASTER_SWITCH } = loadSource('core/settingsHome.ts');

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));
const flattenStyle = style => Array.isArray(style)
  ? Object.assign({}, ...style.map(flattenStyle))
  : style && typeof style === 'object' ? style : {};

test('R27.16 phone settings are grouped, compact, and keep the full secondary-display surface reachable', () => {
  const screen = read('src/screens/AgentSettingsScreen.tsx');
  const common = screen.indexOf("settingsText('group.phoneCommon')");
  const preferences = screen.indexOf("settingsText('group.phonePreferences')");
  const diagnostics = screen.indexOf("settingsText('group.phoneDiagnostics')");
  assert.ok(common >= 0 && common < preferences && preferences < diagnostics);
  assert.match(screen, /title=\{settingsText\('item\.accessibility'\)\}/);
  assert.match(screen, /title=\{settingsText\('item\.background'\)\}/);
  assert.match(screen, /nav\.push\('BackgroundDisplay'\)/);
  assert.match(screen, /<AppAccessPanel section="phone"/);
  assert.match(screen, /<PhoneHealthChecklist/);
  assert.doesNotMatch(screen, /<BackgroundDisplayScreen embedded|<AgentHealthChecklistCard/);

  const background = read('src/screens/BackgroundDisplayScreen.tsx');
  for (const entry of ['SystemAssistantCard', 'RunPowerPreferences', 'BackgroundScreenFullscreenModal', 'StableFrameImage', 'pairCode', 'connectPortInput', 'setAutoStart', 'AgentTouchFeedbackOverlay']) {
    assert.ok(background.includes(entry), `secondary-display entry must remain reachable: ${entry}`);
  }
  assert.match(background, /const \[advancedOpen, setAdvancedOpen\] = useState\(diagnostics\)/);

  const access = read('src/components/AppAccessPanel.tsx');
  assert.match(access, /<SettingsCard>[\s\S]*lowrisk\.capsule\.title[\s\S]*lowrisk\.mute\.title/);
  assert.match(access, /<DangerSwitchCard[\s\S]*danger\.repair\.title/);
  assert.doesNotMatch(access, /打开 Android 无障碍设置/);

  const health = read('src/components/PhoneHealthChecklist.tsx');
  assert.match(health, /useState\(false\)/);
  assert.match(health, /buildHealthChecklist/);
  assert.match(health, /expanded=\{expanded\}/);
  assert.match(health, /title="刷新自检结果"/);
});

test('R27.16 pause uses a two-stroke vector at the shared settings icon size', () => {
  assert.equal(HOME_MASTER_SWITCH.icon, 'pause');
  const rows = read('src/components/SettingsRows.tsx');
  assert.match(rows, /<PauseGlyph size=\{SETTINGS_ICON_GLYPH\} color=\{tv\.colors\.textSecondary\}/);
  assert.doesNotMatch(read('src/core/settingsHome.ts'), /⏸/);

  const h = componentHarness('components/VectorGlyphs.tsx', 'PauseGlyph', { size: 18, color: '#666666' });
  const bars = h.nodes().filter(node => flattenStyle(node.props?.style).backgroundColor === '#666666');
  assert.equal(bars.length, 2);
  const styles = bars.map(bar => flattenStyle(bar.props.style));
  assert.equal(styles[0].width, styles[1].width);
  assert.ok(styles[0].width >= 1.4);
  assert.equal(styles[0].height, 12);
  assert.equal(styles[0].borderRadius, styles[0].width / 2);
});

test('R27.16 attention is only a seven-dp gold dot and disappears without replacement copy', () => {
  const h = componentHarness('components/SettingsRows.tsx', 'SettingsRow', {
    title: '默认数字助理', trailing: 'arrow', attention: true,
  });
  const dot = h.find(node => node.props?.importantForAccessibility === 'no');
  assert.ok(dot);
  const style = flattenStyle(dot.props.style);
  assert.equal(style.width, 7);
  assert.equal(style.height, 7);
  assert.equal(style.backgroundColor, h.theme.colors.gold);
  assert.equal(h.text().includes('未设置'), false);
  assert.equal(h.text().includes('尚未'), false);

  h.render({ attention: false });
  assert.equal(h.find(node => node.props?.importantForAccessibility === 'no'), undefined);
  assert.equal(h.text().includes('已设置'), false);
});

test('R27.16 default-assistant refresh never prompts and clears both row and home attention after setup', async () => {
  let isDefault = false;
  let opened = 0;
  let listener;
  const states = [];
  const dialogs = [];
  const bridge = {
    isDefaultAssistant: async () => isDefault,
    openAssistantSettings: async () => { opened++; },
  };
  const h = componentHarness('components/AssistantSettings.tsx', 'AssistantSettings', {
    active: true,
    onStatusChange: value => states.push(value),
  }, {
    'react-native': {
      NativeModules: { OutpostAgent: bridge },
      AppState: { addEventListener: (_type, fn) => { listener = fn; return { remove() {} }; } },
      StyleSheet: { create: value => value },
      View: 'View', Text: 'Text', Pressable: 'Pressable',
    },
    './SettingsRows': { SettingsRow: 'SettingsRow' },
    './RureaDialog': { useDialog: () => (title, message) => dialogs.push({ title, message }) },
  });
  const row = () => h.nodes().find(node => node.type === 'SettingsRow')?.props;
  await h.effects[0]();
  await tick();
  h.render();
  assert.equal(row().attention, true);
  assert.equal(row().subtitle, undefined);
  assert.equal(row().value, undefined);
  assert.equal(dialogs.length, 0);
  assert.deepEqual(states, [false]);

  h.button('打开系统默认助理设置').props.onPress();
  await tick();
  assert.equal(opened, 1);
  isDefault = true;
  listener('active');
  await tick();
  h.render();
  assert.equal(row().attention, false);
  assert.equal(dialogs.length, 0);
  assert.deepEqual(states, [false, true]);
  assert.doesNotMatch(JSON.stringify(h.render()), /尚未设为默认助理|Rurea 是当前默认助理/);

  const screen = read('src/screens/AgentSettingsScreen.tsx');
  assert.match(screen, /phone:\s*\{\s*attention:\s*defaultAssistant === false\s*\}/);
  assert.match(screen, /onStatusChange=\{setDefaultAssistant\}/);
  assert.match(screen, /attention=\{state\?\.attention\}/);
  assert.match(screen, /assistant\.isDefaultAssistant\(\)/);
  assert.match(read('src/core/settingsHome.ts'), /attention\?: boolean/);
});

test('R27.16 leaves no legacy default-assistant status copy in the mobile source', () => {
  for (const file of [
    'src/components/AssistantSettings.tsx',
    'src/components/SettingsRows.tsx',
    'src/screens/AgentSettingsScreen.tsx',
    'src/core/settingsStrings.ts',
  ]) {
    assert.doesNotMatch(read(file), /尚未设为默认助理|尚未设置为默认助手|尚未设置成默认助手|Rurea 是当前默认助理/);
  }
});
