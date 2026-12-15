import { AppState, PermissionsAndroid, Platform } from 'react-native';

import { agentClient, type PhoneCapabilities } from './agent';

export const DEFAULT_CAPABILITY_RECHECK_DELAYS_MS: readonly number[] = [500, 1500, 3000, 5000];

export interface LivePhoneCapabilitiesOptions {
  onUpdate: (capabilities: PhoneCapabilities) => void;
  onError?: (failure: unknown) => void;
  onForeground?: () => void;
  followUpDelaysMs?: readonly number[];
  client?: Pick<typeof agentClient, 'getPhoneCapabilities' | 'subscribePhoneCapabilities'>;
  appState?: Pick<typeof AppState, 'addEventListener'>;
}

/**
 * Subscribe to live phone capabilities across initial mount, native push events
 * (accessibility service connect/disconnect, Activity resume/window focus), and
 * foreground return transitions (`change` -> `active` plus Android `focus`),
 * with delayed follow-up re-checks to absorb ROM / MIUI AppOps propagation lag.
 */
export function subscribeLivePhoneCapabilities({
  onUpdate,
  onError,
  onForeground,
  followUpDelaysMs = DEFAULT_CAPABILITY_RECHECK_DELAYS_MS,
  client = agentClient,
  appState = AppState,
}: LivePhoneCapabilitiesOptions): () => void {
  let disposed = false;
  let revision = 0;
  const timers = new Set<ReturnType<typeof setTimeout>>();

  const clearFollowUps = () => {
    for (const timer of timers) {
      clearTimeout(timer);
    }
    timers.clear();
  };

  const fetchNow = () => {
    if (disposed) return;
    const request = ++revision;
    void client
      .getPhoneCapabilities()
      .then((cap) => {
        if (!disposed && request === revision) onUpdate(cap);
      })
      .catch((failure) => {
        if (!disposed && request === revision) onError?.(failure);
      });
  };

  const triggerReturnRefresh = () => {
    if (disposed) return;
    onForeground?.();
    fetchNow();
    clearFollowUps();
    for (const delay of followUpDelaysMs) {
      const timer = setTimeout(() => {
        timers.delete(timer);
        if (!disposed) fetchNow();
      }, delay);
      timers.add(timer);
    }
  };

  fetchNow();

  const unsubscribePush = client.subscribePhoneCapabilities((cap) => {
    if (!disposed) {
      revision += 1;
      onUpdate(cap);
    }
  });

  const subscriptions: Array<{ remove?: () => void }> = [];
  if (appState && typeof appState.addEventListener === 'function') {
    subscriptions.push(
      appState.addEventListener('change', (nextState) => {
        if (nextState === 'active') {
          triggerReturnRefresh();
        }
      }),
    );
    try {
      subscriptions.push(
        appState.addEventListener('focus', () => {
          triggerReturnRefresh();
        }),
      );
    } catch {
      // Shims or non-Android runtimes may not support the `focus` event type.
    }
  }

  return () => {
    disposed = true;
    clearFollowUps();
    unsubscribePush();
    for (const sub of subscriptions) {
      sub?.remove?.();
    }
  };
}

/**
 * On Android 13+, request runtime `POST_NOTIFICATIONS` directly before opening
 * system notification settings; falls back to the OS app-notification screen
 * whenever permission is already permanently denied or unavailable.
 */
export async function requestOrOpenNotificationPermission(
  currentlyEnabled: boolean,
): Promise<boolean> {
  if (
    Platform.OS === 'android' &&
    Number(Platform.Version) >= 33 &&
    !currentlyEnabled &&
    typeof PermissionsAndroid?.request === 'function'
  ) {
    try {
      const granted = await PermissionsAndroid.request(
        'android.permission.POST_NOTIFICATIONS',
      );
      if (granted === 'granted') {
        return true;
      }
    } catch {
      // Fall through to opening notification settings.
    }
  }
  return agentClient.openNotificationSettings();
}
