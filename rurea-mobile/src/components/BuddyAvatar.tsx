import React from 'react';
import {Image, Text, View} from 'react-native';
import {useTheme} from '../design/theme';
import {brandArt} from '../core/brandArt';

export const avatars: Record<string, string> = {leaf: '🌿', moon: '🌙', sun: '☀️', flower: '🌼'};

/** 官方伙伴头像。旧伙伴保存的四种表情值仍由 `avatars` 兼容渲染。 */
export const builtinAvatars = [
  {id: 'rurea', label: 'Rurea'},
  {id: 'hotaru', label: 'Hotaru'},
] as const;

export function resolveBuddyAvatarSource(value?: string) {
  if (value?.startsWith('file:')) return {uri: value};
  if (value === 'rurea') return brandArt.rurea.avatar;
  if (value === 'hotaru') return brandArt.hotaru.avatar;
  return null;
}

export function BuddyAvatar({value, size = 34}: {value?: string; size?: number}) {
  const {colors} = useTheme();
  const source = resolveBuddyAvatarSource(value);
  if (source) {
    return (
      <Image
        source={source}
        resizeMode="cover"
        style={{width: size, height: size, borderRadius: size / 2, backgroundColor: colors.brandWash}}
      />
    );
  }
  return <View style={{width: size, height: size, borderRadius: size / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.brandWash}}>
    <Text style={{fontSize: size * .54, color: colors.text}}>{avatars[value ?? 'leaf'] ?? avatars.leaf}</Text></View>;
}
