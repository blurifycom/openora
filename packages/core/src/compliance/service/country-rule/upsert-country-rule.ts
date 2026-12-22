import { eq } from 'drizzle-orm';
import type { User, ClientMeta } from '@openora/core/contracts';
import { findOneOrThrow, type DrizzleTx } from '@openora/core/server';
import type { UpsertCountryRuleInput } from '../../contract/index.js';
import { countryRule } from '../../schema/index.js';
import type { GeoDeps } from '../shared/geo-deps.js';
import { hasExpectedVersion } from '../shared/has-expected-version.js';
import { countryRuleView } from './country-rule-view.js';
import {
  LicensedJurisdictionBlacklistError,
  CountryRuleNotFoundError,
  CountryRuleVersionConflictError,
  CountryRuleConfirmationRequiredError,
  MirrorTargetNotApprovedError,
} from './country-rule.errors.js';
import { type CountryRuleSettings, mirrorTargetOf } from './denies-access.js';
import {
  hasCountryRuleChanges,
  COUNTRY_RULE_FIELDS,
  countryRuleFieldValue,
} from './has-country-rule-changes.js';
import { needsConfirmation } from './needs-confirmation.js';

type CountryRuleChange = {
  input: UpsertCountryRuleInput;
  actorId: User['id'];
  meta?: ClientMeta;
};

type CountryRuleRow = typeof countryRule.$inferSelect;

export function upsertCountryRule(
  deps: GeoDeps,
  input: UpsertCountryRuleInput,
  actorId: User['id'],
  meta?: ClientMeta,
) {
  return deps.drizzle.db.transaction((tx) => applyCountryRule(deps, tx, { input, actorId, meta }));
}

export async function applyCountryRule(deps: GeoDeps, tx: DrizzleTx, change: CountryRuleChange) {
  const { input } = change;
  if (input.blacklisted && deps.igaming?.jurisdictions.includes(input.countryCode)) {
    throw new LicensedJurisdictionBlacklistError();
  }

  const { before, isNew } = await lockCountryRule(tx, input.countryCode);
  if (!hasExpectedVersion(before.updatedAt, input.expectedUpdatedAt)) {
    throw new CountryRuleVersionConflictError();
  }
  const next: CountryRuleSettings = {
    blacklisted: input.blacklisted,
    redirectIp: input.redirectIp,
    kycRequired: input.kycRequired,
    mirrorUrl: input.mirrorUrl === undefined ? before.mirrorUrl : input.mirrorUrl,
  };
  if (needsConfirmation(before, next) && !input.confirm) {
    throw new CountryRuleConfirmationRequiredError();
  }
  await assertMirrorApproved(deps, tx, next);

  if (hasCountryRuleChanges(before, next)) {
    return countryRuleView(deps, await changeSettings(deps, tx, { ...change, before, next }));
  }
  return countryRuleView(deps, isNew ? await recordCreation(deps, tx, change, before) : before);
}

async function lockCountryRule(tx: DrizzleTx, countryCode: string) {
  const [inserted] = await tx
    .insert(countryRule)
    .values({ countryCode, action: 'allow' })
    .onConflictDoNothing()
    .returning();
  if (inserted) {
    return { before: inserted, isNew: true };
  }
  const before = findOneOrThrow(
    await tx
      .select()
      .from(countryRule)
      .where(eq(countryRule.countryCode, countryCode))
      .for('update'),
    new CountryRuleNotFoundError(countryCode),
  );
  return { before, isNew: false };
}

async function assertMirrorApproved(deps: GeoDeps, tx: DrizzleTx, next: CountryRuleSettings) {
  const target = mirrorTargetOf(next);
  if (
    target !== null &&
    deps.mirrorTargetPolicy &&
    !(await deps.mirrorTargetPolicy.isApprovedTarget(tx, target))
  ) {
    throw new MirrorTargetNotApprovedError();
  }
}

async function recordCreation(
  deps: GeoDeps,
  tx: DrizzleTx,
  { input, actorId, meta }: CountryRuleChange,
  created: CountryRuleRow,
): Promise<CountryRuleRow> {
  const row = findOneOrThrow(
    await tx
      .update(countryRule)
      .set({ updatedAt: new Date(), updatedBy: actorId })
      .where(eq(countryRule.id, created.id))
      .returning(),
    new CountryRuleNotFoundError(input.countryCode),
  );
  await deps.audit.recordInTransaction(tx, {
    actorId,
    actorType: 'admin',
    action: 'compliance.country_rule.created',
    resourceType: 'country-rule',
    resourceId: input.countryCode,
    before: null,
    after: { blacklisted: false, redirectIp: false, mirrorUrl: null, kycRequired: true },
    ...meta,
  });
  return row;
}

async function changeSettings(
  deps: GeoDeps,
  tx: DrizzleTx,
  {
    input,
    actorId,
    meta,
    before,
    next,
  }: CountryRuleChange & { before: CountryRuleRow; next: CountryRuleSettings },
): Promise<CountryRuleRow> {
  const row = findOneOrThrow(
    await tx
      .update(countryRule)
      .set({
        action: next.blacklisted ? 'block' : 'allow',
        redirectIp: next.redirectIp,
        mirrorUrl: next.mirrorUrl,
        kycRequired: next.kycRequired,
        updatedAt: new Date(),
        updatedBy: actorId,
      })
      .where(eq(countryRule.id, before.id))
      .returning(),
    new CountryRuleNotFoundError(input.countryCode),
  );
  const changedFields = COUNTRY_RULE_FIELDS.filter(
    (field) => countryRuleFieldValue(before, field) !== countryRuleFieldValue(row, field),
  );
  for (const field of changedFields) {
    await deps.audit.recordInTransaction(tx, {
      actorId,
      actorType: 'admin',
      action: 'compliance.country_rule.setting_changed',
      resourceType: 'country-rule',
      resourceId: input.countryCode,
      before: { setting: field, value: countryRuleFieldValue(before, field) },
      after: { setting: field, value: countryRuleFieldValue(row, field) },
      ...meta,
    });
  }
  return row;
}
