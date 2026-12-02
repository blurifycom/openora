import { metrics, type Meter } from '@opentelemetry/api';
import { createLogger } from '../kernel/logger.js';

const logger = createLogger('metrics');
const FAILURE_LOG_INTERVAL_MS = 60_000;
const rebinders = new Set<() => void>();
let failureLoggedAt = Number.NEGATIVE_INFINITY;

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
    if (now - failureLoggedAt < FAILURE_LOG_INTERVAL_MS) {
      return;
    }
    failureLoggedAt = now;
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
  let state: { meter: Meter; bound: Bound<T> } | undefined;

  function current(): T {
    const meter = resolveMeter();
    if (state?.meter !== meter) {
      state?.bound.release();
      state = { meter, bound: bind(meter) };
    }
    return state.bound.instruments;
  }

  const rebind = () => {
    current();
  };
  rebinders.add(rebind);
  safely(rebind);

  return {
    current,
    release() {
      rebinders.delete(rebind);
      state?.bound.release();
      state = undefined;
    },
  };
}

export function rebindMeters(): void {
  for (const rebind of rebinders) {
    safely(rebind);
  }
}
