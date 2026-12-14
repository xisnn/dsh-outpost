/**
 * R27.14 手机设置自动化文案（B11）。
 *
 * 只出现手机设置里本来就有的词：开发者选项、USB 调试、无线调试、配对码。
 * 不说 adb、端口、shell、mDNS、TLS、Binder、uid、进程这类说法 ——
 * 用户在手机上找的是那几行开关，不是我们内部怎么连的。
 *
 * 黑名单由 `vendorSetupCopyViolations()` 锁死：新增文案带这些词，测试必须失败。
 */

export const VENDOR_SETUP_COPY = {
  'guide.title': '让 Rurea 能操作这台手机',
  'guide.deadEnd.title': '这台手机现在还连不上',
  'guide.deadEnd.body': '系统设置里找不到开发者选项，也没有无线调试。请换一台手机，或在系统设置里先打开开发者选项。',
  'guide.step.accessibility.title': '打开无障碍服务',
  'guide.step.accessibility.body': '在系统设置里找到「无障碍」，把 Rurea 打开。这一步可以先跳过。',
  'guide.step.developer.title': '打开开发者选项',
  'guide.step.developer.body': '在「关于手机」里连点版本号，直到提示已打开开发者选项。',
  'guide.step.usb.title': '打开 USB 调试',
  'guide.step.usb.body': '在「开发者选项」里打开「USB 调试」。',
  'guide.step.wireless.title': '打开无线调试',
  'guide.step.wireless.body': '在「开发者选项」里打开「无线调试」。',
  'guide.step.pairing.title': '用配对码配对',
  'guide.step.pairing.body': '进入「无线调试」，选「使用配对码配对设备」，把配对码填回 Rurea。',
  'guide.action.auto': '自动打开',
  'guide.action.manual': '我自己来',
  'guide.action.confirmed': '已打开，下一步',
  'guide.action.skip': '先跳过',
  'guide.action.revisit': '回到这一步重做',
  'guide.failure.overlay': 'Rurea 正在操作…',
  'guide.failure.confirm': '请确认系统提示',
  'guide.failure.blocked': '系统弹出了确认框，请你自己点一下，然后回来继续。',
  'guide.failure.notFound': '在这一页没找到要点的开关，请你自己打开。',
  'guide.failure.ambiguous': '这一页有多个像的开关，Rurea 不敢点，请你自己打开。',
  'guide.failure.otherApp': '切到了别的应用，Rurea 已经停下，请你自己打开。',
  'guide.failure.refused': '系统没有接受这次修改，请你自己打开。',
  'guide.failure.turnedBack': '系统把开关拨回去了，请按系统提示确认后再试。',
  'guide.failure.noPermission': 'Rurea 没有修改系统设置的授权，请在电脑上执行提示里的那一条命令。',
  'guide.grant.title': '在电脑上执行这一条命令',
  'guide.grant.body': '把手机连上电脑，在电脑的命令行里执行下面这一条，Rurea 才能直接改系统设置。',
  'guide.authFailure.oplus': '打开开发者选项里的「禁止权限监控」，再试一次。',
  'guide.authFailure.xiaomi': '打开开发者选项里的「USB 调试（安全设置）」，再试一次。',
  'guide.authFailure.generic': '换一根数据线或换一个 USB 口，再试一次。',
  'guide.restricted': '这台手机限制了侧载应用的无障碍权限，请在应用信息里允许「受限制的设置」。',
} as const;

export type VendorSetupCopyKey = keyof typeof VENDOR_SETUP_COPY;

/**
 * 文案黑名单。命中任何一个词都算违规。
 * 词本身在测试里按片段拼出来，避免这份文件自己被扫描到。
 */
export const VENDOR_SETUP_COPY_BANNED: readonly string[] = [
  'adb',
  '端口',
  'shell',
  'mDNS',
  'TLS',
  'Binder',
  'uid',
  '进程',
];

/** 返回所有违规的 [key, 词]；空数组表示文案干净。 */
export function vendorSetupCopyViolations(
  copy: Record<string, string> = VENDOR_SETUP_COPY,
  banned: readonly string[] = VENDOR_SETUP_COPY_BANNED,
): { key: string; word: string }[] {
  const hits: { key: string; word: string }[] = [];
  for (const [key, text] of Object.entries(copy)) {
    for (const word of banned) {
      if (text.toLowerCase().includes(word.toLowerCase())) hits.push({ key, word });
    }
  }
  return hits;
}
