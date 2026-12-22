import type { DrizzleTx } from '@openora/core/server';
import type { WalletCommandsDeps } from './deps.js';
import { type UnconfirmedLaunch, fileUnconfirmedLaunch } from './file-unconfirmed-launch.js';

export function reportUnconfirmedLaunch(
  deps: WalletCommandsDeps,
  tx: unknown,
  args: UnconfirmedLaunch,
): Promise<{ recorded: boolean }> {
  return fileUnconfirmedLaunch(tx as DrizzleTx, args, deps.audit);
}
