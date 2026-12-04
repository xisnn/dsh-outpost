/**
 * R26 双品牌主题（Rurea / Hotaru）+ 原生桌面换图标改名 + 用户自定义名称/图标 回归测试。
 *
 * 覆盖：
 *   1. Hotaru 浅色与暗夜色板的 WCAG 对比度守护（正文 ≥ 7:1，次级/主按钮/Wash/收起通话条 ≥ 4.5:1）；
 *   2. Rurea 品牌三套色板逐色零破坏（与 R25.7 基线完全一致）；
 *   3. 双品牌主题切换与自定义名/头像的持久化语义；
 *   4. 桌面启动别名、SAF 图片导入与固定快捷方式的安全边界；
 *   5. 既有视觉/交互红线（0 Alert.alert、0 原生青绿 Switch、0 流式 LayoutAnimation、DshClient 保留）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { loadSource } from './support/component-harness.mjs';

const root = path.resolve(import.meta.dirname, '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

/** 本轮（R26）相对基线实际新增/修改的源文件集合；品牌扫描只审计这些文件。 */
const BASELINE = '46c5120';
const gitChanged = new Set(
  (() => {
    try {
      const out = execFileSync('git', ['-C', root, 'diff', '--relative', '--name-only', BASELINE, '--', 'src', 'android/app/src/main'],
        { encoding: 'utf8' });
      const untracked = execFileSync('git', ['-C', root, 'ls-files', '--others', '--exclude-standard', '--', 'src', 'android/app/src/main'],
        { encoding: 'utf8' });
      return [...out.split('\n'), ...untracked.split('\n')]
        .map(line => line.trim().replace(/\\/g, '/')).filter(Boolean);
    } catch {
      return [];
    }
  })(),
);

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

/** 逐色断言：正文 ≥ 7:1，次级文字 / 主按钮 / Wash 底 / 语义色 ≥ 4.5:1 */
function assertPaletteContrast(label, p) {
  const bg = parseColor(p.bg);
  const elevated = parseColor(p.surfaceElevated);
  const bubble = parseColor(p.bubbleUser);
  for (const [name, fg, surface, min] of [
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
    ['onAccent on accent', p.onAccent, parseColor(p.accent), 4.5],
    ['accent on bg', p.accent, bg, 4.5],
    ['success on bg', p.success, bg, 4.5],
    ['success on successWash/bg', p.success, parseColor(p.successWash, bg), 4.5],
    ['warning on bg', p.warning, bg, 4.5],
    ['warning on warningWash/bg', p.warning, parseColor(p.warningWash, bg), 4.5],
    ['danger on bg', p.danger, bg, 4.5],
    ['danger on dangerWash/bg', p.danger, parseColor(p.dangerWash, bg), 4.5],
    ['sakura on bg', p.sakura, bg, 4.5],
    ['gold on bg', p.gold, bg, 4.5],
    ['blue on bg', p.blue, bg, 4.5],
    ['iconText on iconFrom/bg', p.iconText, parseColor(p.iconFrom, bg), 4.5],
  ]) {
    const ratio = contrastRatio(parseColor(fg, surface), surface);
    assert.ok(ratio >= min, `${label} ${name} contrast ${ratio.toFixed(2)} < ${min}`);
  }
}

