import { describe, expect, it, vi } from 'vitest';
import { once } from '../once.js';

describe('once', () => {
  it('builds on the first call and hands the same value to every later call', () => {
    const make = vi.fn((name: string) => ({ name }));
    const get = once(make);

    expect(get('first')).toBe(get('second'));
    expect(make).toHaveBeenCalledExactlyOnceWith('first');
  });

  it('keeps an empty result instead of building again', () => {
    const make = vi.fn(() => null);
    const get = once(make);

    expect([get(), get()]).toEqual([null, null]);
    expect(make).toHaveBeenCalledOnce();
  });

  it('builds again after a failed attempt', () => {
    const make = vi
      .fn<() => string>()
      .mockImplementationOnce(() => {
        throw new Error('not bound yet');
      })
      .mockReturnValue('ready');
    const get = once(make);

    expect(get).toThrow('not bound yet');
    expect(get()).toBe('ready');
  });
});
