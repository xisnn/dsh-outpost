/**
 * 「聊天页悬浮人物头像」开关：默认开启，持久化，重启保留。
 *
 * 关闭后把空间还给消息 —— 顶栏只留左上菜单与正中纯标题，聊天区恢复全高。
 * 基于共享 `createSingleKeyAtom` 外部订阅，切换后聊天页立即重排。
 */
import { createSingleKeyAtom } from './persistedAtom';

const FLOATING_AVATAR_KEY = '{{SECRET_h6d3kf8m}}';

const atom = createSingleKeyAtom<boolean>({
  key: FLOATING_AVATAR_KEY,
  initial: true,
  // 只有显式存过 'false' 才关闭；任何其它值（含缺失）都按默认开启。
  parse: (raw) => raw !== 'false',
  serialize: (next) => (next ? 'true' : 'false'),
});

export function subscribeFloatingAvatar(listener: () => void) {
  return atom.subscribe(listener);
}

export function getFloatingAvatarSnapshot(): boolean {
  return atom.getSnapshot();
}

export function isFloatingAvatarHydrated(): boolean {
  return atom.isHydrated();
}

/** 首次读取已持久化的开关；重复调用复用同一个 Promise。 */
export function hydrateFloatingAvatar(): Promise<boolean> {
  return atom.hydrate();
}

export async function setFloatingAvatarEnabled(next: boolean): Promise<boolean> {
  await atom.hydrate();
  return atom.set(next);
}

/** 测试用：重置内存状态（不触碰存储）。 */
export function __resetFloatingAvatarForTests(): void {
  atom.reset(true);
}