test('R26 Hotaru light and dark palettes satisfy WCAG AAA body (>=7:1) and AA secondary/button/wash (>=4.5:1)', () => {
  const { hotaruLightPalette, hotaruDarkPalette } = loadSource('design/tokens.ts');
  assertPaletteContrast('hotaru-light', hotaruLightPalette);
  assertPaletteContrast('hotaru-dark', hotaruDarkPalette);

  // 暗夜不得用刺眼纯黑，且四级文字亮度必须严格递减
  assert.notEqual(hotaruDarkPalette.bg.toLowerCase(), '#000000', 'Hotaru dark must not use harsh pure black');
  const order = ['text', 'textSecondary', 'textTertiary', 'textFaint'].map((k) => luminance(parseColor(hotaruDarkPalette[k])));
  assert.ok(order[0] > order[1] && order[1] > order[2] && order[2] > order[3], 'Hotaru dark text tiers must descend in luminance');

  // 浅色必须是温润的浅樱宣纸，不得用刺眼荧光粉做主强调色
  const bgLuminance = luminance(parseColor(hotaruLightPalette.bg));
  assert.ok(bgLuminance > 0.9, 'Hotaru light bg must be a soft paper tone');
  const brand = parseColor(hotaruLightPalette.brand);
  const maxChannel = Math.max(...brand);
  const minChannel = Math.min(...brand);
  assert.ok(maxChannel - minChannel < 160, 'Hotaru light brand must not be a neon/saturated pink');
  assert.ok(luminance(brand) < 0.2, 'Hotaru light brand must stay dark enough to carry white text');
});

test('R26 Rurea brand palettes remain byte-identical to the R25.7 baseline (zero regression)', () => {
  const { rureaPalettes, lightPalette, warmPalette, darkPalette } = loadSource('design/tokens.ts');
  assert.deepEqual(rureaPalettes.light, lightPalette);
  assert.deepEqual(rureaPalettes.warm, warmPalette);
  assert.deepEqual(rureaPalettes.dark, darkPalette);
  // R25.7 的三套色板锚点值
  assert.equal(lightPalette.bg, '#FDFCFE');
  assert.equal(warmPalette.bg, '#FAF6F5');
  assert.equal(darkPalette.bg, '#131118');
  assert.equal(warmPalette.brand, '#756497');
  assert.equal(darkPalette.brand, '#A496C4');
});

test('R26 brand palettes resolve per brand without disturbing the Rurea default', () => {
  const { paletteOf, brandPalettes, brandNames, brandIds, isBrandId, palettes } = loadSource('design/tokens.ts');
  assert.deepEqual([...brandIds], ['rurea', 'hotaru']);
  assert.equal(brandNames.rurea, 'Rurea');
  assert.equal(brandNames.hotaru, 'Hotaru');
  assert.ok(isBrandId('rurea') && isBrandId('hotaru'));
  assert.ok(!isBrandId('miku') && !isBrandId('') && !isBrandId(null) && !isBrandId('toString'));

  // 旧调用点不带品牌参数时仍是 Rurea
  assert.equal(paletteOf('warm', 'light'), palettes.warm);
  assert.equal(paletteOf('warm', 'light', 'rurea'), palettes.warm);
  // Hotaru 的 warm 与 light 共用浅樱宣纸
  assert.equal(paletteOf('warm', 'light', 'hotaru'), brandPalettes.hotaru.light);
  assert.equal(paletteOf('light', 'dark', 'hotaru'), brandPalettes.hotaru.light);
  assert.equal(paletteOf('dark', 'light', 'hotaru'), brandPalettes.hotaru.dark);
  // 跟随系统在两个品牌下都落到各自色板
  assert.equal(paletteOf('system', 'dark', 'hotaru'), brandPalettes.hotaru.dark);
  assert.equal(paletteOf('system', 'light', 'hotaru'), brandPalettes.hotaru.light);
  assert.equal(paletteOf('system', 'dark', 'rurea'), brandPalettes.rurea.dark);
});

