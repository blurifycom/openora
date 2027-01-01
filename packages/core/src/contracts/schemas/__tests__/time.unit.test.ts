import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { isoDay } from '../time.js';

describe('isoDay', () => {
  it.each([
    ['2026-03-01T00:00:00.000Z', '2026-03-01'],
    ['2026-03-01T23:59:59.999Z', '2026-03-01'],
    ['2026-03-01T23:59:59.999-05:00', '2026-03-02'],
    ['2026-03-01T00:00:00.000+05:00', '2026-02-28'],
    ['2026-12-31T23:59:59.999Z', '2026-12-31'],
    ['2028-02-29T12:00:00.000Z', '2028-02-29'],
    ['2026-03-01T00:00:00.000-00:00', '2026-03-01'],
  ])('%s is the UTC day %s', (iso, expected) => {
    expect(isoDay(new Date(iso))).toBe(expected);
  });

  it('is the UTC calendar day for any instant in the supported years', () => {
    fc.assert(
      fc.property(
        fc.date({
          noInvalidDate: true,
          min: new Date('1970-01-01T00:00:00Z'),
          max: new Date('9999-12-31T23:59:59Z'),
        }),
        (date) => {
          const key = isoDay(date);
          expect(key).toMatch(/^\d{4}-\d{2}-\d{2}$/);
          expect(new Date(`${key}T00:00:00.000Z`).getTime()).toBeLessThanOrEqual(date.getTime());
          expect(new Date(`${key}T00:00:00.000Z`).getTime() + 86_400_000).toBeGreaterThan(
            date.getTime(),
          );
        },
      ),
    );
  });
});
