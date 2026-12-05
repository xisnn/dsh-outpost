import React from 'react';
import {Image, Text, View} from 'react-native';
import {useTheme} from '../design/theme';

export const avatars: Record<string, string> = {leaf: '🌿', moon: '🌙', sun: '☀️', flower: '🌼'};
export function BuddyAvatar({value, size = 34}: {value?: string; size?: number}) {
  const {colors} = useTheme();
  if (value?.startsWith('file:')) return <Image source={{uri: value}} style={{width: size, height: size, borderRadius: size / 2}} />;
  return <View style={{width: size, height: size, borderRadius: size / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.brandWash}}>
    <Text style={{fontSize: size * .54, color: colors.text}}>{avatars[value ?? 'leaf'] ?? avatars.leaf}</Text></View>;
}
