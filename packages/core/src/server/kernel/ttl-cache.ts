export type TtlCacheOptions = {
  ttlMs: number;
  maxEntries: number;
  now?: () => number;
};

export function createTtlCache<V, P = V>({ ttlMs, maxEntries, now = Date.now }: TtlCacheOptions) {
  const entries = new Map<string, { value: V; expiresAt: number }>();
  const inFlight = new Map<string, Promise<P>>();

  return {
    get: (key: string): V | undefined => {
      const entry = entries.get(key);
      if (!entry) {
        return undefined;
      }
      if (entry.expiresAt <= now()) {
        entries.delete(key);
        return undefined;
      }
      return entry.value;
    },
    set: (key: string, value: V): void => {
      entries.delete(key);
      entries.set(key, { value, expiresAt: now() + ttlMs });
      if (entries.size > maxEntries) {
        const oldest = entries.keys().next();
        if (!oldest.done) {
          entries.delete(oldest.value);
        }
      }
    },
    delete: (key: string): void => {
      entries.delete(key);
    },
    deleteWhere: (matches: (value: V) => boolean): void => {
      for (const [key, { value }] of entries) {
        if (matches(value)) {
          entries.delete(key);
        }
      }
    },
    get size(): number {
      return entries.size;
    },
    pending: (key: string): Promise<P> | undefined => inFlight.get(key),
    track: (keys: readonly string[], call: Promise<P>): void => {
      for (const key of keys) {
        inFlight.set(key, call);
      }
      const settle = () => {
        for (const key of keys) {
          if (inFlight.get(key) === call) {
            inFlight.delete(key);
          }
        }
      };
      call.then(settle, settle);
    },
    clearPending: (): void => {
      inFlight.clear();
    },
  };
}

export type TtlCache<V, P = V> = ReturnType<typeof createTtlCache<V, P>>;
