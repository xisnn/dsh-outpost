/**
 * 当前 App 版本号。
 *
 * 单一来源：`rurea-mobile/package.json` 的 version。
 * CI 会用 tag（如 v0.2.0）覆盖它，保证「安装包版本」和「更新检查基准」一致。
 *
 * 读不到 package.json 时（单测里的组件沙箱按相对路径解析源码，读不到仓库根的 json）
 * 退到兜底值，而不是让整个模块加载失败。
 */
let raw = '0.0.0';
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  raw = require('../../package.json').version ?? raw;
} catch {
  raw = '0.0.0';
}

/** 纯版本号，如 "0.2.0" */
export const APP_VERSION = raw.replace(/^v/i, '');

/** 展示用，如 "v0.2.0" */
export const APP_VERSION_LABEL = `v${APP_VERSION}`;
