export { type WalletDeps } from './service/shared/deps.js';
export {
  WalletNotFoundError,
  InsufficientBalanceError,
  UnsupportedNetworkError,
} from './service/shared/shared.errors.js';
export { createWalletRouter, walletBalanceChannel } from './router/index.js';
export { default } from './plugin.js';
export { createMoneyReporting } from './service/reporting/create-money-reporting.js';
