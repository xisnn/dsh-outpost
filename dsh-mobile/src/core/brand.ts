/**
 * 品牌身份（双品牌主题 + 用户自定义名称/图标）的持久化与原生桥接。
 *
 * 三层数据：
 *   1. 官方内置品牌（`rurea` / `hotaru`）—— 整套色板、头像、通话立绘；
 *   2. 用户自定义显示名 —— App 内全站实时生效（欢迎页问候、输入框引导、通话页标题、前台通知标题）；
 *   3. 用户自选本地图片 —— 经系统选择器安全导入，缩放拷贝到应用私有目录后作为 App 内头像。
 *
 * 桌面主图标像素与任意桌面文字受 Android OS 签名机制保护，运行期不可改写，
 * 因此「自定义图片 + 任意名字」通过 `ShortcutManagerCompat.requestPinShortcut`
 * 生成一个专属桌面入口，而不是伪装成主图标。
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { brandNames, isBrandId, type BrandId } from '../design/tokens';
import { getOutpostAgentNative } from './outpostBridge';
import { createPersistedAtom } from './persistedAtom';

const BRAND_KEY = 'dsBot-p1-polish.brand.v1';
const NAME_KEY = 'dsBot-p1-polish.customName.v1';
const ICON_KEY = 'dsBot-p1-polish.customIcon.v1';

/** 自定义显示名上限：与桌面启动器标签的可读宽度对齐 */
export const CUSTOM_NAME_MAX = 24;

export interface BrandIdentity {
  brand: BrandId;
  /** 用户自定义显示名；null 表示沿用当前品牌默认名 */
  customName: string | null;
  /** 用户自选头像的本地 URI；null 表示沿用当前品牌官方头像 */
  customIcon: string | null;
}

// The native module exposes the last overlay skin synchronously. Reading it
// before AsyncStorage hydration keeps the first RN render on the selected brand.
function readNativeInitialBrand(): unknown {
  const module = getOutpostAgentNative<{
    initialBrand?: unknown;
    getConstants?: () => { initialBrand?: unknown };
  }>();
  if (!module) return null;
  try {
    return typeof module.getConstants === 'function'
      ? module.getConstants()?.initialBrand
      : module.initialBrand;
  } catch {
    return module.initialBrand;
  }
}

const nativeInitialBrand = readNativeInitialBrand();
export const defaultIdentity: BrandIdentity = {
  brand: isBrandId(nativeInitialBrand) ? nativeInitialBrand : 'rurea',
  customName: null,
  customIcon: null,
};

/** 规范化自定义名：去首尾空白、折叠内部空白并截断；空白视为「恢复默认」。 */
export function normalizeCustomName(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (!collapsed) return null;
  // 控制字符与换行会破坏通知标题与单行排版，直接剔除。
  const cleaned = collapsed.replace(/[\u0000-\u001F\u007F]/g, '').trim();
  if (!cleaned) return null;
  return Array.from(cleaned).slice(0, CUSTOM_NAME_MAX).join('');
}

/** 当前生效的显示名：自定义名优先，否则品牌默认名。 */
export function resolveDisplayName(identity: BrandIdentity): string {
  return identity.customName ?? brandNames[identity.brand];
}

function readIdentity(): Promise<BrandIdentity> {
  return AsyncStorage.multiGet([BRAND_KEY, NAME_KEY, ICON_KEY])
    .then(pairs => {
      const map = new Map(pairs);
      const brand = map.get(BRAND_KEY);
      const icon = map.get(ICON_KEY);
      return {
        brand: isBrandId(brand) ? brand : defaultIdentity.brand,
        customName: normalizeCustomName(map.get(NAME_KEY)),
        customIcon: typeof icon === 'string' && icon.startsWith('file://') ? icon : null,
      };
    })
    .catch(() => defaultIdentity);
}

