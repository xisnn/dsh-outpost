import {useSyncExternalStore} from 'react';
import {DeviceEventEmitter, NativeModules, PermissionsAndroid} from 'react-native';
import {callActive, type VoiceSnapshot} from '../core/voiceCall';

const bridge = NativeModules.RureaVoiceCall as {command(action: string, id: number): Promise<string>; meter(id: number, enabled: boolean): void} | undefined;
const initial: VoiceSnapshot = {id: 0, state: 'Idle', muted: false, speaker: true, elapsed: 0, level: 0, partial: '', captions: [], status: '', sessionId: ''};
let current = initial;
let request = 0;
let startToken = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
function publish(next: VoiceSnapshot) { current = next; listeners.forEach(listener => listener()); }
function subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
export function useCall() { return useSyncExternalStore(subscribe, () => current); }
export const supportsCall = !!bridge;
export function observeCallLevel(id: number, update: (level: number) => void) {
  const subscription = DeviceEventEmitter.addListener('RureaCallLevel', (sample: {id: number; level: number}) => {
    if (sample.id === id) update(sample.level);
  });
  bridge?.meter(id, true);
  return () => { subscription.remove(); bridge?.meter(id, false); };
}
export async function callCommand(action: string) {
  if (!bridge) return;
  if (action === 'end') ++startToken;
  const version = ++request;
  clearTimeout(timer);
  try {
    // A press can arrive while the native start is already queued, before JS has its id.
    const owner = action === 'end' && current.id === 0
      ? (JSON.parse(await bridge.command('read', 0)) as VoiceSnapshot).id : current.id;
    const snapshot: VoiceSnapshot = JSON.parse(await bridge.command(action, owner));
    if (version !== request) return;
    publish(snapshot);
    if (callActive(snapshot.state)) timer = setTimeout(() => { void callCommand('read'); }, 240);
  } catch {
    if (version === request) publish({...current, state: 'Error', status: '无法读取通话状态，请重试。'});
  }
}
export async function startCall() {
  if (callActive(current.state)) return;
  const token = ++startToken;
  publish({...initial, state: 'Connecting'});
  try {
    const mic = PermissionsAndroid.PERMISSIONS.RECORD_AUDIO;
    const allowed = await PermissionsAndroid.check(mic) || await PermissionsAndroid.request(mic) === PermissionsAndroid.RESULTS.GRANTED;
    if (token !== startToken) return;
    if (allowed) await callCommand('start');
    else publish({...initial, state: 'Error', status: '需要麦克风权限才能通话。请在应用设置中允许使用麦克风。'});
  } catch { if (token === startToken) publish({...initial, state: 'Error', status: '无法申请麦克风权限，请检查设置后重试。'}); }
}
