import type { DrizzleDb } from '@openora/core/server';
import { shipAuditBatch, SHIP_BATCH_SIZE } from './ship-audit-batch.js';

const DEFAULT_INTERVAL_MS = 200;

const MAX_BACKOFF_MS = 5_000;

export type AuditShipperOptions = {
  chainDb?: DrizzleDb;
  intervalMs?: number;
  onError?: (err: unknown) => void;
};

export class AuditShipper {
  private running = false;
  private generation = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private draining: Promise<void> | undefined;
  private failures = 0;

  constructor(
    private readonly db: DrizzleDb,
    private readonly opts: AuditShipperOptions = {},
  ) {}

  start(): void {
    if (this.running) {
      return;
    }
    this.running = true;
    this.generation += 1;
    this.schedule(this.generation);
  }

  async stop(): Promise<void> {
    this.running = false;
    this.generation += 1;
    clearTimeout(this.timer);
    await this.draining;
  }

  private schedule(generation: number): void {
    const intervalMs = this.opts.intervalMs ?? DEFAULT_INTERVAL_MS;
    const delayMs =
      this.failures === 0 ? intervalMs : Math.min(intervalMs * 2 ** this.failures, MAX_BACKOFF_MS);
    this.timer = setTimeout(() => {
      const draining = this.drain(generation).finally(() => {
        if (this.draining === draining) {
          this.draining = undefined;
        }
      });
      this.draining = draining;
    }, delayMs);
    this.timer.unref?.();
  }

  private async drain(generation: number): Promise<void> {
    const current = () => generation === this.generation;
    try {
      while (current()) {
        const shipped = await shipAuditBatch(this.db, { chainDb: this.opts.chainDb ?? this.db });
        if (shipped !== SHIP_BATCH_SIZE) {
          break;
        }
      }
      this.failures = 0;
    } catch (err) {
      this.failures += 1;
      this.opts.onError?.(err);
    }
    if (current()) {
      this.schedule(generation);
    }
  }
}
