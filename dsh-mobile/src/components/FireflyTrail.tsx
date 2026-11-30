import React from 'react';
import { View } from 'react-native';

export function FireflyTrail({ x, y, toX, toY, color, opacity }: {
  x: number; y: number; toX: number; toY: number; color: string; opacity: unknown;
}) {
  const count = Math.max(5, Math.ceil(Math.hypot(toX - x, toY - y) / 5));
  return <>
    {Array.from({ length: count }, (_, index) => {
      const ratio = index / (count - 1);
      const size = 3 + ratio * 4;
      return <View key={index} style={{ position: 'absolute', left: x + (toX - x) * ratio - size / 2,
        top: y + (toY - y) * ratio - size / 2, width: size, height: size, borderRadius: size / 2,
        backgroundColor: color, opacity: opacity as number }} />;
    })}
  </>;
}
