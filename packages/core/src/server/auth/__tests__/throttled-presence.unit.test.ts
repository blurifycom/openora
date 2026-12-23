import { describe, expect, it, vi } from 'vitest';
import { throttledPresence } from '../throttled-presence.js';

const PLAYER = '5f0c8a5e-7d0b-4d1c-9b59-0d6f0c6f9a11';
const OTHER = '5f0c8a5e-7d0b-4d1c-9b59-0d6f0c6f9a12';

describe('throttledPresence', () => {
  it('records each player once per window', async () => {
    const now = vi.fn(() => 0);
    const record = vi.fn(async () => {});
    const touch = throttledPresence(record, now);

    await touch(PLAYER);
    await touch(PLAYER);
    await touch(OTHER);
    expect(record.mock.calls).toEqual([[PLAYER], [OTHER]]);

    now.mockReturnValue(30_000);
    await touch(PLAYER);
    expect(record).toHaveBeenCalledTimes(3);
  });

  it('records again after a failed write', async () => {
    const record = vi.fn(async () => {}).mockRejectedValueOnce(new Error('database is down'));
    const touch = throttledPresence(record);

    await expect(touch(PLAYER)).rejects.toThrow('database is down');
    await touch(PLAYER);
    expect(record).toHaveBeenCalledTimes(2);
  });
});
