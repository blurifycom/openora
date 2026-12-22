import type { Uuid } from '@openora/core/contracts';

export function bonusBalanceChannel(userId: Uuid): string {
  return `promo:balance:${userId}`;
}
