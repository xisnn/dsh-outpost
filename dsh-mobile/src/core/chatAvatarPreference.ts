/**
 * 「聊天页悬浮人物头像」开关：默认开启，持久化，重启保留。
 *
 * 关闭后把空间还给消息 —— 顶栏只留左上菜单与正中纯标题，聊天区恢复全高。
 * 与 core/brand 同一套极简外部订阅模式，切换后聊天页立即重排。
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

const FLOATING_AVATAR_KEY = '{{SECRET_h6d3kf8m}}';

let current = true;
let hydrated = false;
let hydration: Promise<boolean> | null = null;
const listeners = new Set<() => void>();

function publish(next: boolean) {
  current = next;
  listeners.forEach((listener) => listener());
}

export function subscribeFloatingAvatar(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getFloatingAvatarSnapshot(): boolean {
  return current;
}

export function isFloatingAvatarHydrated(): boolean {
  return hydrated;
}

/** 首次读取已持久化的开关；重复调用复用同一个 Promise。 */
export function hydrateFloatingAvatar(): Promise<boolean> {
  hydration ??= AsyncStorage.getItem(FLOATING_AVATAR_KEY)
    .then((raw) => {
      hydrated = true;
      // 只有显式存过 'false' 才关闭；任何其它值（含缺失）都按默认开启。
      publish(raw !== 'false');
      return current;
    })
    .catch(() => {
      hydrated = true;
      publish(true);
      return true;
    });
  return hydration;
}

export async function setFloatingAvatarEnabled(next: boolean): Promise<boolean> {
  await hydrateFloatingAvatar();
  publish(next);
  try {
    await AsyncStorage.setItem(FLOATING_AVATAR_KEY, next ? 'true' : 'false');
  } catch {
    // 写入失败不影响本次会话内的开关；下次启动回落到上一次成功持久化的值。
  }
  return next;
}

/** 测试用：重置内存状态（不触碰存储）。 */
export function __resetFloatingAvatarForTests(): void {
  hydration = null;
  hydrated = false;
  publish(true);
}
