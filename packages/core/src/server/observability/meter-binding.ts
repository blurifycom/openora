import { MINUTE_MS } from '@openora/core/contracts';
import { createNoopMeter, metrics, type Meter } from '@opentelemetry/api';
import { createLogger } from '../kernel/logger.js';

const logger = createLogger('metrics');
const FAILURE_LOG_INTERVAL_MS = MINUTE_MS;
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
  let released = false;

  function current(): T {
    const meter = released ? createNoopMeter() : resolveMeter();
    if (state?.meter !== meter) {
      const previous = state;
      state = { meter, bound: bind(meter) };
      if (previous) {
        safely(previous.bound.release);
      }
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
      released = true;
      rebinders.delete(rebind);
      const previous = state;
      state = undefined;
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
