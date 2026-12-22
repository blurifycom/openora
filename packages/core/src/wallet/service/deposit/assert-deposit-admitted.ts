import { type User, DepositRefusedError } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import type { WalletDeps } from '../shared/deps.js';

export async function assertDepositAdmitted(deps: WalletDeps, userId: User['id']): Promise<void> {
  await assertDepositPlayable(deps, userId);
  await assertDepositPolicyAdmits(deps, userId);
}

export async function assertDepositPlayable(
  deps: WalletDeps,
  userId: User['id'],
  txn?: DrizzleTx,
): Promise<void> {
  const refusal = await playRefusal(deps, userId, txn);
  if (refusal) {
    throw new DepositRefusedError(refusal);
  }
}

async function assertDepositPolicyAdmits(deps: WalletDeps, userId: User['id']): Promise<void> {
  const reason = await deps.depositAdmission?.refusalReason(userId);
  if (typeof reason === 'string') {
    throw new DepositRefusedError(reason);
  }
}

async function playRefusal(
  deps: WalletDeps,
  userId: User['id'],
  txn?: DrizzleTx,
): Promise<string | null> {
  if (!deps.playEligibility) {
    return null;
  }
  if (deps.playEligibility.checkPlay) {
    return deps.playEligibility.checkPlay(userId, txn);
  }
  return (await deps.playEligibility.isRestricted(userId, txn)) ? 'restricted' : null;
}
