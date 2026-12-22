import { type DrizzleTx, withAdvisoryXactLocks } from '@openora/core/server';
import type { UpsertGameGeoRulesInput } from '../../contract/index.js';

function gameGeoRuleLockKey(
  gameId: UpsertGameGeoRulesInput['gameId'],
  countryCode: UpsertGameGeoRulesInput['countryCodes'][number],
): string {
  return `game-geo-rule:${gameId}:${countryCode}`;
}

export function gameGeoRuleCountryLockKey(countryCode: string): string {
  return `game-geo-rule-country:${countryCode}`;
}

export function gameGeoRuleSourceLockKey(source: string): string {
  return `game-geo-rule-source:${source}`;
}

export function withGameGeoRuleLocks<T>(
  tx: DrizzleTx,
  gameId: UpsertGameGeoRulesInput['gameId'],
  countryCodes: UpsertGameGeoRulesInput['countryCodes'],
  fn: () => Promise<T>,
): Promise<T> {
  return withAdvisoryXactLocks(
    tx,
    countryCodes.map(gameGeoRuleCountryLockKey),
    () =>
      withAdvisoryXactLocks(
        tx,
        countryCodes.map((countryCode) => gameGeoRuleLockKey(gameId, countryCode)),
        fn,
      ),
    'shared',
  );
}
