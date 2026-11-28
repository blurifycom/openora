import { vi } from 'vitest';

const WAIT_FOR_TIMEOUT_MS = 15_000;
const waitFor = vi.waitFor;

vi.waitFor = (callback, options) =>
  waitFor(
    callback,
    typeof options === 'number' ? options : { timeout: WAIT_FOR_TIMEOUT_MS, ...options },
  );
