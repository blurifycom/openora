import type { SportsbookSessionArgs, SportsbookSessionOutcome } from '@openora/core/contracts';
import { describeSession } from '../session/describe-session.js';
import type { LedgerDeps } from './bet.types.js';

export async function describeBetSession(
  deps: LedgerDeps,
  args: SportsbookSessionArgs,
): Promise<SportsbookSessionOutcome> {
  return describeSession(deps.sessions, args);
}
