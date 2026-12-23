import { setTimeout as delay } from 'node:timers/promises';

const ATTEMPTS = 100;
const INTERVAL_MS = 100;

export async function waitUntil(
  what: string,
  isTrue: () => boolean | Promise<boolean>,
): Promise<void> {
  for (const _attempt of Array.from({ length: ATTEMPTS })) {
    if (await isTrue()) {
      return;
    }
    await delay(INTERVAL_MS);
  }
  throw new Error(`gave up waiting: ${what}`);
}