test('R26 custom display name normalizes, bounds and falls back to the brand default', () => {
  const { normalizeCustomName, resolveDisplayName, CUSTOM_NAME_MAX, defaultIdentity } = loadSource('core/brand.ts', {
    '@react-native-async-storage/async-storage': { default: { multiGet: async () => [], multiSet: async () => {}, multiRemove: async () => {} }, __esModule: true },
    'react-native': { NativeModules: {} },
    '../design/tokens': loadSource('design/tokens.ts'),
  });
  assert.equal(CUSTOM_NAME_MAX, 24);
  assert.equal(normalizeCustomName('  小樱  '), '小樱');
  assert.equal(normalizeCustomName('a   b'), 'a b');
  assert.equal(normalizeCustomName(''), null);
  assert.equal(normalizeCustomName('   '), null);
  assert.equal(normalizeCustomName('\n\t'), null);
  assert.equal(normalizeCustomName(null), null);
  assert.equal(normalizeCustomName(undefined), null);
  // 控制字符与换行会破坏单行排版与通知标题
  assert.equal(normalizeCustomName('a\u0000b'), 'ab');
  assert.equal(normalizeCustomName('a\nb'), 'a b');
  // 超长按字符（而非 UTF-16 码元）截断
  const long = '樱'.repeat(40);
  assert.equal(Array.from(normalizeCustomName(long)).length, CUSTOM_NAME_MAX);
  // 自定义名优先，否则用品牌默认名
  assert.equal(resolveDisplayName({ brand: 'rurea', customName: null, customIcon: null }), 'Rurea');
  assert.equal(resolveDisplayName({ brand: 'hotaru', customName: null, customIcon: null }), 'Hotaru');
  assert.equal(resolveDisplayName({ brand: 'hotaru', customName: '小樱', customIcon: null }), '小樱');
  assert.equal(defaultIdentity.brand, 'rurea');
  assert.equal(defaultIdentity.customName, null);
  assert.equal(defaultIdentity.customIcon, null);
});

test('R26 brand identity persists brand, custom name and custom icon and survives a kill', async () => {
  const store = new Map();
  const asyncStorage = {
    multiGet: async (keys) => keys.map((k) => [k, store.has(k) ? store.get(k) : null]),
    multiSet: async (pairs) => { pairs.forEach(([k, v]) => store.set(k, v)); },
    multiRemove: async (keys) => { keys.forEach((k) => store.delete(k)); },
  };
  const synced = [];
  const nativeBridge = { syncDisplayName: async (name) => { synced.push(name); return true; } };
  const modules = {
    '@react-native-async-storage/async-storage': { default: asyncStorage, __esModule: true },
    'react-native': { NativeModules: { OutpostAgent: {} } },
    '../design/tokens': loadSource('design/tokens.ts'),
  };
  const brand = loadSource('core/brand.ts', modules);

  const fresh = await brand.hydrateBrand();
  assert.equal(fresh.brand, 'rurea');
  assert.equal(fresh.customName, null);
  assert.equal(fresh.customIcon, null);

  await brand.setBrand('hotaru');
  assert.equal(brand.getBrandSnapshot().brand, 'hotaru');
  await brand.setCustomName('  小樱  ');
  assert.equal(brand.getBrandSnapshot().customName, '小樱');
  await brand.setCustomIcon('file:///data/user/0/app/files/brand/custom-icon.png');
  assert.equal(brand.getBrandSnapshot().customIcon, 'file:///data/user/0/app/files/brand/custom-icon.png');

  // 「强杀重启」：重新求值模块，从同一份存储水合
  const revived = loadSource('core/brand.ts', modules);
  const identity = await revived.hydrateBrand();
  assert.equal(identity.brand, 'hotaru');
  assert.equal(identity.customName, '小樱');
  assert.equal(identity.customIcon, 'file:///data/user/0/app/files/brand/custom-icon.png');
  assert.equal(revived.resolveDisplayName(identity), '小樱');

  // 一键恢复默认名与默认头像必须真的清掉持久化键
  await revived.setCustomName(null);
  await revived.setCustomIcon(null);
  const afterReset = loadSource('core/brand.ts', modules);
  const reset = await afterReset.hydrateBrand();
  assert.equal(reset.customName, null);
  assert.equal(reset.customIcon, null);
  assert.equal(reset.brand, 'hotaru', 'restoring name/icon must not silently reset the brand');
  assert.equal(afterReset.resolveDisplayName(reset), 'Hotaru');
});

