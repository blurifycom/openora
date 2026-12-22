import type { WalletReader } from '@openora/core/contracts';
import {
  type WalletReaderServiceDeps,
  type WalletReaderDeps,
  createWalletReaderDeps,
} from './deps.js';
import {
  sumProviderTransactions,
  findProviderTransaction,
  findOwnProviderTransaction,
} from './find-provider-transaction.js';
import {
  getLifetimeDeposit,
  getDepositsByCurrency,
  isFirstDeposit,
  hasQualifyingDeposit,
  getLastDeposit,
  getLastDepositAts,
} from './get-lifetime-deposit.js';
import {
  getWithdrawalCountInWindow,
  getWithdrawalCountsInWindow,
  getLifetimeWithdrawals,
  getWithdrawalRequestsSince,
} from './get-lifetime-withdrawals.js';
import { getMoneyByWindow, getTurnoverSince } from './get-money-by-window.js';
import { readBalances, readTurnover, hasWallet, readBalance } from './read-balance.js';

export function createWalletReader(input: WalletReaderServiceDeps): Required<WalletReader> {
  const deps: WalletReaderDeps = createWalletReaderDeps(input);
  return {
    getBalances: (...args) => readBalances(deps, ...args),
    readTurnover: (...args) => readTurnover(deps, ...args),
    getLifetimeDeposit: (...args) => getLifetimeDeposit(deps, ...args),
    getDepositsByCurrency: (...args) => getDepositsByCurrency(deps, ...args),
    getMoneyByWindow: (...args) => getMoneyByWindow(deps, ...args),
    hasWallet: (...args) => hasWallet(deps, ...args),
    sumProviderTransactions: (...args) => sumProviderTransactions(deps, ...args),
    getWithdrawalCountInWindow: (...args) => getWithdrawalCountInWindow(deps, ...args),
    getWithdrawalCountsInWindow: (...args) => getWithdrawalCountsInWindow(deps, ...args),
    findByProviderRef: (...args) => findProviderTransaction(deps, ...args),
    findOwnProviderTransaction: (...args) => findOwnProviderTransaction(deps, ...args),
    getBalance: (...args) => readBalance(deps, ...args),
    isFirstDeposit: (...args) => isFirstDeposit(deps, ...args),
    hasQualifyingDeposit: (...args) => hasQualifyingDeposit(deps, ...args),
    getLifetimeWithdrawals: (...args) => getLifetimeWithdrawals(deps, ...args),
    getLastDeposit: (...args) => getLastDeposit(deps, ...args),
    getLastDepositAts: (...args) => getLastDepositAts(deps, ...args),
    getTurnoverSince: (...args) => getTurnoverSince(deps, ...args),
    getWithdrawalRequestsSince: (...args) => getWithdrawalRequestsSince(deps, ...args),
  };
}
