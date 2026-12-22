import {
  type PlatformConfig,
  type BonusFundLockCommands,
  resolvePromoConfig,
} from '@openora/core/contracts';

export function requireBonusFundLocks(
  platformConfig: PlatformConfig | undefined,
  locks: BonusFundLockCommands | undefined,
): BonusFundLockCommands | undefined {
  if (!locks && resolvePromoConfig(platformConfig).bonus.withdrawalWhileActive === 'block') {
    throw new Error(
      "promo.bonus.withdrawalWhileActive is 'block' but nothing binds BONUS_FUND_LOCKS: load the bonus module beside the wallet or set the mode to 'forfeit'",
    );
  }
  return locks;
}
