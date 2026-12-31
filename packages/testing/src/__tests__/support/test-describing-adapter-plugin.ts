import { randomUUID } from 'node:crypto';
import type { CoreTokenCatalog, Plugin } from '@openora/core/server';
import {
  DEFAULT_PAYMENT_PROVIDER,
  PAYMENT_ADAPTER,
  PAYMENT_PROVIDERS,
  PAYMENT_WEBHOOK_VERIFIER,
  type PaymentAdapter,
  type PaymentAssetDescription,
} from '@openora/core/contracts';
import { globalStore } from './global-store.js';
import { parseTestWebhook } from './payment-webhook-event.js';

type Describe = () => Promise<PaymentAssetDescription | null>;
type Store = { assets: Map<string, Describe>; described: string[]; whitelisted: string[] };

const STORE = Symbol.for('openora.testing.describing-adapter');
const isStore = (value: unknown): value is Store =>
  typeof value === 'object' && value !== null && 'described' in value;
const store = globalStore(
  STORE,
  isStore,
  (): Store => ({ assets: new Map(), described: [], whitelisted: [] }),
);

export const PLAIN_PROVIDER = 'plain';
export const PLAIN_UNSUPPORTED_NETWORK = 'NOSUPPORT';
export const ADAPTER_PAYOUT_DECIMALS = 2;

export const setProviderAsset = (providerAssetId: string, describe: Describe) =>
  store.assets.set(providerAssetId, describe);
export const describeCallsFor = (providerAssetId: string) =>
  store.described.filter((id) => id === providerAssetId).length;
export const whitelistCallsFor = (address: string) =>
  store.whitelisted.filter((entry) => entry === address).length;

const plainAdapter = {
  async processDeposit() {
    return { externalId: `test-${randomUUID()}`, status: 'completed' };
  },
  async processWithdrawal() {
    return { externalId: `test-${randomUUID()}`, status: 'completed' };
  },
  async issueDepositAddress(userId, currency) {
    return { address: `addr-${userId}-${currency}` };
  },
  withdrawalDecimals() {
    return ADAPTER_PAYOUT_DECIMALS;
  },
  async whitelistWithdrawalAddress({ address }) {
    store.whitelisted.push(address);
    return { providerWalletId: `wl-${randomUUID()}` };
  },
  supportsAsset(_currency, network) {
    return network !== PLAIN_UNSUPPORTED_NETWORK;
  },
  parseWebhook(rawBody) {
    return parseTestWebhook(rawBody);
  },
} satisfies PaymentAdapter;

const describingAdapter = {
  ...plainAdapter,
  async describeAsset(providerAssetId) {
    store.described.push(providerAssetId);
    return (await store.assets.get(providerAssetId)?.()) ?? null;
  },
} satisfies PaymentAdapter;

export default {
  id: 'testing-describing-adapter',
  dependsOn: ['wallet', 'testing-payment-webhook'],
  register(ctx) {
    ctx.provide(PAYMENT_ADAPTER, () => describingAdapter);
    ctx.provide(PAYMENT_PROVIDERS, (c) => ({
      get: (name) => {
        const webhookVerifier = c.get(PAYMENT_WEBHOOK_VERIFIER);
        if (name === PLAIN_PROVIDER) {
          return { adapter: plainAdapter, webhookVerifier };
        }
        return name === DEFAULT_PAYMENT_PROVIDER
          ? { adapter: describingAdapter, webhookVerifier }
          : null;
      },
      names: () => [DEFAULT_PAYMENT_PROVIDER, PLAIN_PROVIDER],
    }));
  },
} satisfies Plugin<CoreTokenCatalog>;
