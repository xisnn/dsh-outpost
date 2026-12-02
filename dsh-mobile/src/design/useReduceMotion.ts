/** One system subscription for the app, including legacy looping indicators. */
import React, { createContext, useContext, useEffect, useState } from 'react';
import { AccessibilityInfo, DeviceEventEmitter, NativeModules, Platform } from 'react-native';

// Remain still until the system preference is known, including isolated mounts.
const MotionPreference = createContext(true);

export function MotionPreferenceProvider({ children }: { children: React.ReactNode }) {
  const [reduce, setReduce] = useState(true);
  useEffect(() => {
    let alive = true;
    let changed = false;
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', enabled => {
      changed = true;
      if (alive) setReduce(enabled);
    });
    void AccessibilityInfo.isReduceMotionEnabled().then(enabled => {
      // A late initial read must not overwrite a newer accessibility event.
      if (alive && !changed) setReduce(enabled);
    }).catch(() => { if (alive && !changed) setReduce(true); });
    return () => { alive = false; subscription.remove(); };
  }, []);
  // RN's Android AccessibilityInfo watches transition_animation_scale only.
  const animator = Platform?.OS === 'android' ? NativeModules.RureaMotion : undefined;
  const [animatorOff, setAnimatorOff] = useState(Boolean(animator));
  useEffect(() => {
    if (!animator) return;
    let current = true;
    let changed = false;
    const subscription = DeviceEventEmitter.addListener('RureaAnimatorDisabled', (disabled: boolean) => {
      changed = true;
      if (current) setAnimatorOff(disabled);
    });
    void animator.isDisabled().then((disabled: boolean) => {
      if (current && !changed) setAnimatorOff(disabled);
    }).catch(() => {});
    return () => { current = false; subscription.remove(); };
  }, [animator]);
  return React.createElement(MotionPreference.Provider, { value: reduce || animatorOff }, children);
}

export function useReduceMotion(): boolean {
  return useContext(MotionPreference);
}
