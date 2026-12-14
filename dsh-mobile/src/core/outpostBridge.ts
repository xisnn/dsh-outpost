import { NativeModules, Platform } from 'react-native';

/**
 * Single centralized access point to the Android `OutpostAgent` native module.
 *
 * Every screen, component, and core client routes through this helper so native
 * bridge lookup, platform gating, and mock injection stay consistent in one place.
 */
export function getOutpostAgentNative<T = Record<string, unknown>>(): T | undefined {
  if (Platform?.OS && Platform.OS !== 'android') return undefined;
  return NativeModules?.OutpostAgent as T | undefined;
}
