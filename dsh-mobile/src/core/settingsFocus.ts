/**
 * R27.14 设置页内定位（deep-link 到「页 + 行」）。
 *
 * 三段式：
 *   1. FOCUS_KEYS 常量表 —— 搜索索引和各子页的行都从这里取，避免字符串手写拼错；
 *   2. 请求状态带 nonce —— 同一个 key 连点两次也能再次触发；
 *      跳转前先 clear() 再 request()；消费时只清匹配的 target；
 *   3. 行组件读请求 → 滚动到位 → 高亮淡入 180ms → 停 650ms → 淡出 600ms
 *      （Reduce Motion 时直接亮起停 650ms 再灭）。
 *
 * 高亮 modifier 必须挂在卡片里面的行上，不能挂在有实色背景的卡片外层，
 * 否则会被卡片底色盖住。
 */

/** 页内条目的定位标识。 */
export const FOCUS_KEYS = {
  // 外观与品牌
  THEME: 'theme',
  BRAND: 'brand',
  HAPTICS: 'haptics',
  HAPTIC_INTENSITY: 'haptic_intensity',

  // 安全与审批
  APPROVAL_MODE: 'approval_mode',
  WECHAT_TRANSFER: 'wechat_file_transfer',

  // 手机与副屏
  ACCESSIBILITY: 'accessibility',
  BATTERY: 'battery',
  ASSISTANT: 'system_assistant',
  FLOATING_CAPSULE: 'floating_capsule',

  // 文件与备份
  OUTPUTS: 'outputs',
  BACKUP: 'backup',

  // 关于
  VERSION: 'version',

  // 高级与诊断
  DIAGNOSTICS: 'diagnostics',
} as const;

export type FocusKey = (typeof FOCUS_KEYS)[keyof typeof FOCUS_KEYS];

/** 全部页内定位标识，供单测核对索引没有漏标或拼错。 */
export const ALL_FOCUS_KEYS: readonly FocusKey[] = Object.values(FOCUS_KEYS);

/** 一次页内定位请求：id 是条目标识，nonce 保证连点同一条也能再次触发。 */
export interface FocusTarget {
  id: FocusKey;
  nonce: number;
}

/**
 * 协调「跳到某页的某一条」的定位与高亮。
 *
 * 跳转前写入 request，目标行真正挂载并接手动画后通过 consume 消费，
 * 避免还没加载出来就被提前清掉。
 */
export class FocusTargetHost {
  private seq = 0;

  current: FocusTarget | null = null;

  request(id: FocusKey): void {
    this.seq += 1;
    this.current = { id, nonce: this.seq };
  }

  clear(): void {
    this.current = null;
  }

  /** 只清匹配的 target：别的行/别的请求不受影响。 */
  consume(target: FocusTarget): void {
    if (this.current && this.current.id === target.id && this.current.nonce === target.nonce) {
      this.current = null;
    }
  }
}
