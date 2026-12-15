import React, { useRef, useState } from 'react';
import {
  Image,
  StyleSheet,
  View,
  type ImageProps,
  type ImageLoadEventData,
  type NativeSyntheticEvent,
} from 'react-native';

import {
  completeStableFrame,
  createStableFrameBuffer,
  failStableFrame,
  receiveStableFrame,
  stableFrameUri,
  type FrameSlot,
} from '../core/stableFrameBuffer';

export interface StableFrameImageProps {
  frame: string;
  style?: ImageProps['style'];
  resizeMode?: ImageProps['resizeMode'];
  accessibilityLabel?: ImageProps['accessibilityLabel'];
  onLoad?: ImageProps['onLoad'];
}

export function StableFrameImage({
  frame,
  style,
  resizeMode = 'contain',
  accessibilityLabel,
  onLoad,
}: StableFrameImageProps) {
  const bufferRef = useRef(createStableFrameBuffer());
  const buffer = receiveStableFrame(bufferRef.current, frame);
  bufferRef.current = buffer;
  const [, redraw] = useState(0);
  const onLoadRef = useRef(onLoad);
  onLoadRef.current = onLoad;

  function loaded(slot: FrameSlot, value: string, event: NativeSyntheticEvent<ImageLoadEventData>) {
    const next = completeStableFrame(bufferRef.current, slot, value);
    if (next === bufferRef.current) return;
    bufferRef.current = next;
    redraw(value => value + 1);
    onLoadRef.current?.(event);
  }

  function failed(slot: FrameSlot, value: string) {
    const next = failStableFrame(bufferRef.current, slot, value);
    if (next === bufferRef.current) return;
    bufferRef.current = next;
    redraw(value => value + 1);
  }

  return (
    <View style={style}>
      {buffer.slots.map((value, slot) => value === null ? null : (
        <Image
          key={slot}
          source={{ uri: stableFrameUri(value) }}
          style={[
            StyleSheet.absoluteFill,
            style,
            {
              zIndex: buffer.activeSlot === slot ? 1 : 0,
              opacity: buffer.activeSlot === slot || buffer.pendingSlot === slot ? 1 : 0,
            },
          ]}
          resizeMode={resizeMode}
          fadeDuration={0}
          accessibilityLabel={buffer.activeSlot === slot ? accessibilityLabel : undefined}
          accessible={buffer.activeSlot === slot}
          onLoad={event => loaded(slot as FrameSlot, value, event)}
          onError={() => failed(slot as FrameSlot, value)}
        />
      ))}
    </View>
  );
}
