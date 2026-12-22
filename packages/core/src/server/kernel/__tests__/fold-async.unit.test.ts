import { setImmediate as tick } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import { foldAsync } from '../fold-async.js';

describe('foldAsync', () => {
  it('returns the seed for no items', async () => {
    expect(await foldAsync([], { seed: 7, step: (sum) => sum + 1 })).toBe(7);
  });

  it('starts a step only after the one before it has settled', async () => {
    const step = vi.fn(async (seen: readonly string[], item: string) => {
      await tick();
      return [...seen, `${item}${seen.length}`];
    });
    expect(await foldAsync(['a', 'b', 'c'], { seed: [], step })).toEqual(['a0', 'b1', 'c2']);
    expect(step.mock.calls.map(([seen]) => seen.length)).toEqual([0, 1, 2]);
  });

  it('stops at the first failing step and rejects with its error', async () => {
    const step = vi.fn(async (sum: number, item: number) => {
      if (item === 2) {
        throw new Error('row 2');
      }
      return sum + item;
    });
    await expect(foldAsync([1, 2, 3], { seed: 0, step })).rejects.toThrow('row 2');
    expect(step).toHaveBeenCalledTimes(2);
  });

  it('pulls no further item once until holds', async () => {
    const pulled = vi.fn();
    async function* source() {
      for (const item of [1, 2, 3]) {
        pulled(item);
        yield item;
      }
    }
    const sum = await foldAsync(source(), {
      seed: 0,
      step: (total, item) => total + item,
      until: (total) => total >= 3,
    });
    expect(sum).toBe(3);
    expect(pulled.mock.calls).toEqual([[1], [2]]);
  });

  it('takes no step when until already holds for the seed', async () => {
    const step = vi.fn((total: number) => total);
    expect(await foldAsync([1], { seed: 0, step, until: (total) => total === 0 })).toBe(0);
    expect(step).not.toHaveBeenCalled();
  });
});
