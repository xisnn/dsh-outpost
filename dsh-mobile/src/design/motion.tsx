import { Easing } from 'react-native';
/** Shared durations for user-triggered motion; streaming content has no entrance animation. */
export const MOTION = Object.freeze({ press: 100, enter: 160, exit: 120, layout: 200, toggle: 200, navigation: 220 });
export { MotionPreferenceProvider as MotionProvider, useReduceMotion as useMotionPreference } from './useReduceMotion';
export const decelerate = Easing.bezier(0, 0, 0.2, 1);
