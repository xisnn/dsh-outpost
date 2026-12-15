import AsyncStorage from '@react-native-async-storage/async-storage';

export interface PersistedAtomOptions<T> {
  /** Initial snapshot (value or factory) before storage hydration completes. */
  initial: T | (() => T);
  /** Read and parse state from persistent storage. */
  load: () => Promise<T>;
  /** Persist state back to storage. */
  save: (value: T) => Promise<void>;
  /** Optional equality guard to avoid redundant listener notifications. */
  equals?: (a: T, b: T) => boolean;
}

export interface PersistedAtom<T> {
  getSnapshot: () => T;
  isHydrated: () => boolean;
  subscribe: (listener: () => void) => () => void;
  hydrate: () => Promise<T>;
  set: (next: T | ((prev: T) => T)) => Promise<T>;
  /** Update in-memory snapshot without touching storage (used for local reset / tests). */
  reset: (override?: T) => void;
}

function resolveInitial<T>(initial: T | (() => T)): T {
  return typeof initial === 'function' ? (initial as () => T)() : initial;
}

/**
 * Shared AsyncStorage-backed external store primitive compatible with
 * `React.useSyncExternalStore`. Coalesces concurrent hydrations and protects
 * in-flight user mutations from being clobbered by stale disk reads.
 */
export function createPersistedAtom<T>(options: PersistedAtomOptions<T>): PersistedAtom<T> {
  const equals = options.equals ?? Object.is;
  let current: T = resolveInitial(options.initial);
  let hydrated = false;
  let dirty = false;
  let hydratePromise: Promise<T> | null = null;
  const listeners = new Set<() => void>();

  const emit = () => {
    listeners.forEach((listener) => listener());
  };

  const apply = (next: T) => {
    if (equals(current, next)) return;
    current = next;
    emit();
  };

  return {
    getSnapshot: () => current,
    isHydrated: () => hydrated,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    hydrate() {
      if (hydrated) return Promise.resolve(current);
      if (hydratePromise) return hydratePromise;
      hydratePromise = (async () => {
        try {
          const loaded = await options.load();
          if (!dirty) apply(loaded);
        } catch {
          // Storage read failure falls back to the initial default safely.
        } finally {
          hydrated = true;
          hydratePromise = null;
        }
        return current;
      })();
      return hydratePromise;
    },
    async set(next: T | ((prev: T) => T)) {
      const resolved = typeof next === 'function' ? (next as (prev: T) => T)(current) : next;
      dirty = true;
      hydrated = true;
      apply(resolved);
      try {
        await options.save(resolved);
      } catch {
        // Keep in-memory state responsive even when storage write fails.
      }
      return current;
    },
    reset(override?: T) {
      hydrated = false;
      dirty = false;
      hydratePromise = null;
      current = override !== undefined ? override : resolveInitial(options.initial);
      emit();
    },
  };
}

export function createSingleKeyAtom<T>(config: {
  key: string;
  initial: T | (() => T);
  parse: (raw: string | null) => T;
  serialize: (value: T) => string | null;
  equals?: (a: T, b: T) => boolean;
}): PersistedAtom<T> {
  return createPersistedAtom<T>({
    initial: config.initial,
    equals: config.equals,
    load: async () => config.parse(await AsyncStorage.getItem(config.key)),
    save: async (value) => {
      const encoded = config.serialize(value);
      if (encoded === null) {
        await AsyncStorage.removeItem(config.key);
      } else {
        await AsyncStorage.setItem(config.key, encoded);
      }
    },
  });
}
