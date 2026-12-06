import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(import.meta.dirname, '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');

test('伙伴头像目录使用官方头像、相册入口并保留旧值兼容', () => {
  const avatar = read('src/components/BuddyAvatar.tsx');
  const panel = read('src/components/BuddyPanel.tsx');
  const runtime = read('android/app/src/main/java/com/dshpocket/agent/AgentRuntime.kt');
  assert.match(avatar, /builtinAvatars/);
  assert.match(avatar, /brandArt\.rurea\.avatar/);
  assert.match(avatar, /brandArt\.hotaru\.avatar/);
  for (const legacy of ['leaf', 'moon', 'sun', 'flower']) assert.match(avatar, new RegExp(legacy));
  assert.match(panel, /creating \? 'rurea'/);
  assert.match(panel, /nativeBridge\.pickBrandIcon/);
  assert.match(runtime, /setOf\("rurea", "hotaru", "leaf", "moon", "sun", "flower"\)/);
});

test('伙伴会话头像统一到浮动头像、消息头像和信息面板', () => {
  const screen = read('src/screens/AgentButlerScreen.tsx');
  const row = read('src/components/AgentThreadMessageRow.tsx');
  const sheet = read('src/components/AgentSessionInfoSheet.tsx');
  assert.doesNotMatch(screen, /styles\.buddyTabRow/);
  assert.match(screen, /avatarValue=\{activeSession\?\.buddyId/);
  assert.match(screen, /onBuddyAvatar=/);
  assert.match(row, /onBuddyAvatar\?:/);
  assert.match(row, /查看伙伴面板/);
  assert.match(sheet, /buddyAvatarValue/);
  for (const action of ['派活', '主题记忆', '档案']) assert.match(sheet, new RegExp(action));
});

test('品牌启动第零帧从原生初始常量和启动别名主题读取', () => {
  const brand = read('src/core/brand.ts');
  const splash = read('android/app/src/main/java/com/dshpocket/SplashActivity.kt');
  const manifest = read('android/app/src/main/AndroidManifest.xml');
  const styles = read('android/app/src/main/res/values-v31/styles.xml');
  assert.match(brand, /initialBrand/);
  assert.match(splash, /splash_hotaru/);
  assert.match(splash, /selectedBrand/);
  assert.match(manifest, /LauncherHotaru[\s\S]*?SplashThemeHotaru/);
  assert.match(styles, /SplashThemeHotaru/);
});

test('步数预设、边界和配置字段完整接入', () => {
  const runtime = read('android/app/src/main/java/com/dshpocket/agent/AgentRuntime.kt');
  const store = read('android/app/src/main/java/com/dshpocket/agent/AgentSettingsStore.kt');
  const configuration = read('android/app/src/main/java/com/dshpocket/agent/LocalConfiguration.kt');
  const settings = read('src/screens/AgentSettingsScreen.tsx');
  assert.match(runtime, /DEFAULT_CLOUD_MAX_STEPS = 80/);
  assert.match(runtime, /cloudMaxSteps\(\)/);
  assert.match(store, /coerceIn\(10, 200\)/);
  assert.match(configuration, /maxSteps/);
  for (const value of [48, 80, 120]) assert.match(settings, new RegExp(String(value)));
  assert.match(settings, /10–200/);
});

test('悬浮球动态页面放宽校验但保留安全门', () => {
  const controller = read('android/app/src/main/java/com/dshpocket/agent/FloatingCapsuleController.kt');
  const safety = read('android/agent-core/src/main/kotlin/com/dshpocket/agent/core/CaptureTray.kt');
  assert.doesNotMatch(controller, /arcHandle\(\)/);
  assert.match(controller, /allowsDynamicPixels/);
  assert.match(controller, /after\.packageName == pkg/);
  assert.match(controller, /after\.windowId == screen\.windowId/);
  assert.match(controller, /summary\.ifBlank/);
  assert.match(safety, /!sensitive && !locked && !hardSensitiveNode/);
});

test('四套内置技能采用渐进披露正文包', () => {
  const store = read('android/app/src/main/java/com/dshpocket/agent/AgentSkillStore.kt');
  for (const slug of ['xhs-research', 'short-video-digest', 'cross-compare', 'structured-notes']) {
    const skill = read('android/app/src/main/assets/skills/' + slug + '/SKILL.md');
    assert.match(skill, /^---/);
    assert.match(skill, /disclosure: on-demand/);
    assert.match(store, new RegExp(slug));
  }
  assert.match(store, /ensureBuiltinPackage/);
  assert.match(store, /readSkill/);
});
