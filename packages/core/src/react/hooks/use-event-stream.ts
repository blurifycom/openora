'use client';

import { useEffect, useRef, useState } from 'react';
import { createCell } from '@openora/core/contracts';

export type EventStreamStatus = 'idle' | 'connecting' | 'open' | 'closed';

export type UseEventStreamOptions<T> = {
  enabled?: boolean;
  onEvent?: (event: T) => void;
};

export type UseEventStreamResult<T> = {
  last: T | null;
  status: EventStreamStatus;
};

const MAX_RETRY_DELAY_MS = 30_000;
const STABLE_CONNECTION_MS = 5_000;

export function useEventStream<T>(
  subscribe: (signal: AbortSignal) => Promise<AsyncIterable<T>>,
  options: UseEventStreamOptions<T> = {},
): UseEventStreamResult<T> {
  const { enabled = true, onEvent } = options;
  const [last, setLast] = useState<T | null>(null);
  const [status, setStatus] = useState<EventStreamStatus>('idle');

  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;

  useEffect(() => {
    if (!enabled) {
      setStatus('idle');
      return;
    }

    const controller = new AbortController();
    const { signal } = controller;
    const retryCount = createCell(0);
    const retryTimer = createCell<ReturnType<typeof setTimeout> | undefined>(undefined);

    const readStream = async () => {
      const iterable = await subscribe(signal);
      if (signal.aborted) {
        return;
      }
      setStatus('open');
      const stableTimer = setTimeout(() => retryCount.set(0), STABLE_CONNECTION_MS);
      try {
        for await (const event of iterable) {
          if (signal.aborted) {
            return;
          }
          clearTimeout(stableTimer);
          retryCount.set(0);
          onEventRef.current?.(event);
          setLast(event);
        }
      } finally {
        clearTimeout(stableTimer);
      }
    };

    const connect = async () => {
      setStatus('connecting');
      await readStream().catch(() => undefined);
      if (signal.aborted) {
        return;
      }
      setStatus('closed');
      const delay = Math.min(1000 * 2 ** retryCount.get(), MAX_RETRY_DELAY_MS);
      retryCount.update((count) => count + 1);
      retryTimer.set(setTimeout(connect, delay));
    };

    void connect();

    return () => {
      clearTimeout(retryTimer.get());
      controller.abort();
    };
  }, [subscribe, enabled]);

  return { last, status };
}