async function writeIdentity(next: BrandIdentity): Promise<void> {
  const writes: [string, string | null][] = [
    [BRAND_KEY, next.brand],
    [NAME_KEY, next.customName],
    [ICON_KEY, next.customIcon],
  ];
  const toSet = writes.filter(([, value]) => value !== null) as [string, string][];
  const toRemove = writes.filter(([, value]) => value === null).map(([key]) => key);
  if (toSet.length > 0) await AsyncStorage.multiSet(toSet);
  if (toRemove.length > 0) await AsyncStorage.multiRemove(toRemove);
}

// ── 共享持久化 Atom：与 useSyncExternalStore 配合，避免给整棵树加 Context ──────
const atom = createPersistedAtom<BrandIdentity>({
  initial: defaultIdentity,
  load: readIdentity,
  save: writeIdentity,
  equals: (a, b) =>
    a.brand === b.brand && a.customName === b.customName && a.customIcon === b.customIcon,
});

export function subscribeBrand(listener: () => void) {
  return atom.subscribe(listener);
}

export function getBrandSnapshot(): BrandIdentity {
  return atom.getSnapshot();
}

/** 首次读取已持久化的品牌身份；重复调用复用同一个 Promise。 */
export function hydrateBrand(): Promise<BrandIdentity> {
  return atom.hydrate();
}

export function isBrandHydrated(): boolean {
  return atom.isHydrated();
}

async function persist(patch: Partial<BrandIdentity>): Promise<BrandIdentity> {
  await atom.hydrate();
  const next = await atom.set(prev => ({ ...prev, ...patch }));
  // 前台常驻通知标题由原生侧读取，名字变化后立即同步。
  void nativeBridge.syncDisplayName(resolveDisplayName(next)).catch(() => {});
  return next;
}

/** 切换应用内主题，订阅者同步收到新外观。 */
export function setBrand(brand: BrandId): Promise<BrandIdentity> {
  return persist({ brand });
}

/** 设置自定义显示名；传 null / 空白表示恢复当前主题默认名。 */
export function setCustomName(raw: string | null): Promise<BrandIdentity> {
  return persist({ customName: normalizeCustomName(raw) });
}

/** 记录用户自选头像；传 null 表示恢复当前主题官方头像。 */
export function setCustomIcon(uri: string | null): Promise<BrandIdentity> {
  return persist({ customIcon: uri });
}

// ── 原生桥接 ──────────────────────────────────────────────────────────
interface NativeBrandBridge {
  /** 把当前显示名同步给前台常驻通知 */
  syncDisplayName(name: string): Promise<boolean>;
  /** 打开系统图片选择器，安全导入并缩放一张自定义头像，返回 file:// URI */
  pickBrandIcon(): Promise<string | null>;
  clearBrandIcon(): Promise<boolean>;
  /** 把自选图片 + 自填名字作为专属快捷方式发送到桌面 */
  requestPinnedShortcut(name: string, iconUri: string | null): Promise<boolean>;
}

function getBrandNative(): Partial<NativeBrandBridge> {
  return getOutpostAgentNative<Partial<NativeBrandBridge>>() ?? {};
}

function unsupported(method: string): Error {
  return new Error(`当前版本不支持 ${method}`);
}

export const nativeBridge = {
  syncDisplayName: async (name: string): Promise<boolean> => {
    const native = getBrandNative();
    if (typeof native.syncDisplayName !== 'function') return false;
    return native.syncDisplayName(name);
  },
  clearBrandIcon: async () => getBrandNative().clearBrandIcon?.(),
  pickBrandIcon: async (): Promise<string | null> => {
    const native = getBrandNative();
    if (typeof native.pickBrandIcon !== 'function') throw unsupported('自定义图片导入');
    return native.pickBrandIcon();
  },
  requestPinnedShortcut: async (name: string, iconUri: string | null): Promise<boolean> => {
    const native = getBrandNative();
    if (typeof native.requestPinnedShortcut !== 'function') throw unsupported('发送专属图标到桌面');
    return native.requestPinnedShortcut(name, iconUri);
  },
};
