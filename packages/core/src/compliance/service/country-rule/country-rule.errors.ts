import { makeNotFoundError, makeConflictError } from '@openora/core/server';

export const CountryRuleNotFoundError = makeNotFoundError('CountryRule');

export const CountryRuleVersionConflictError = makeConflictError(
  'CountryRuleVersionConflictError',
  'Country rule has changed. Refresh and try again.',
  { reason: 'stale_version' },
);

export const LicensedJurisdictionBlacklistError = makeConflictError(
  'LicensedJurisdictionBlacklistError',
  'A licensed jurisdiction cannot be blacklisted.',
  { reason: 'licensed_jurisdiction' },
);

export const MirrorTargetNotApprovedError = makeConflictError(
  'MirrorTargetNotApprovedError',
  'This mirror URL is not an approved mirror domain',
  { reason: 'mirror_not_approved' },
);

export const CountryRuleConfirmationRequiredError = makeConflictError(
  'CountryRuleConfirmationRequiredError',
  'Confirmation is required to change a country rule.',
  { reason: 'confirmation_required' },
);

export const COUNTRY_RULE_CONFLICTS = [
  CountryRuleConfirmationRequiredError,
  CountryRuleVersionConflictError,
  LicensedJurisdictionBlacklistError,
  MirrorTargetNotApprovedError,
];
