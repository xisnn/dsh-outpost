import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const mobileDir = path.resolve(import.meta.dirname, '..');
const repoDir = path.resolve(mobileDir, '..');
const read = (file) => fs.readFileSync(path.join(repoDir, file), 'utf8');

const packageJson = JSON.parse(read('rurea-mobile/package.json'));
const packageLock = JSON.parse(read('rurea-mobile/package-lock.json'));
const workflow = read('.github/workflows/android.yml');
const updater = read('rurea-mobile/src/core/updater.ts');

const releaseBody = workflow.slice(workflow.indexOf('          body: |'));

test('Rurea mobile package keeps legacy identity while exposing the standalone product description', () => {
  assert.equal(packageJson.name, packageLock.name);
  assert.equal(packageJson.version, packageLock.version);
  assert.match(packageJson.description, /Rurea/);
  assert.match(packageJson.description, /手机 AI 助手/);
  assert.match(packageJson.description, /本机记忆/);
});

test('Android release façade uses Rurea assets and keeps upgrade and signing gates intact', () => {
  assert.match(workflow, /name: rurea-test-apk/);
  assert.match(workflow, /cp "\$APK" "out\/rurea-\$\{VERSION\}\.apk"/);
  assert.match(workflow, /name: rurea-release-apk/);
  assert.match(releaseBody, /## Rurea \$\{\{ steps\.ver\.outputs\.tag \}\}/);
  assert.match(releaseBody, /`rurea-\$\{\{ steps\.ver\.outputs\.tag \}\}\.apk`/);
  assert.match(releaseBody, /SHA256SUMS\.txt/);
  assert.match(releaseBody, /SHA-256/);
  assert.match(releaseBody, /com\.dshpocket/);
  assert.doesNotMatch(releaseBody, /## DSH Outpost .*文件预览、会话操作与界面优化/);
  assert.doesNotMatch(releaseBody, /v0\.18\.3/);

  assert.match(workflow, /\[ "\$PKG" = "com\.dshpocket" \]/);
  assert.match(workflow, /DEBUG_CERT_SHA256=/);
  assert.match(workflow, /EXPECTED_CERT_SHA256/);
  assert.match(workflow, /sha256sum \*\.apk > SHA256SUMS\.txt/);
  assert.match(workflow, /Verified|apksigner/);
});

test('App and manual update checks target the Rurea release feed', () => {
  assert.match(updater, /const OWNER = 'xisnn';/);
  assert.match(updater, /const REPO = 'Rurea';/);
  assert.ok(updater.includes('https://api.github.com/repos/${OWNER}/${REPO}/releases/latest'));
  assert.ok(read('rurea-mobile/tests/manual/check-update.mjs').includes('https://api.github.com/repos/xisnn/Rurea/releases/latest'));
});

test('In-app updater stores Rurea APKs and cleans legacy cache names', () => {
  assert.match(updater, /`\$\{dir\}\/rurea-\$\{release\.version\}\.apk`/);
  assert.match(updater, /\^\(\?:rurea\|dsh-outpost\)-/);
});
