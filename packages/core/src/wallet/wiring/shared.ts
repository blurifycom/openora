import {
  createLogger,
  optionalPort,
  type CoreTokenCatalog,
  type Plugin,
  type TypedContainer,
} from '@openora/core/server';
import {
  BONUS_FUND_LOCKS,
  PLATFORM_CONFIG,
  createCell,
  queue,
  UuidSchema,
} from '@openora/core/contracts';
import * as z from 'zod';
import { requireBonusFundLocks } from '../service/deposit/require-bonus-fund-locks.js';

export type WalletContainer = TypedContainer<CoreTokenCatalog>;
export type WalletPluginContext = Parameters<Plugin<CoreTokenCatalog>['register']>[0];

export const walletLogger = createLogger('wallet');

export const WALLET_RECONCILIATION_QUEUE = queue('wallet-reconciliation');
export const WalletReconciliationJobSchema = z.object({ runId: UuidSchema.optional() });

export const bonusFundLocksOf = (c: WalletContainer) =>
  requireBonusFundLocks(optionalPort(c, PLATFORM_CONFIG), optionalPort(c, BONUS_FUND_LOCKS));

export function peekable<T>(make: (c: WalletContainer) => T) {
  const cell = createCell<{ value: T } | null>(null);
  return {
    of(c: WalletContainer) {
      const made = cell.get() ?? { value: make(c) };
      cell.set(made);
      return made.value;
    },
    peek: () => cell.get()?.value ?? null,
  };
}
