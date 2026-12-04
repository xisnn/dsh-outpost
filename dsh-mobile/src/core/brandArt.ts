/**
 * 品牌视觉资产表：按品牌给出头像、开屏与全屏通话立绘。
 *
 * Rurea 沿用既有全部资产（执剑樱花明月）；Hotaru 使用樱花白猫柔月原画。
 * 用户自选头像优先于品牌官方头像。
 */
import type { ImageSourcePropType } from 'react-native';
import type { BrandId } from '../design/tokens';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const RUREA_AVATAR = require('../rurea/assets/rurea-avatar.jpg');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const RUREA_AVATAR_LIVE = require('../rurea/assets/rurea-avatar-live.webp');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const RUREA_AVATAR_BLINK = require('../rurea/assets/rurea-avatar-blink.png');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const HOTARU_AVATAR = require('../rurea/assets/hotaru-avatar.jpg');

export interface BrandArt {
  /** 静态头像（Reduce Motion 与 compact 头像用） */
  avatar: ImageSourcePropType;
  /** 动态头像；Hotaru 暂无独立动图，回落到静态图 */
  avatarLive: ImageSourcePropType;
  /** 眨眼叠层；Hotaru 无眨眼帧，置 null 表示不叠加 */
  avatarBlink: ImageSourcePropType | null;
  /** 开屏主视觉 */
  splash: ImageSourcePropType;
  /** 全屏语音通话立绘（768×1376 画幅） */
  callBackground: ImageSourcePropType;
  /** 该品牌是否使用「眨眼叠层 + 呼吸立绘」的专属动效 */
  hasBlink: boolean;
}

export const brandArt: Record<BrandId, BrandArt> = {
  rurea: {
    avatar: RUREA_AVATAR,
    avatarLive: RUREA_AVATAR_LIVE,
    avatarBlink: RUREA_AVATAR_BLINK,
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    splash: require('../rurea/assets/rurea-splash.jpg'),
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    callBackground: require('../rurea/assets/rurea-voice-call-bg.jpg'),
    hasBlink: true,
  },
  hotaru: {
    avatar: HOTARU_AVATAR,
    avatarLive: HOTARU_AVATAR,
    avatarBlink: null,
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    splash: require('../rurea/assets/hotaru-splash.jpg'),
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    callBackground: require('../rurea/assets/hotaru-voice-call-bg.jpg'),
    hasBlink: false,
  },
};

/** 用户自选头像的本地 URI 包装成 Image source */
export function customIconSource(uri: string | null | undefined): ImageSourcePropType | null {
  return typeof uri === 'string' && uri.startsWith('file://') ? { uri } : null;
}
