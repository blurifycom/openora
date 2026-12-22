import { describe, expect, it } from 'vitest';
import { createCell } from '../cell.js';

describe('createCell', () => {
  it('holds the initial value until it is set', () => {
    const cell = createCell<string | null>(null);
    expect(cell.get()).toBeNull();
    cell.set('open');
    expect(cell.get()).toBe('open');
  });

  it('derives the next value from the current one and returns it', () => {
    const cell = createCell<readonly number[]>([1]);
    expect(cell.update((items) => [...items, 2])).toEqual([1, 2]);
    expect(cell.get()).toEqual([1, 2]);
  });

  it('keeps the value when a change throws', () => {
    const cell = createCell(1);
    expect(() =>
      cell.update(() => {
        throw new Error('refused');
      }),
    ).toThrow('refused');
    expect(cell.get()).toBe(1);
  });

  it('shares nothing between two cells', () => {
    const first = createCell(0);
    const second = createCell(0);
    first.set(5);
    expect(second.get()).toBe(0);
  });
});
