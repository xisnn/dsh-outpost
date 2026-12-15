/**
 * 读取品牌身份的 React 钩子：当前品牌、显示名与头像。
 *
 * 品牌身份由 core/brand 的外部订阅驱动，切换品牌/改名/换头像后
 * 所有订阅组件立即重渲染，无需重启。
 */
import { useSyncExternalStore } from 'react';
import type { ImageSourcePropType } from 'react-native';
import { getBrandSnapshot, resolveDisplayName, subscribeBrand, type BrandIdentity } from './brand';
import { brandArt, customIconSource } from './brandArt';

export function useBrandIdentity(): BrandIdentity {
  return useSyncExternalStore(subscribeBrand, getBrandSnapshot, getBrandSnapshot);
}

/** 当前生效的软件显示名（自定义名优先，否则品牌默认名） */
export function useDisplayName(): string {
  return resolveDisplayName(useBrandIdentity());
}

/** 当前生效的头像：用户自选图片优先，否则品牌官方头像 */
export function useBrandAvatar(): { source: ImageSourcePropType; live: ImageSourcePropType; blink: ImageSourcePropType | null; custom: boolean } {
  const identity = useBrandIdentity();
  const art = brandArt[identity.brand];
  const custom = customIconSource(identity.customIcon);
  return custom
    ? { source: custom, live: custom, blink: null, custom: true }
    : { source: art.avatar, live: art.avatarLive, blink: art.avatarBlink, custom: false };
}
