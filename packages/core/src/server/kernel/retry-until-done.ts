import { createCell, MINUTE_MS } from '@openora/core/contracts';
import { setTimeout as sleep } from 'node:timers/promises';

export async function retryUntilDone<T>(
  attempt: () => Promise<T>,
  options: {
    signal: AbortSignal;
    onFailure: (err: unknown, retryInMs: number) => void;
    firstDelayMs?: number;
    maxDelayMs?: number;
  },
): Promise<T | undefined> {
  const { signal, onFailure, firstDelayMs = 1_000, maxDelayMs = MINUTE_MS } = options;
  const delay = createCell(firstDelayMs);
  while (!signal.aborted) {
    try {
      return await attempt();
    } catch (err) {
      if (signal.aborted) {
        return undefined;
      }
      onFailure(err, delay.get());
    }
    await sleep(delay.get(), undefined, { signal }).catch(() => undefined);
    delay.update((current) => Math.min(current * 2, maxDelayMs));
  }
  return undefined;
}
