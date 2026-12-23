import { randomUUID } from 'node:crypto';
import {
  createCell,
  MINUTE_MS,
  type Cell,
  type MessageBrokerAdapter,
  type EventEnvelope,
  type BrokerHandler,
  type DeadLetters,
  type SubscribeOptions,
} from '@openora/core/contracts';
import type { RedisClient } from './redis-client.js';
import type { Logger } from 'pino';
import { createLogger } from './logger.js';
import { foldAsync } from './fold-async.js';
import { errorMessage } from './error-message.js';
import { EVENT_RETENTION_MS } from './event-bus.js';

const STREAM_PREFIX = 'oss:evt:';
const DLQ_PREFIX = 'oss:dlq:';
const READ_COUNT = 10;
const BLOCK_MS = 5_000;
const CLAIM_INTERVAL_MS = 30_000;
const CLAIM_MIN_IDLE_MS = MINUTE_MS;
const RETRY_DELAY_MS = 2_000;
const PENDING_LAG_THRESHOLD = 100;
const LAG_LOG_INTERVAL_MS = MINUTE_MS;
const MAX_DELIVERIES = 5;

export function streamStartIdFromEnv(raw: string | undefined, splitService: boolean): '$' | '0' {
  if (raw === undefined || raw === '' || raw === '$') {
    return '$';
  }
  if (raw === '0' && !splitService) {
    throw new Error(
      'EVENT_BUS_START_ID=0 needs a selected service. Only a newly split service starts its consumer ' +
        'groups at the oldest retained event; the main API would replay every handler it runs.',
    );
  }
  if (raw === '0') {
    return '0';
  }
  throw new Error(`EVENT_BUS_START_ID must be "$" or "0", got "${raw}".`);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

type StreamMessage = { id: string; message: Record<string, string> };
type StreamReadReply = Array<{ name: string; messages: StreamMessage[] }> | null;
type StreamClaimReply = {
  nextId: string;
  messages: (StreamMessage | null)[];
  deletedMessages: string[];
};

type RedisStreamsBrokerOptions = {
  serviceName: string;

  startId?: '$' | '0';

  reclaim?: { intervalMs: number; minIdleMs: number };
};

type LoopState = {
  stopped: boolean;
  ready: boolean;
  lastClaimAt: number;
  claimCursor: string;
};

type Consumer = {
  reader: RedisClient;
  key: string;
  group: string;
  handlers: Set<BrokerHandler>;
  state: Cell<LoopState>;
};

type ConsumerLoop = {
  handlers: Set<BrokerHandler>;
  stop: () => void;
  done: Promise<void>;
};

export function streamKey(topic: string): string {
  return STREAM_PREFIX + topic;
}

export function dlqKey(streamKeyName: string): string {
  return DLQ_PREFIX + streamKeyName.slice(STREAM_PREFIX.length);
}

export function streamIdTime(id: string): number {
  return Number(id.split('-')[0]);
}

export function streamIdAfter(a: string, b: string): boolean {
  const [aTime = 0n, aSeq = 0n] = a.split('-').map(BigInt);
  const [bTime = 0n, bSeq = 0n] = b.split('-').map(BigInt);
  return aTime > bTime || (aTime === bTime && aSeq > bSeq);
}

export function isBusyGroupError(err: unknown): boolean {
  return err instanceof Error && err.message.includes('BUSYGROUP');
}

type RedisStreamsBrokerDeps = {
  client: RedisClient;
  logger: Logger;
  serviceName: string;
  startId: '$' | '0';
  consumerId: string;
  loops: Map<string, ConsumerLoop>;
  lagLoggedAt: Map<string, number>;
  claimIntervalMs: number;
  claimMinIdleMs: number;
};

async function publish(deps: RedisStreamsBrokerDeps, envelope: EventEnvelope): Promise<void> {
  await deps.client.xAdd(
    streamKey(envelope.topic),
    '*',
    { data: JSON.stringify(envelope) },
    {
      TRIM: {
        strategy: 'MINID',
        strategyModifier: '~',
        threshold: Date.now() - EVENT_RETENTION_MS,
      },
    },
  );
}

function subscribe(
  deps: RedisStreamsBrokerDeps,
  topic: string,
  handler: BrokerHandler,
  options?: SubscribeOptions,
): () => void {
  const group = options?.consumerGroup ?? deps.serviceName;
  const key = streamKey(topic);
  const loopKey = `${key}::${group}`;

  const loop = deps.loops.get(loopKey) ?? startLoop(deps, key, group);
  deps.loops.set(loopKey, loop);
  loop.handlers.add(handler);

  return () => {
    const current = deps.loops.get(loopKey);
    if (!current || !current.handlers.delete(handler)) {
      return;
    }
    if (current.handlers.size === 0) {
      deps.loops.delete(loopKey);
      current.stop();
    }
  };
}

async function deadLetters(deps: RedisStreamsBrokerDeps): Promise<DeadLetters> {
  type Newest = { key: string; id: string };
  type Tally = { count: number; newest: Newest | null };
  const addStream = async ({ count, newest }: Tally, key: string): Promise<Tally> => {
    const length = await deps.client.xLen(key);
    const [last] = await deps.client.xRevRange(key, '+', '-', { COUNT: 1 });
    const isNewer = last && (!newest || streamIdAfter(last.id, newest.id));
    return { count: count + length, newest: isNewer ? { key, id: last.id } : newest };
  };
  const { count, newest } = await foldAsync(
    deps.client.scanIterator({ MATCH: `${DLQ_PREFIX}*`, TYPE: 'stream', COUNT: 1000 }),
    {
      seed: { count: 0, newest: null } as Tally,
      step: (tally, keys) => foldAsync(keys, { seed: tally, step: addStream }),
    },
  );
  return { count, newest: newest && `${newest.key}/${newest.id}` };
}

async function close(deps: RedisStreamsBrokerDeps): Promise<void> {
  const loops = [...deps.loops.values()];
  deps.loops.clear();
  for (const loop of loops) {
    loop.stop();
  }
  await Promise.allSettled(loops.map((loop) => loop.done));
}

function startLoop(deps: RedisStreamsBrokerDeps, key: string, group: string): ConsumerLoop {
  const handlers = new Set<BrokerHandler>();
  const reader = deps.client.duplicate();
  reader.on('error', (err: unknown) =>
    deps.logger.error({ err, key, group }, 'stream reader connection error'),
  );

  const state = createCell<LoopState>({
    stopped: false,
    ready: false,
    lastClaimAt: 0,
    claimCursor: '0-0',
  });

  const stop = (): void => {
    state.update((current) => ({ ...current, stopped: true }));
    reader.destroy();
  };

  const done = consume(deps, { reader, key, group, handlers, state });

  return { handlers, stop, done };
}

async function joinGroup(
  deps: RedisStreamsBrokerDeps,
  { reader, key, group }: Consumer,
): Promise<void> {
  if (!reader.isOpen) {
    await reader.connect();
  }
  try {
    await reader.xGroupCreate(key, group, deps.startId, { MKSTREAM: true });
  } catch (err) {
    if (!isBusyGroupError(err)) {
      throw err;
    }
  }
}

async function readOnce(deps: RedisStreamsBrokerDeps, consumer: Consumer): Promise<void> {
  const { reader, key, group, state } = consumer;
  if (!state.get().ready) {
    await joinGroup(deps, consumer);
    state.update((current) => ({ ...current, ready: true }));
  }
  if (Date.now() - state.get().lastClaimAt > deps.claimIntervalMs) {
    state.update((current) => ({ ...current, lastClaimAt: Date.now() }));
    await reportLag(deps, reader, key, group);
    await reclaimPending(deps, consumer);
  }
  const reply = (await reader.xReadGroup(
    group,
    deps.consumerId,
    { key, id: '>' },
    { COUNT: READ_COUNT, BLOCK: Math.min(BLOCK_MS, deps.claimIntervalMs) },
  )) as StreamReadReply;
  for (const stream of reply ?? []) {
    for (const message of stream.messages) {
      await dispatch(deps, consumer, message, 1);
    }
  }
}

async function consume(deps: RedisStreamsBrokerDeps, consumer: Consumer): Promise<void> {
  const { key, group, state } = consumer;
  while (!state.get().stopped) {
    try {
      await readOnce(deps, consumer);
    } catch (err) {
      if (state.get().stopped) {
        break;
      }
      state.update((current) => ({ ...current, ready: false }));
      deps.logger.error({ err, key, group }, 'stream loop error, retrying');
      await delay(RETRY_DELAY_MS);
    }
  }
}

async function reportLag(
  deps: RedisStreamsBrokerDeps,
  reader: RedisClient,
  key: string,
  group: string,
): Promise<void> {
  try {
    const { pending } = await reader.xPending(key, group);
    const lagKey = `${key}\0${group}`;
    const due = Date.now() - (deps.lagLoggedAt.get(lagKey) ?? 0) >= LAG_LOG_INTERVAL_MS;
    if (pending > PENDING_LAG_THRESHOLD && due) {
      deps.lagLoggedAt.set(lagKey, Date.now());
      deps.logger.warn({ stream: key, group, pending }, 'stream consumer lagging');
    }
  } catch (err) {
    deps.logger.error({ err, stream: key, group }, 'stream lag check failed');
  }
}

async function redeliver(
  deps: RedisStreamsBrokerDeps,
  consumer: Consumer,
  message: StreamMessage,
): Promise<void> {
  const { reader, key, group } = consumer;
  const deliveries = await deliveryCount(reader, key, group, message.id);
  if (streamIdTime(message.id) < Date.now() - EVENT_RETENTION_MS) {
    await deadLetter(deps, consumer, {
      message,
      deliveries,
      err: new Error('pending past the event retention window'),
    });
    return;
  }
  await dispatch(deps, consumer, message, deliveries);
}

async function claimPage(deps: RedisStreamsBrokerDeps, consumer: Consumer): Promise<void> {
  const { reader, key, group, state } = consumer;
  const claimed = (await reader.xAutoClaim(
    key,
    group,
    deps.consumerId,
    deps.claimMinIdleMs,
    state.get().claimCursor,
    { COUNT: READ_COUNT },
  )) as StreamClaimReply;
  if (claimed.deletedMessages.length > 0) {
    deps.logger.error(
      { key, group, ids: claimed.deletedMessages },
      'pending stream entries were trimmed before they were processed',
    );
  }
  for (const message of claimed.messages) {
    if (message) {
      await redeliver(deps, consumer, message);
    }
  }
  state.update((current) => ({ ...current, claimCursor: claimed.nextId }));
}

async function reclaimPending(deps: RedisStreamsBrokerDeps, consumer: Consumer): Promise<void> {
  const { key, group, state } = consumer;
  try {
    do {
      await claimPage(deps, consumer);
    } while (state.get().claimCursor !== '0-0');
  } catch (err) {
    deps.logger.error({ err, key, group }, 'stream reclaim failed');
  }
}

async function deliveryCount(
  reader: RedisClient,
  key: string,
  group: string,
  id: string,
): Promise<number> {
  const [entry] = await reader.xPendingRange(key, group, id, id, 1);
  return entry?.deliveriesCounter ?? 1;
}

async function deadLetter(
  deps: RedisStreamsBrokerDeps,
  { reader, key, group }: Consumer,
  { message, deliveries, err }: { message: StreamMessage; deliveries: number; err: unknown },
): Promise<void> {
  await reader.xAdd(dlqKey(key), '*', {
    data: message.message['data'] ?? '',
    group,
    streamId: message.id,
    deliveries: String(deliveries),
    error: errorMessage(err),
  });
  await reader.xAck(key, group, message.id);
  deps.logger.error({ err, key, group, id: message.id, deliveries }, 'event dead-lettered');
}

function parseEnvelope(raw: string): { envelope: EventEnvelope } | { err: unknown } {
  try {
    return { envelope: JSON.parse(raw) };
  } catch (err) {
    return { err };
  }
}

async function dispatch(
  deps: RedisStreamsBrokerDeps,
  consumer: Consumer,
  message: StreamMessage,
  deliveries: number,
): Promise<void> {
  const { reader, key, group, handlers } = consumer;
  const raw = message.message['data'];
  if (raw === undefined) {
    await reader.xAck(key, group, message.id);
    return;
  }
  const parsed = parseEnvelope(raw);
  if ('err' in parsed) {
    await deadLetter(deps, consumer, { message, deliveries, err: parsed.err });
    return;
  }
  const { envelope } = parsed;
  const failure = await foldAsync(handlers, {
    seed: undefined as { err: unknown } | undefined,
    step: async (previous, fn) => {
      try {
        await fn(envelope);
        return previous;
      } catch (err) {
        deps.logger.error(
          { err, topic: envelope.topic, deliveries },
          'message broker handler threw',
        );
        return { err };
      }
    },
  });
  if (!failure) {
    await reader.xAck(key, group, message.id);
  } else if (deliveries >= MAX_DELIVERIES) {
    await deadLetter(deps, consumer, { message, deliveries, err: failure.err });
  }
}

export function createRedisStreamsBroker(client: RedisClient, opts: RedisStreamsBrokerOptions) {
  const deps: RedisStreamsBrokerDeps = {
    client,
    logger: createLogger('message-broker'),
    consumerId: randomUUID(),
    loops: new Map<string, ConsumerLoop>(),
    lagLoggedAt: new Map<string, number>(),
    serviceName: opts.serviceName,
    startId: opts.startId ?? '$',
    claimIntervalMs: opts.reclaim?.intervalMs ?? CLAIM_INTERVAL_MS,
    claimMinIdleMs: opts.reclaim?.minIdleMs ?? CLAIM_MIN_IDLE_MS,
  };
  return {
    publish: (envelope: EventEnvelope) => publish(deps, envelope),
    publishMany: (envelopes: readonly EventEnvelope[]) =>
      Promise.allSettled(envelopes.map((envelope) => publish(deps, envelope))),
    subscribe: (topic: string, handler: BrokerHandler, options?: SubscribeOptions) =>
      subscribe(deps, topic, handler, options),
    deadLetters: () => deadLetters(deps),
    close: () => close(deps),
  } satisfies MessageBrokerAdapter;
}

export type RedisStreamsBroker = ReturnType<typeof createRedisStreamsBroker>;
