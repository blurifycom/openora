import type { PaymentWebhookEvent, Player, User } from '@openora/core/contracts';
import type { WalletDepositAddress } from '../../schema/index.js';

export type DepositAsset = {
  network: string;
  minDeposit: string;
  depositEnabled: boolean;
};

export type DepositEvent = Extract<PaymentWebhookEvent, { kind: 'deposit' }>;

export type DepositStatusEvent = Extract<PaymentWebhookEvent, { kind: 'deposit_status' }>;

export type DepositAddressTarget = Pick<DepositEvent, 'address' | 'network' | 'tag'> &
  Partial<Pick<DepositEvent, 'currency'>>;

export type DepositOutcome = {
  event: Pick<DepositEvent, 'externalId' | 'amount' | 'currency'>;
  network: string | null;
  depositAddress: WalletDepositAddress;
  playerId: Player['id'] | null;
  detail: Record<string, string | null>;
};

export type HandDeposit = {
  userId: User['id'];
  adminId: User['id'];
  amount: string;
  currency: string;
  network: string | null;
  providerName: string;
  providerRefId: string | null;
  address: string | null;
  tag: string | null;
  txHash: string | null;
};

export type DepositAddressResult = {
  address: string;
  currency: string;
  network?: string;
  tag?: string;
};
