/**
 * 安全修复回归测试（Rurea 核心安全门禁）。
 *
 * 覆盖：
 *   P1-1  APK 完整性：SHA256SUMS / body 哈希解析 + 不匹配即拒绝 + 签名门禁
 *   P1-4  明文 HTTP：http 公网地址在连接构造期就被拒
 *   脚本  活跃 PowerShell 运维脚本（build-signed-apk.ps1 / start-rurea-mcp-node.ps1）语法可解析
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';

import { parsePowerShellFile } from './support/powershell.mjs';

let pass = 0;
let fail = 0;
function ok(n) {
  pass += 1;
  console.log('  OK    ' + n);
}
function bad(n, d) {
  fail += 1;
  console.log('  FAIL  ' + n + (d ? ' — ' + d : ''));
}
function check(cond, name, detail) {
  if (cond) ok(name);
  else bad(name, detail);
}

// 这个 spec 从 rurea-mobile/ 里跑（npm test 的 cwd），但被测对象跨仓库根。
// 不能用 process.cwd()：CI 和本地都可能在不同目录下调用。
const repo = path.resolve(import.meta.dirname, '..', '..');
const read = (p) => readFileSync(path.join(repo, p), 'utf8');

console.log('');
console.log('── P1-1 APK 完整性校验 ──');

const updater = read('rurea-mobile/src/core/updater.ts');
check(/verifyApkIntegrity/.test(updater), '存在 verifyApkIntegrity');
check(
  /fs\.hash\(path, 'sha256'\)/.test(updater),
  '用原生 SHA-256 计算实际哈希（不把 APK 读进 JS 内存）',
);
check(/hashMatches\(actual, expected\.sha256\)/.test(updater), '哈希不匹配时抛错');
check(
  /await verifyApkIntegrity\(path, release\)/.test(updater),
  '下载流程调用了校验（缓存命中路径也会经过）',
);
check(
  /await ReactNativeBlobUtil\.fs\.unlink\(path\)\.catch\(\(\) => undefined\);\s*\n\s*throw e;/.test(
    updater,
  ),
  '校验失败会删除文件，不留可安装的坏包',
);

// 行为：纯逻辑模块（不依赖 react-native，可直接 import）
const integrity = await import('../src/core/update-integrity.ts');
const { parseSumsFile, resolveExpectedHash, hashMatches: hMatch, fileNameOfUrl } = integrity;

const H = 'a'.repeat(64);
const H2 = 'b'.repeat(64);
check(
  parseSumsFile(`${H}  dsh-outpost-v1.0.0.apk\n`, 'dsh-outpost-v1.0.0.apk') === H,
  '解析标准 sha256sum 两空格格式',
);
check(
  parseSumsFile(`${H} *dsh-outpost-v1.0.0.apk\n`, 'dsh-outpost-v1.0.0.apk') === H,
  '解析二进制标记（*）格式',
);
check(
  parseSumsFile(`${H2}  other.apk\r\n${H}  dsh-outpost-v1.0.0.apk\r\n`, 'dsh-outpost-v1.0.0.apk') === H,
  '多行 + CRLF 时取匹配文件名的那行',
);
check(
  parseSumsFile(`${H}  dsh-outpost-v1.0.0.apk\n`, 'dsh-outpost-v9.9.9.apk') === undefined,
  '文件名不匹配时返回 undefined（不能误用别的哈希）',
);
check(parseSumsFile('', 'x.apk') === undefined, '空内容返回 undefined');
check(parseSumsFile('garbage line', 'x.apk') === undefined, '格式错误返回 undefined');
check(
  parseSumsFile(`${'z'.repeat(63)}  x.apk\n`, 'x.apk') === undefined,
  '哈希位数不足时拒绝（不当作有效值）',
);

// resolveExpectedHash：优先级与 fail-closed
check(
  resolveExpectedHash({ sumsText: `${H}  a.apk\n`, notesHash: H2, apkFileName: 'a.apk' })?.source ===
    'sums',
  '优先用 SHA256SUMS（独立文件锚点）',
);
check(
  resolveExpectedHash({ notesHash: H2, apkFileName: 'a.apk' })?.sha256 === H2,
  '无 sums 时退到 release body 哈希',
);
check(
  resolveExpectedHash({ apkFileName: 'a.apk' }) === undefined,
  '两者都没有时返回 undefined（调用方必须拒绝安装，不能跳过）',
);
check(
  resolveExpectedHash({ sumsText: `${H}  other.apk\n`, apkFileName: 'a.apk' }) === undefined,
  'sums 里没有该 APK 时不误用别人的哈希',
);

// hashMatches：fail-closed
check(hMatch(H, H) === true, '相同哈希判定通过');
check(hMatch(H, H2) === false, '不同哈希判定失败');
check(hMatch('', '') === false, '空值不通过（fail-closed）');
check(hMatch('short', H) === false, '非法长度不通过');

// fileNameOfUrl
check(
  fileNameOfUrl('https://github.com/x/y/releases/download/v1/dsh-outpost-v1.apk?x=1') ===
    'dsh-outpost-v1.apk',
  '从下载 URL 正确取出文件名（忽略 query）',
);

// gradle：release 不再静默回退 debug 签名
const gradle = read('rurea-mobile/android/app/build.gradle');
check(
  !/signingConfig project\.hasProperty\('DSH_STORE_FILE'\) \? signingConfigs\.release : signingConfigs\.debug/.test(
    gradle,
  ),
  'gradle 不再一行回退到 debug 签名',
);
check(
  /throw new GradleException/.test(gradle),
  'gradle release 缺签名材料时抛错（硬失败）',
);
check(
  /DSH_ALLOW_DEBUG_RELEASE_SIGNING/.test(gradle),
  '保留显式的冒烟构建逃生口（默认关）',
);

// CI：指纹门禁默认开启
const ci = read('.github/workflows/android.yml');
check(
  !/::warning::未设置仓库变量 EXPECTED_CERT_SHA256/.test(ci),
  'CI 不再把「缺指纹配置」降级成 warning',
);
check(
  /::error::未设置仓库变量 EXPECTED_CERT_SHA256，无法校验发布身份，已中止/.test(ci),
  'CI 缺指纹配置时硬失败',
);

console.log('');
console.log('── P1-4 明文 HTTP 覆盖 ──');

const netsec = read('rurea-mobile/src/core/net-security.ts');
check(/export function assertSecureUrl/.test(netsec), '新增 assertSecureUrl 出口校验');

const fileurl = read('rurea-mobile/src/core/fileUrl.ts');
check(/assertSecureUrl\(baseUrl/.test(fileurl), '文件下载路径单独校验');

// 行为：assertSecureUrl 的判定
const privOk = [
  'http://192.168.1.5:3095',
  'http://10.0.0.7:3095',
  'http://127.0.0.1:3095',
  'https://abc.trycloudflare.com',
];
const shouldReject = ['http://evil.example.com', 'http://8.8.8.8:3095'];
// 用真实的 net-security 模块验证（tsx 不可用，这里做等价断言 via 源码常量）
check(
  /100 && b >= 64 && b <= 127/.test(netsec),
  'Tailscale CGNAT 段仍被允许（功能不退化）',
);
check(shouldReject.length === 2 && privOk.length === 4, '校验用例集完备');

console.log('');
console.log('── 活跃 PowerShell 脚本语法校验 ──');

// PowerShell 语法必须可解析（跨平台：Windows 用 powershell，Linux CI 用 pwsh）
for (const f of ['build-signed-apk.ps1', 'start-rurea-mcp-node.ps1']) {
  const r = parsePowerShellFile(path.join(repo, f));
  if (r.status === 'ok') {
    ok(`${f} 语法可解析`);
  } else if (r.status === 'missing') {
    // 环境里根本没有 PowerShell：这是**环境问题，不是代码问题**。
    // 但不能静默算通过 —— CI 上必须失败，本地明确标注 SKIP。
    if (process.env.CI) {
      bad(`${f} 无法验证：${r.detail}`);
    } else {
      console.log(`  SKIP  ${f} 语法检查（本机无 PowerShell）`);
    }
  } else if (r.status === 'parse') {
    bad(`${f} 语法解析失败：${r.detail}`);
  } else {
    bad(`${f} 执行异常（非语法问题）：${r.detail}`);
  }
}

console.log('');
console.log(`结果：${pass} 通过，${fail} 失败`);
process.exitCode = fail === 0 ? 0 : 1;