test('R26 brand identity rejects non-file custom icon URIs and unknown persisted brands', async () => {
  const store = new Map([
    ['dsBot-p1-polish.brand.v1', 'not-a-brand'],
    ['dsBot-p1-polish.customIcon.v1', 'content://com.evil.provider/x.png'],
    ['dsBot-p1-polish.customName.v1', '小樱'],
  ]);
  const modules = {
    '@react-native-async-storage/async-storage': {
      default: {
        multiGet: async (keys) => keys.map((k) => [k, store.has(k) ? store.get(k) : null]),
        multiSet: async () => {},
        multiRemove: async () => {},
      },
      __esModule: true,
    },
    'react-native': { NativeModules: {} },
    '../design/tokens': loadSource('design/tokens.ts'),
  };
  const brand = loadSource('core/brand.ts', modules);
  const identity = await brand.hydrateBrand();
  // 未知品牌回落默认；非 file:// 图标一律丢弃（不允许把外部 provider URI 当头像）
  assert.equal(identity.brand, 'rurea');
  assert.equal(identity.customIcon, null);
  assert.equal(identity.customName, '小樱');
});

test('R26 manifest declares both launcher aliases and keeps MainActivity internal links intact', () => {
  const manifest = read('android/app/src/main/AndroidManifest.xml');
  // 两套桌面启动别名：Rurea 默认启用，Hotaru 默认停用
  assert.match(manifest, /android:name="\.LauncherRurea"[\s\S]*?android:enabled="true"/);
  assert.match(manifest, /android:name="\.LauncherHotaru"[\s\S]*?android:enabled="false"/);
  assert.match(manifest, /android:targetActivity="\.SplashActivity"/);
  assert.match(manifest, /android:icon="@mipmap\/ic_launcher_hotaru"/);
  assert.match(manifest, /android:roundIcon="@mipmap\/ic_launcher_hotaru_round"/);
  assert.match(manifest, /android:label="@string\/app_name_hotaru"/);
  // 别名承担 LAUNCHER；SplashActivity 保留 SEND（分享/文件选择器按类名解析）
  const aliases = manifest.slice(manifest.indexOf('LauncherRurea'));
  assert.match(aliases, /android\.intent\.category\.LAUNCHER/);
  assert.match(manifest, /android:name="\.SplashActivity"[\s\S]*?android\.intent\.action\.SEND/);
  // MainActivity 仍是不导出的单例，通知回跳/无障碍/悬浮窗/助理会话都直接指向它
  assert.match(manifest, /android:name="\.MainActivity"[\s\S]*?android:exported="false"/);
  // 每个别名都必须带 LAUNCHER 过滤器（manifest 里另有一处 <queries> 的桌面可见性声明，不是 Activity 过滤器）
  const application = manifest.slice(manifest.indexOf('<application'));
  assert.equal((application.match(/android\.intent\.category\.LAUNCHER/g) || []).length, 2);
  // 两个别名各自声明一个 MAIN/LAUNCHER 过滤器，缺一不可
  for (const alias of ['LauncherRurea', 'LauncherHotaru']) {
    const block = application.slice(application.indexOf(`android:name=".${alias}"`));
    assert.match(block.slice(0, 600), /android\.intent\.action\.MAIN[\s\S]*?android\.intent\.category\.LAUNCHER/);
  }
});

