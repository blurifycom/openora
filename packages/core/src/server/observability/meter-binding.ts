import { MINUTE_MS, createCell } from '@openora/core/contracts';
import { createNoopMeter, metrics, type Meter } from '@opentelemetry/api';
import { createLogger } from '../kernel/logger.js';

const logger = createLogger('metrics');
const FAILURE_LOG_INTERVAL_MS = MINUTE_MS;
const rebinders = new Set<() => void>();
const failureLoggedAt = createCell(Number.NEGATIVE_INFINITY);

export type MeterResolver = () => Meter;

export const globalMeter: MeterResolver = () => metrics.getMeter('openora');

export type Bound<T> = { instruments: T; release(): void };

export type MeterBinding<T> = {
  current(): T;
  release(): void;
};

export function safely(record: () => void): void {
  try {
    record();
  } catch (err) {
    const now = Date.now();
    if (now - failureLoggedAt.get() < FAILURE_LOG_INTERVAL_MS) {
      return;
    }
    failureLoggedAt.set(now);
    try {
      logger.warn(
        { errorName: err instanceof Error ? err.name : typeof err },
        'metric not recorded',
      );
    } catch {
      return;
    }
  }
}

export function bindToMeter<T>(
  resolveMeter: MeterResolver,
  bind: (meter: Meter) => Bound<T>,
): MeterBinding<T> {
  const state = createCell<{ meter: Meter; bound: Bound<T> } | undefined>(undefined);
  const released = createCell(false);

  function current(): T {
    const meter = released.get() ? createNoopMeter() : resolveMeter();
    const previous = state.get();
    if (previous?.meter === meter) {
      return previous.bound.instruments;
    }
    const next = { meter, bound: bind(meter) };
    state.set(next);
    if (previous) {
      safely(previous.bound.release);
    }
    return next.bound.instruments;
  }

  const rebind = () => {
    current();
  };
  rebinders.add(rebind);
  safely(rebind);

  return {
    current,
    release() {
      released.set(true);
      rebinders.delete(rebind);
      const previous = state.get();
      state.set(undefined);
      if (previous) {
        safely(previous.bound.release);
      }
    },
  };
}

export function rebindMeters(): void {
  for (const rebind of rebinders) {
    safely(rebind);
  }
}
