import { walletImplementer, type WalletRouterDeps } from './shared.js';
import { walletBalanceRouter } from './balance.router.js';
import { withdrawalRouter } from './withdrawal/withdrawal.router.js';
import { depositRouter } from './deposit.router.js';
import { adjustmentRouter } from './adjustment.router.js';
import { historyRouter } from './history.router.js';
import { withdrawalQueueRouter } from './withdrawal/withdrawal-queue.router.js';
import { autoApprovalRouter } from './auto-approval.router.js';
import { turnoverRouter } from './turnover.router.js';
import { assetRouter } from './asset.router.js';
import { addressBookRouter } from './address-book.router.js';
import { swapRouter } from './swap.router.js';
import { onRampRouter } from './on-ramp.router.js';
import { custodySweepRouter } from './custody-sweep.router.js';
import { reconciliationRouter } from './reconciliation.router.js';

export { walletBalanceChannel } from './balance.router.js';
export { type WalletRouterDeps } from './shared.js';

export function createWalletRouter({ adminGuard, ...deps }: WalletRouterDeps) {
  const os = walletImplementer();

  return os.router({
    ...walletBalanceRouter(os, deps),
    ...withdrawalRouter(os, deps),
    ...depositRouter(os, deps),
    ...adjustmentRouter(os, deps, adminGuard),
    ...historyRouter(os, deps, adminGuard),
    ...withdrawalQueueRouter(os, deps, adminGuard),
    ...autoApprovalRouter(os, deps, adminGuard),
    ...turnoverRouter(os, deps, adminGuard),
    ...assetRouter(os, deps, adminGuard),
    ...addressBookRouter(os, deps),
    ...swapRouter(os, deps),
    ...onRampRouter(os, deps),
    ...custodySweepRouter(os, deps, adminGuard),
    ...reconciliationRouter(os, deps, adminGuard),
  });
}