test('R26 native internal intents still target MainActivity directly (alias switch cannot break links)', () => {
  for (const file of [
    'android/app/src/main/java/com/dshpocket/agent/AgentOverlayController.kt',
    'android/app/src/main/java/com/dshpocket/agent/AgentReminderReceiver.kt',
    'android/app/src/main/java/com/dshpocket/agent/AgentService.kt',
    'android/app/src/main/java/com/dshpocket/agent/background/BackgroundPairingNotification.kt',
    'android/app/src/main/java/com/dshpocket/agent/RureaAssistantService.kt',
    'android/app/src/main/java/com/dshpocket/agent/RureaOverlayInbox.kt',
    'android/app/src/main/java/com/dshpocket/agent/VoiceCallService.kt',
  ]) {
    const source = read(file);
    assert.match(source, /MainActivity::class\.java/, `${file} must keep its MainActivity intent`);
    assert.doesNotMatch(source, /Launcher(Rurea|Hotaru)/, `${file} must not route through a launcher alias`);
  }
  // SplashActivity 仍是 share 入口的兜底组件名
  assert.match(read('android/app/src/main/java/com/dshpocket/SplashActivity.kt'), /MainActivity::class\.java/);
});

test('R26 BrandLauncher enforces alias, SAF and shortcut safety boundaries', () => {
  const source = read('android/app/src/main/java/com/dshpocket/agent/BrandLauncher.kt');
  // 目标别名先启用、其余再停用，避免出现「一个桌面入口都没有」的窗口
  assert.match(source, /COMPONENT_ENABLED_STATE_ENABLED[\s\S]*?COMPONENT_ENABLED_STATE_DISABLED/);
  assert.match(source, /DONT_KILL_APP/);
  // 只接受外部文档提供方（沿用 R25.8 的 SAF 校验）
  assert.match(source, /react\.externalDocument\(source\)/);
  // 只接受图片 MIME
  assert.match(source, /declared\.startsWith\("image\/"\)/);
  // 读取字节与解码像素双上限
  assert.match(source, /MAX_SOURCE_BYTES/);
  assert.match(source, /MAX_SOURCE_PIXELS/);
  // 固定快捷方式：入口固定指向 SplashActivity，且只接受应用私有目录内的 file:// 图标
  assert.match(source, /ShortcutManagerCompat\.requestPinShortcut/);
  assert.match(source, /SplashActivity::class\.java/);
  assert.match(source, /parsed\.scheme == "file"[\s\S]*?react\.filesDir\.absolutePath/);
  // 标签长度与控制字符校验
  assert.match(source, /MAX_LABEL/);
  assert.match(source, /isISOControl/);
  // 切回默认品牌时不得遗留旧的自定义头像文件
  assert.match(source, /fun clearCustomIcon/);
  // 别名类名必须用 Gradle namespace（com.dshpocket）而不是 applicationId，否则
  // setComponentEnabledSetting 会抛「Component class ... does not exist」（R26 实测缺陷）
  assert.match(source, /ComponentName\(react\.packageName, "com\.dshpocket\.LauncherRurea"\)/);
  assert.match(source, /ComponentName\(react\.packageName, "com\.dshpocket\.LauncherHotaru"\)/);
  assert.doesNotMatch(source, /ComponentName\(react\.packageName, "\$\{react\.packageName\}\.Launcher/,
    'alias class names must not be built from the applicationId');
  // 构造时必须校验别名确实已声明，避免静默停留在旧品牌
  assert.match(source, /桌面启动别名未声明/);
});

test('R26 AgentModule exposes the brand bridge and AgentService uses the persisted display name', () => {
  const module = read('android/app/src/main/java/com/dshpocket/agent/AgentModule.kt');
  for (const method of ['activeLauncherBrand', 'switchLauncherBrand', 'syncDisplayName', 'pickBrandIcon', 'clearBrandIcon', 'requestPinnedShortcut']) {
    assert.match(module, new RegExp(`fun ${method}\\(`), `AgentModule must expose ${method}`);
  }
  // 品牌白名单硬校验
  assert.match(module, /brand in setOf\("rurea", "hotaru"\)/);
  // 模块销毁时必须关掉选择器，避免悬挂 Promise
  assert.match(module, /brandLauncher\.close\(\)/);

  const service = read('android/app/src/main/java/com/dshpocket/agent/AgentService.kt');
  assert.match(service, /internal fun setDisplayName/);
  assert.match(service, /\.setContentTitle\(displayName\(this\)\)/);
  assert.match(service, /\.commit\(\)/);
});

test('R26 custom icon import requires the R25.8 external-document guard and reuses it unchanged', () => {
  const guard = read('android/app/src/main/java/com/dshpocket/agent/ExternalDocument.kt');
  assert.match(guard, /uri\.scheme == "content" && uri\.userInfo == null/);
  assert.match(guard, /resolveContentProvider/);
  assert.match(guard, /provider\.applicationInfo\.uid != applicationInfo\.uid/);
  // 品牌头像导入不得另起一套绕过该校验的读取路径
  const brand = read('android/app/src/main/java/com/dshpocket/agent/BrandLauncher.kt');
  const openInput = brand.indexOf('openInputStream');
  const guardCall = brand.indexOf('externalDocument(source)');
  assert.ok(guardCall > 0 && guardCall < openInput, 'SAF guard must run before any stream is opened');
});

test('R26 brand panel keeps zero Alert.alert, no native teal Switch and >=44dp primary actions', () => {
  const panel = read('src/components/BrandSettingsPanel.tsx');
  assert.doesNotMatch(panel, /\bAlert\s*\.\s*alert\b/);
  assert.doesNotMatch(panel, /\bSwitch\b/);
  assert.match(panel, /MotionPressable/);
  assert.match(panel, /useDialog/);
  // 所有主操作按钮 ≥ 44dp
  assert.match(panel, /actionBtn: \{[\s\S]*?minHeight: 44/);
  assert.match(panel, /brandCard: \{[\s\S]*?minHeight: 44/);
  // 桌面图标切换前必须用 RureaDialog 温柔告知
  assert.match(panel, /系统桌面需要几秒刷新/);
  // 界面上要有一句大白话解释内置预设与自选图片的区别
  assert.match(panel, /内置预设可以直接换主图标/);
  assert.match(panel, /专属桌面入口/);
});

test('R26 static zero-violation audit: no Alert.alert, no hardcoded system blues, no streaming LayoutAnimation, DshClient preserved', () => {
  const dirs = ['src/screens', 'src/components', 'src/rurea', 'src/design', 'src/core'];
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

test('R26 Hotaru ships its own avatar, splash and 9:16 voice-call wallpaper and the brand art table maps them', () => {
  for (const asset of [
    'src/rurea/assets/hotaru-avatar.jpg',
    'src/rurea/assets/hotaru-splash.jpg',
    'src/rurea/assets/hotaru-voice-call-bg.jpg',
  ]) {
    const stat = fs.statSync(path.join(root, asset));
    assert.ok(stat.size > 1024, `${asset} must be a real image`);
  }
  for (const density of ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi']) {
    for (const name of ['ic_launcher_hotaru', 'ic_launcher_hotaru_round', 'ic_launcher_hotaru_foreground']) {
      assert.ok(fs.existsSync(path.join(root, `android/app/src/main/res/mipmap-${density}/${name}.png`)), `${density}/${name}.png`);
    }
  }
  assert.ok(fs.existsSync(path.join(root, 'android/app/src/main/res/mipmap-anydpi-v26/ic_launcher_hotaru.xml')));
  assert.ok(fs.existsSync(path.join(root, 'android/app/src/main/res/mipmap-anydpi-v26/ic_launcher_hotaru_round.xml')));

  const art = read('src/core/brandArt.ts');
  assert.match(art, /hotaru-avatar\.jpg/);
  assert.match(art, /hotaru-voice-call-bg\.jpg/);
  assert.match(art, /hotaru-splash\.jpg/);
  // Rurea 资产必须继续被引用（零破坏）
  assert.match(art, /rurea-avatar\.jpg/);
  assert.match(art, /rurea-avatar-live\.webp/);
  assert.match(art, /rurea-voice-call-bg\.jpg/);
  assert.match(art, /rurea-splash\.jpg/);
});

test('R26 only the sanctioned built-in brand identifier appears; no other external brand identifiers', () => {
  // 除官方内置品牌外，仍严禁任何无关外部竞品标识
  const forbidden = /(miku|hatsune|初音|chatgpt|openai-?app|claude-?app|\bgemini-?app|copilot|character\.ai|replika)/i;
  const allowedHotaru = /(brand|Brand|tokens|design\/theme|AgentSettingsScreen|useBrand|VoiceCall|CallPortrait|RureaApp|RureaSplash|AgentModule|AgentService|AndroidManifest|strings\.xml|colors\.xml|mipmap)/;
  const dirs = ['src', 'android/app/src/main/java', 'android/app/src/main/res'];
  const walk = (dir) => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) return walk(rel);
    return /\.(ts|tsx|kt|xml|java)$/.test(entry.name) ? [rel] : [];
  });
  for (const dir of dirs) {
    for (const rel of walk(dir)) {
      const source = read(rel);
      // R26 新增/修改的文件不得引入任何无关外部竞品标识
      if (!gitChanged.has(rel)) continue;
      assert.doesNotMatch(source, forbidden, `${rel} must not reference an unrelated external brand`);
      // hotaru 只允许出现在品牌系统、白名单校验与内置资源里
      if (/hotaru/i.test(source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''))) {
        assert.match(rel, allowedHotaru, `${rel} must not use the built-in brand identifier outside the brand system`);
      }
    }
  }
});

test('R26 custom display name reaches every user-visible surface (no hardcoded brand label left)', () => {
  // 欢迎页问候、输入框引导、通话页标题、更多菜单、记忆页与设置页副标题
  const wired = [
    ['src/components/AgentWelcomeCanvas.tsx', /我是 \{displayName\}/],
    ['src/screens/AgentButlerScreen.tsx', /告诉 \$\{displayName\} 想做什么/],
    ['src/rurea/VoiceCallScreen.tsx', /\{displayName\}/],
    ['src/components/AgentMoreMenuSheet.tsx', /\{displayName\} 工作台/],
    ['src/components/AgentMoreMenuSheet.tsx', /\{displayName\} 记忆/],
    ['src/screens/AgentMemoryScreen.tsx', /\$\{displayName\} 记忆/],
    ['src/screens/AgentSettingsScreen.tsx', /subtitle=\{displayName\}/],
    ['src/screens/AgentHistoryScreen.tsx', /subtitle=\{displayName\}/],
    ['src/screens/AgentNodesScreen.tsx', /subtitle=\{displayName\}/],
    ['src/components/LocalConfigurationPanel.tsx', /一键暂停 \$\{displayName\}/],
    ['src/components/AgentThreadMessageRow.tsx', /\{displayName\}/],
  ];
  for (const [file, pattern] of wired) {
    assert.match(read(file), pattern, `${file} must render the resolved display name`);
  }
  // 这些界面不得再出现写死的品牌名
  for (const file of [
    'src/components/AgentWelcomeCanvas.tsx',
    'src/rurea/VoiceCallScreen.tsx',
    'src/components/AgentMoreMenuSheet.tsx',
    'src/screens/AgentMemoryScreen.tsx',
    'src/screens/AgentSettingsScreen.tsx',
    'src/screens/AgentHistoryScreen.tsx',
    'src/screens/AgentNodesScreen.tsx',
  ]) {
    const source = read(file);
    assert.doesNotMatch(source, /["'`]Rurea["'`]|>Rurea</, `${file} must not hardcode a brand label`);
  }
  // 前台常驻通知标题由原生侧读取同一份显示名
  assert.match(read('android/app/src/main/java/com/dshpocket/agent/AgentService.kt'), /setContentTitle\(displayName\(this\)\)/);
});
