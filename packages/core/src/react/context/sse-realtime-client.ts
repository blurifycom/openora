import { ORPCError } from '@orpc/client';
import { ACCESS_REVOKED_SIGNAL, createCell, type Cell } from '@openora/core/contracts';
import type {
  RealtimeClientAdapter,
  RealtimeClientStatus,
  RealtimeSubscribeHandlers,
} from './realtime-client.js';

export type RealtimeStreamEvent<T> =
  | { type: 'message'; message: T }
  | { type: 'signal'; signal: { name: string; payload?: unknown } };

export type SseRealtimeClientAdapterOptions = {
  open: (
    channel: string,
    signal: AbortSignal,
  ) => Promise<AsyncIterable<RealtimeStreamEvent<unknown>>>;
};

type Subscriber = {
  onMessage: (event: unknown) => void;
  onSignal?: (name: string, payload: unknown) => void;
  onStatus?: (status: RealtimeClientStatus) => void;
};

type Timer = ReturnType<typeof setTimeout> | undefined;

type ChannelStream = {
  subscribers: Set<Subscriber>;
  status: Cell<RealtimeClientStatus>;
  controller: Cell<AbortController | null>;
  retryCount: Cell<number>;
  retryTimer: Cell<Timer>;
  teardownTimer: Cell<Timer>;
};

const BASE_RETRY_DELAY_MS = 1_000;
const MAX_RETRY_DELAY_MS = 30_000;
const STABLE_CONNECTION_MS = 5_000;
const RETRYABLE_CLIENT_ERROR_STATUSES: ReadonlySet<number> = new Set([408, 429]);

const createChannelStream = (): ChannelStream => ({
  subscribers: new Set(),
  status: createCell<RealtimeClientStatus>('idle'),
  controller: createCell<AbortController | null>(null),
  retryCount: createCell(0),
  retryTimer: createCell<Timer>(undefined),
  teardownTimer: createCell<Timer>(undefined),
});

function isFatal(error: unknown): boolean {
  return (
    error instanceof ORPCError &&
    error.status >= 400 &&
    error.status < 500 &&
    !RETRYABLE_CLIENT_ERROR_STATUSES.has(error.status)
  );
}

function notify(subscribers: Iterable<Subscriber>, deliver: (subscriber: Subscriber) => void) {
  for (const subscriber of Array.from(subscribers)) {
    try {
      deliver(subscriber);
    } catch (error) {
      queueMicrotask(() => {
        throw error;
      });
    }
  }
}

function setStatus(stream: ChannelStream, status: RealtimeClientStatus) {
  if (stream.status.get() === status) {
    return;
  }
  stream.status.set(status);
  notify(stream.subscribers, (subscriber) => subscriber.onStatus?.(status));
}

function stop(stream: ChannelStream) {
  clearTimeout(stream.retryTimer.get());
  clearTimeout(stream.teardownTimer.get());
  stream.controller.get()?.abort();
  stream.controller.set(null);
}

function dispatch(stream: ChannelStream, event: RealtimeStreamEvent<unknown>) {
  if (event.type === 'message') {
    notify(stream.subscribers, (subscriber) => subscriber.onMessage(event.message));
    return;
  }
  const { name, payload } = event.signal;
  const revoked = name === ACCESS_REVOKED_SIGNAL;
  if (revoked) {
    stop(stream);
  }
  notify(stream.subscribers, (subscriber) => subscriber.onSignal?.(name, payload));
  if (revoked && stream.controller.get() === null) {
    setStatus(stream, 'closed');
  }
}

export function createSseRealtimeClientAdapter({
  open,
}: SseRealtimeClientAdapterOptions): RealtimeClientAdapter {
  const streams = new Map<string, ChannelStream>();
  const closeTimer = createCell<Timer>(undefined);

  const scheduleReconnect = (channel: string, stream: ChannelStream) => {
    setStatus(stream, 'connecting');
    const delay = Math.min(BASE_RETRY_DELAY_MS * 2 ** stream.retryCount.get(), MAX_RETRY_DELAY_MS);
    stream.retryCount.update((count) => count + 1);
    stream.retryTimer.set(setTimeout(() => connect(channel, stream), delay));
  };

  const readStream = async (
    channel: string,
    stream: ChannelStream,
    signal: AbortSignal,
  ): Promise<void> => {
    const iterable = await open(channel, signal);
    if (signal.aborted) {
      return;
    }
    setStatus(stream, 'open');
    const stableTimer = setTimeout(() => stream.retryCount.set(0), STABLE_CONNECTION_MS);
    try {
      for await (const event of iterable) {
        if (signal.aborted) {
          return;
        }
        stream.retryCount.set(0);
        dispatch(stream, event);
        if (signal.aborted) {
          return;
        }
      }
    } finally {
      clearTimeout(stableTimer);
    }
  };

  const consume = async (channel: string, stream: ChannelStream, signal: AbortSignal) => {
    try {
      await readStream(channel, stream, signal);
    } catch (error) {
      if (!signal.aborted && isFatal(error)) {
        stop(stream);
        setStatus(stream, 'closed');
      }
    }
    if (!signal.aborted) {
      scheduleReconnect(channel, stream);
    }
  };

  function connect(channel: string, stream: ChannelStream) {
    const controller = new AbortController();
    stream.controller.set(controller);
    setStatus(stream, 'connecting');
    void consume(channel, stream, controller.signal);
  }

  const teardown = (channel: string, stream: ChannelStream) => {
    stop(stream);
    if (streams.get(channel) === stream) {
      streams.delete(channel);
    }
  };

  const restartStopped = () => {
    for (const [channel, stream] of streams) {
      if (stream.controller.get() === null && stream.subscribers.size > 0) {
        stream.retryCount.set(0);
        connect(channel, stream);
      }
    }
  };

  return {
    subscribe<T>(channel: string, handlers: RealtimeSubscribeHandlers<T>) {
      clearTimeout(closeTimer.get());
      const subscriber: Subscriber = {
        onMessage: (event) => handlers.onMessage(event as T),
        onSignal: handlers.onSignal,
        onStatus: handlers.onStatus,
      };

      const existing = streams.get(channel);
      const stream = existing ?? createChannelStream();
      clearTimeout(stream.teardownTimer.get());
      stream.subscribers.add(subscriber);
      if (!existing) {
        streams.set(channel, stream);
        connect(channel, stream);
      } else if (stream.controller.get() === null) {
        stream.retryCount.set(0);
        connect(channel, stream);
      } else {
        subscriber.onStatus?.(stream.status.get());
      }

      const active = createCell(true);
      return () => {
        if (!active.get()) {
          return;
        }
        active.set(false);
        stream.subscribers.delete(subscriber);
        if (stream.subscribers.size > 0 || streams.get(channel) !== stream) {
          return;
        }
        stream.teardownTimer.set(
          setTimeout(() => {
            if (stream.subscribers.size === 0) {
              teardown(channel, stream);
            }
          }, 0),
        );
      };
    },

    close() {
      clearTimeout(closeTimer.get());
      closeTimer.set(
        setTimeout(() => {
          for (const [channel, stream] of Array.from(streams)) {
            teardown(channel, stream);
          }
        }, 0),
      );
    },

    refresh() {
      restartStopped();
    },
  };
}
