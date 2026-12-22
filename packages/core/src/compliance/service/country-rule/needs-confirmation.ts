import { countryRule } from '../../schema/index.js';
import { type CountryRuleSettings, mirrorTargetOf, deniesAccess } from './denies-access.js';

export function needsConfirmation(
  before: typeof countryRule.$inferSelect,
  next: CountryRuleSettings,
) {
  const prior = { ...before, blacklisted: before.action === 'block' };
  const nextTarget = mirrorTargetOf(next);
  return (
    prior.blacklisted !== next.blacklisted ||
    (deniesAccess(prior) && !deniesAccess(next)) ||
    (next.blacklisted && nextTarget !== null && nextTarget !== mirrorTargetOf(prior)) ||
    (before.kycRequired && !next.kycRequired)
  );
}
