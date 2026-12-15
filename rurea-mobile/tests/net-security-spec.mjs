/**
 * 网络通信安全测试。
 *
 * 覆盖三件事：
 *   1. 明文 HTTP 只允许私有地址（公网必须 https）
 *   2. token 脱敏（不出现在错误信息 / 日志文本里）
 *   3. Android 侧配置没有「全局放开明文」还能保留局域网能力
 */

import { readFileSync } from 'node:fs';
import {
  checkBaseUrlSecurity,
  isPlainHttp,
  isPublicHost,
  redactUrl,
  safeErrorMessage,
} from '../src/core/net-security.ts';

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
function check(n, fn) {
  try {
    const r = fn();
    if (r === true) ok(n);
    else bad(n, String(r));
  } catch (e) {
    bad(n, e && e.message ? e.message : String(e));
  }
}

// ── 1. 地址安全校验 ─────────────────────────────────────────────
const ALLOW = [
  ['局域网 192.168', 'http://192.168.151.223:3095'],
  ['局域网 10.x', 'http://10.0.2.2:3095'],
  ['局域网 172.16-31', 'http://172.20.1.5:3095'],
  ['Tailscale 100.64/10', 'http://100.101.102.103:3095'],
  ['链路本地 169.254', 'http://169.254.1.1:3095'],
  ['回环', 'http://127.0.0.1:3095'],
  ['localhost', 'http://localhost:3095'],
  ['公网 https', 'https://xxx.trycloudflare.com'],
  ['公网 https 带 IP', 'https://203.0.113.5:443'],
];

for (const [name, url] of ALLOW) {
  check(`允许：${name}`, () => {
    const r = checkBaseUrlSecurity(url);
    return r === null ? true : `被拒了：${r}`;
  });
}

const DENY = [
  ['公网 http 域名', 'http://evil.example.com'],
  ['公网 http IP', 'http://203.0.113.5:3095'],
  ['公网 http 带端口', 'http://1.2.3.4:8080'],
  ['非 http 协议', 'ftp://192.168.1.1'],
  ['file 协议', 'file:///etc/passwd'],
];

for (const [name, url] of DENY) {
  check(`拒绝：${name}`, () => {
    const r = checkBaseUrlSecurity(url);
    return r !== null ? true : '居然放行了';
  });
}

check('畸形地址被拒', () => checkBaseUrlSecurity('not a url') !== null);
check('空串被拒', () => checkBaseUrlSecurity('') !== null);

// ── 2. token 脱敏 ───────────────────────────────────────────────
const TOKEN = 'UduFeAGTmhPNOMmx9dkLmYn3rmzuVPv6gFWnanrGE0E';

check('脱敏：URL 查询串里的 token', () => {
  const out = redactUrl(`http://192.168.1.1:3095/?token=${TOKEN}`);
  return !out.includes(TOKEN) && out.includes('token=***') ? true : out;
});

check('脱敏：Cookie 头', () => {
  const out = redactUrl(`Cookie: dsh-auth-abc=${TOKEN}`);
  return !out.includes(TOKEN) ? true : out;
});

check('脱敏：dsh-auth-xxx=v1.xxx', () => {
  const out = redactUrl(`dsh-auth-Kt_5zaFxzi=v1.eyJ2ZXJzaW9uIjoxfQ.sig`);
  return !out.includes('eyJ2ZXJzaW9uIjoxfQ') ? true : out;
});

check('脱敏：裸的长 token', () => {
  const out = redactUrl(`连接失败 ${TOKEN} 结束`);
  return !out.includes(TOKEN) ? true : out;
});

check('脱敏：不影响普通文本', () => {
  const out = redactUrl('局域网地址 192.168.1.1:3095，服务运行中');
  return out === '局域网地址 192.168.1.1:3095，服务运行中' ? true : out;
});

check('脱敏：safeErrorMessage 处理 Error', () => {
  const out = safeErrorMessage(new Error(`fetch failed for ?token=${TOKEN}`));
  return !out.includes(TOKEN) ? true : out;
});

check('脱敏：safeErrorMessage 处理非 Error', () => {
  const out = safeErrorMessage(`raw string with token=${TOKEN}`);
  return !out.includes(TOKEN) ? true : out;
});

// ── 3. Android 配置 ─────────────────────────────────────────────
const manifest = readFileSync(
  'android/app/src/main/AndroidManifest.xml',
  'utf8',
);
const nsc = readFileSync(
  'android/app/src/main/res/xml/network_security_config.xml',
  'utf8',
);

check('manifest 不再有 usesCleartextTraffic（避免和 NSC 语义打架）', () =>
  !manifest.includes('android:usesCleartextTraffic')
    ? true
    : '还在用 usesCleartextTraffic，会覆盖 NSC 的部分语义',
);

check('manifest 引用了 networkSecurityConfig', () =>
  manifest.includes('android:networkSecurityConfig="@xml/network_security_config"')
    ? true
    : '没引用网络配置',
);

check('NSC 允许明文（局域网必需）', () =>
  nsc.includes('cleartextTrafficPermitted="true"') ? true : '局域网会连不上',
);

check('debug 构建才信任用户证书', () => {
  const i = nsc.indexOf('debug-overrides');
  if (i < 0) return '没有 debug-overrides';
  return nsc.slice(i).includes('src="user"') ? true : 'debug 段里没有用户证书';
});

check('release 段不信任用户证书', () => {
  // base-config 里只能有系统证书
  const m = /<base-config[\s\S]*?<\/base-config>/.exec(nsc);
  if (!m) return '找不到 base-config';
  return !m[0].includes('src="user"') ? true : 'release 也信任用户证书，有 MITM 风险';
});

console.log('');
console.log(`结果：${pass} 通过，${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
