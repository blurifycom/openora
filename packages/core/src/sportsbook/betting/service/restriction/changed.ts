import type { SportsbookRestriction } from '../../contract/index.js';

export function changed(before: SportsbookRestriction, after: SportsbookRestriction): boolean {
  return before.restricted !== after.restricted || before.reason !== after.reason;
}
