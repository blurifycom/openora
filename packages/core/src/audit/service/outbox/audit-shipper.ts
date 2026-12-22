import { createCell } from '@openora/core/contracts';
import type { DrizzleDb } from '@openora/core/server';
import { shipAuditBatch, SHIP_BATCH_SIZE } from './ship-audit-batch.js';

const DEFAULT_INTERVAL_MS = 200;

const MAX_BACKOFF_MS = 5_000;

export type AuditShipperOptions = {
  chainDb?: DrizzleDb;
  intervalMs?: number;
  onError?: (err: unknown) => void;
};

export function createAuditShipper(db: DrizzleDb, opts: AuditShipperOptions = {}) {
  const running = createCell(false);
  const generation = createCell(0);
  const timer = createCell<ReturnType<typeof setTimeout> | undefined>(undefined);
  const draining = createCell<Promise<void> | undefined>(undefined);
  const failures = createCell(0);

  const schedule = (scheduled: number): void => {
    const intervalMs = opts.intervalMs ?? DEFAULT_INTERVAL_MS;
    const delayMs =
      failures.get() === 0
        ? intervalMs
        : Math.min(intervalMs * 2 ** failures.get(), MAX_BACKOFF_MS);
    const next = setTimeout(() => {
      const current = drain(scheduled).finally(() => {
        if (draining.get() === current) {
          draining.set(undefined);
        }
      });
      draining.set(current);
    }, delayMs);
    timer.set(next);
    next.unref?.();
  };

  const drain = async (scheduled: number): Promise<void> => {
    const current = () => scheduled === generation.get();
    try {
      while (current()) {
        const shipped = await shipAuditBatch(db, { chainDb: opts.chainDb ?? db });
        if (shipped !== SHIP_BATCH_SIZE) {
          break;
        }
      }
      failures.set(0);
    } catch (err) {
      failures.update((count) => count + 1);
      opts.onError?.(err);
    }
    if (current()) {
      schedule(scheduled);
    }
  };

  return {
    start: (): void => {
      if (running.get()) {
        return;
      }
      running.set(true);
      schedule(generation.update((value) => value + 1));
    },
    stop: async (): Promise<void> => {
      running.set(false);
      generation.update((value) => value + 1);
      clearTimeout(timer.get());
      await draining.get();
    },
  };
}

export type AuditShipper = ReturnType<typeof createAuditShipper>;
