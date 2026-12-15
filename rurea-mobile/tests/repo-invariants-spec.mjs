/**
 * 仓库级不变量门禁（Wave 2 收口版）。
 *
 * 将此前分散在 20+ 份历史 agent-r* 测试里的同类红线扫描统一收口到这一处：
 *   1. 全站生产 RN 代码 0 Alert.alert、0 硬编码系统蓝、流式聊天 0 LayoutAnimation；
 *   2. Rurea Agent 界面 0 遗留 DshClient / useApp / AppContext / structuredClone；
 *   3. 确定性文件系统扫描（不依赖浅克隆会静默空转的 git diff 基线）：
 *      生产源码与资源 0 无关外部竞品标识、内置品牌 hotaru 仅限品牌/主题/资源边界；
 *   4. Android Manifest 唯一入口、明文传输拦截、系统助手查询白名单与三铁律安全策略；
 *   5. 远程离线包 HTTPS + 禁重定向、内置资源卫生与 SKILL.md frontmatter；
 *   6. 二级页单行 Header 规范、CONTRIBUTING.md 复用规范、生产 src/ 零引用 acceptance/；
 *   7. 测试套件卫生：test:chain 无重复 spec、无孤儿 top-level spec、无孤儿 test:* script。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { containsExternalReference } from './support/reference-check.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(here, '..');
const repoRoot = path.resolve(mobileRoot, '..');

const readMobile = (rel) => fs.readFileSync(path.join(mobileRoot, rel), 'utf8');
const readRepo = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

function walkFiles(baseDir, extPattern) {
  const out = [];
  if (!fs.existsSync(baseDir)) return out;
  for (const entry of fs.readdirSync(baseDir, { withFileTypes: true })) {
    const full = path.join(baseDir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full, extPattern));
    else if (!extPattern || extPattern.test(entry.name)) out.push(full);
  }
  return out;
}

const relMobile = (abs) => path.relative(mobileRoot, abs).replace(/\\/g, '/');

test('1. production RN code has zero Alert.alert, zero hardcoded system blues, and zero streaming LayoutAnimation', () => {
  const forbiddenBlue = /#(?:007aff|5ac8fa|2196f3|3b82f6|0a84ff)\b/i;
  const srcFiles = walkFiles(path.join(mobileRoot, 'src'), /\.(ts|tsx)$/);
  assert.ok(srcFiles.length > 50, 'expected production src files to exist');

  for (const file of srcFiles) {
    const rel = relMobile(file);
    const source = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(source, /\bAlert\s*\.\s*alert\b/, `${rel} must not use native Alert.alert`);
    assert.doesNotMatch(source, forbiddenBlue, `${rel} must not hardcode system blue`);
    assert.doesNotMatch(source, /<Header\b[^>]*\bsubtitle=/, `${rel} must keep clean single-line Header without subtitle`);
  }

  for (const rel of [
    'src/screens/AgentButlerScreen.tsx',
    'src/components/AgentThreadMessageRow.tsx',
    'src/components/AgentStreamingReply.tsx',
  ]) {
    assert.doesNotMatch(readMobile(rel), /LayoutAnimation/, `${rel} must not trigger LayoutAnimation on streaming chat`);
  }
});

test('2. Rurea Agent UI stays isolated from legacy DSH AppContext and structuredClone', () => {
  assert.doesNotMatch(readMobile('src/rurea/RureaApp.tsx'), /\bDshClient\b/);

  const agentUiFiles = walkFiles(path.join(mobileRoot, 'src'), /\.(ts|tsx)$/).filter((file) =>
    /^Agent.*\.(ts|tsx)$/i.test(path.basename(file)),
  );
  assert.ok(agentUiFiles.length > 0, 'expected Agent UI files');
  for (const file of agentUiFiles) {
    const rel = relMobile(file);
    const source = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(source, /\b(?:useApp|AppContext)\b/, `${rel} must stay isolated from legacy AppContext`);
  }
  assert.doesNotMatch(readMobile('src/core/agent.ts'), /\bstructuredClone\b/, 'src/core/agent.ts must not rely on structuredClone');
});

test('3. deterministic production source audit: zero external brand references and hotaru stays within brand boundaries', () => {
  // Explicitly walks the filesystem instead of `git diff <sha>` so shallow CI clones
  // can never silently catch and skip this audit.
  const allowedHotaru =
    /(brand|Brand|tokens|design\/theme|AgentSettingsScreen|useBrand|VoiceCall|CallPortrait|RureaApp|RureaSplash|AgentModule|AgentService|AgentRuntime|SplashActivity|styles\.xml|AndroidManifest|strings\.xml|colors\.xml|mipmap|BuddyAvatar|BuddyPanel|AgentOverlayController)/;

  const files = [
    ...walkFiles(path.join(mobileRoot, 'src'), /\.(ts|tsx)$/),
    ...walkFiles(path.join(mobileRoot, 'android', 'app', 'src', 'main', 'java'), /\.(kt|java)$/),
    ...walkFiles(path.join(mobileRoot, 'android', 'app', 'src', 'main', 'res'), /\.xml$/),
    ...walkFiles(path.join(mobileRoot, 'android', 'app', 'src', 'main', 'assets', 'skills'), /\.md$/),
  ];
  assert.ok(files.length > 200, `expected >200 production files to audit, got ${files.length}`);

  for (const file of files) {
    const rel = relMobile(file);
    const source = fs.readFileSync(file, 'utf8');
    assert.ok(!containsExternalReference(source), `${rel} must not contain unrelated external reference identifiers`);
    const codeOnly = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    if (/hotaru/i.test(codeOnly)) {
      assert.match(rel, allowedHotaru, `${rel} must not use built-in brand identifier outside the brand system`);
    }
  }
});

test('4. Android manifest, safety iron rules, and HTTPS pack download boundaries stay intact', () => {
  const manifest = readMobile('android/app/src/main/AndroidManifest.xml');
  const appStart = manifest.indexOf('<application');
  assert.ok(appStart >= 0, 'AndroidManifest.xml must declare <application>');
  const appBlock = manifest.slice(appStart);

  // Single Rurea launcher + non-exported MainActivity
  assert.equal((appBlock.match(/android\.intent\.category\.LAUNCHER/g) || []).length, 1);
  assert.doesNotMatch(appBlock, /activity-alias|LauncherHotaru|LauncherRurea/);
  assert.match(appBlock, /android:name="\.SplashActivity"[\s\S]*?android\.intent\.action\.MAIN[\s\S]*?android\.intent\.category\.LAUNCHER/);
  assert.match(appBlock, /android:name="\.SplashActivity"[\s\S]*?android\.intent\.action\.SEND/);
  assert.match(appBlock, /android:name="\.SplashActivity"[\s\S]*?android\.intent\.action\.SEND_MULTIPLE/);
  assert.match(manifest, /android:name="\.MainActivity"[\s\S]*?android:exported="false"/);

  // Network security & system assistant declarations
  assert.match(manifest, /android:networkSecurityConfig="@xml\/network_security_config"/);
  assert.doesNotMatch(manifest, /android:usesCleartextTraffic="true"/);
  assert.match(manifest, /android\.intent\.action\.ASSIST/);
  assert.match(manifest, /android\.permission\.BIND_VOICE_INTERACTION/);

  const queriesMatch = manifest.match(/<queries>[\s\S]*?<\/queries>/);
  assert.ok(queriesMatch, 'AndroidManifest.xml must declare <queries>');
  for (const pkg of [
    'com.miui.voiceassist',
    'com.vivo.ai.copilot',
    'com.vivo.assistant',
    'com.heytap.speechassist',
    'com.hihonor.magicvoice',
  ]) {
    assert.ok(queriesMatch[0].includes(`android:name="${pkg}"`), `<queries> must declare ${pkg}`);
  }

  // Three iron rules remain declared in ActionSafetyPolicy
  const safetyPolicy = readMobile('android/agent-core/src/main/kotlin/com/dshpocket/agent/core/ActionSafetyPolicy.kt');
  for (const code of ['PAYMENT_HARD_DENIED', 'PASSWORD_FIELD_BLOCKED', 'SELF_UI_WRITE_DENIED']) {
    assert.ok(safetyPolicy.includes(code), `ActionSafetyPolicy.kt must keep ${code}`);
  }

  // Remote pack downloads enforce TLS without automatic redirects
  for (const name of ['SpeechPacks.kt', 'AndroidLinuxSandbox.kt']) {
    const src = readMobile(`android/app/src/main/java/com/dshpocket/agent/${name}`);
    assert.match(src, /require\(uri\.scheme == "https" && [^\n]*uri\.userInfo == null\)/, name);
    assert.match(src, /instanceFollowRedirects = false/, name);
  }
});

test('5. bundled assets, built-in SKILL.md frontmatter, and CONTRIBUTING reuse norm stay clean', () => {
  const assetsDir = path.join(mobileRoot, 'android', 'app', 'src', 'main', 'assets');
  const assetFiles = walkFiles(assetsDir).map(relMobile);
  for (const rel of assetFiles) {
    assert.doesNotMatch(
      rel,
      /(?:final\.mdl|\.onnx|\.gguf|\.tflite|libvosk\.so|speech-pack.*\.zip)$/i,
      `bundled assets must not ship heavyweight offline speech binary: ${rel}`,
    );
  }

  const skillDocs = walkFiles(path.join(assetsDir, 'skills'), /^SKILL\.md$/);
  assert.ok(skillDocs.length >= 5, `expected >=5 built-in skills, got ${skillDocs.length}`);
  for (const docPath of skillDocs) {
    const rel = relMobile(docPath);
    const content = fs.readFileSync(docPath, 'utf8');
    assert.match(content, /^---\r?\nname:\s+\S+/, `${rel} must start with YAML frontmatter name`);
    assert.match(content, /\ndescription:\s+.+/, `${rel} must declare frontmatter description`);
    assert.match(content, /disclosure:\s*on-demand/, `${rel} must declare on-demand progressive disclosure`);
  }

  const contributing = readRepo('CONTRIBUTING.md');
  const structureIdx = contributing.indexOf('## 代码结构');
  const reuseIdx = contributing.indexOf('## 优先复用现有能力');
  const prIdx = contributing.indexOf('## 提 PR 前');
  assert.ok(structureIdx >= 0 && reuseIdx > structureIdx && prIdx > reuseIdx, 'CONTRIBUTING.md reuse section order');
  const reuseSection = contributing.slice(reuseIdx, prIdx);
  for (const key of ['先查本仓库已有的原生通道', '优先复用已授权的现有通道', 'Shizuku', '设计 token', '现有 store', '安全边界']) {
    assert.ok(reuseSection.includes(key), `CONTRIBUTING.md reuse section missing: ${key}`);
  }
});

test('6. production src/ contains no acceptance entries and no references to acceptance/', () => {
  assert.equal(
    fs.existsSync(path.join(mobileRoot, 'src', 'acceptance')),
    false,
    'rurea-mobile/src/acceptance/ must stay outside production src/ (under tests/acceptance/)',
  );
  const srcFiles = walkFiles(path.join(mobileRoot, 'src'), /\.(ts|tsx|js|jsx)$/);
  for (const file of srcFiles) {
    const rel = relMobile(file);
    const source = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(source, /['"][^'"]*acceptance\//, `${rel} must not import acceptance code`);
  }
});

test('7. package.json test:chain has zero duplicate specs, zero orphan spec files, and zero orphan test scripts', () => {
  const pkg = JSON.parse(readMobile('package.json'));
  const scripts = pkg.scripts ?? {};
  const leaves = [];
  const referencedScripts = new Set(['test', 'test:chain']);

  const walk = (key, stack = []) => {
    assert.ok(!stack.includes(key), `cyclic script reference: ${stack.concat(key).join(' -> ')}`);
    const val = scripts[key];
    assert.equal(typeof val, 'string', `missing script: ${key}`);
    referencedScripts.add(key);
    for (const part of val.split('&&').map((s) => s.trim()).filter(Boolean)) {
      const m = part.match(/^npm run ([\w:.-]+)$/);
      if (m) walk(m[1], stack.concat(key));
      else leaves.push(part);
    }
  };
  walk('test:chain');

  const specCounts = new Map();
  for (const cmd of leaves) {
    for (const match of cmd.match(/tests\/[\w.-]+-spec\.mjs/g) ?? []) {
      specCounts.set(match, (specCounts.get(match) ?? 0) + 1);
    }
  }

  const duplicates = [...specCounts.entries()].filter(([, count]) => count > 1);
  assert.deepEqual(duplicates, [], `specs executed more than once in test:chain: ${JSON.stringify(duplicates)}`);

  const diskSpecs = fs
    .readdirSync(path.join(mobileRoot, 'tests'))
    .filter((name) => name.endsWith('-spec.mjs'))
    .map((name) => `tests/${name}`)
    .sort();
  const orphanSpecs = diskSpecs.filter((spec) => !specCounts.has(spec));
  assert.deepEqual(orphanSpecs, [], `orphan top-level spec files not in test:chain: ${JSON.stringify(orphanSpecs)}`);

  const allTestScripts = Object.keys(scripts).filter((k) => k === 'test' || k.startsWith('test:'));
  const orphanScripts = allTestScripts.filter((k) => !referencedScripts.has(k));
  assert.deepEqual(orphanScripts, [], `orphan test:* scripts in package.json: ${JSON.stringify(orphanScripts)}`);
});
