import { eq } from 'drizzle-orm';
import type { User, ClientMeta } from '@openora/core/contracts';
import { findOneOrThrow } from '@openora/core/server';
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

export async function upsertCountryRule(
  deps: GeoDeps,
  input: UpsertCountryRuleInput,
  actorId: User['id'],
  meta?: ClientMeta,
) {
  return deps.drizzle.db.transaction(async (tx) => {
    if (input.blacklisted && deps.igaming?.jurisdictions.includes(input.countryCode)) {
      throw new LicensedJurisdictionBlacklistError();
    }

    const [inserted] = await tx
      .insert(countryRule)
      .values({ countryCode: input.countryCode, action: 'allow' })
      .onConflictDoNothing()
      .returning();
    const before =
      inserted ??
      findOneOrThrow(
        await tx
          .select()
          .from(countryRule)
          .where(eq(countryRule.countryCode, input.countryCode))
          .for('update'),
        new CountryRuleNotFoundError(input.countryCode),
      );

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
    const nextTarget = mirrorTargetOf(next);
    if (
      nextTarget !== null &&
      deps.mirrorTargetPolicy &&
      !(await deps.mirrorTargetPolicy.isApprovedTarget(tx, nextTarget))
    ) {
      throw new MirrorTargetNotApprovedError();
    }
    if (!hasCountryRuleChanges(before, next)) {
      if (inserted) {
        const row = findOneOrThrow(
          await tx
            .update(countryRule)
            .set({ updatedAt: new Date(), updatedBy: actorId })
            .where(eq(countryRule.id, before.id))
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
          after: {
            blacklisted: false,
            redirectIp: false,
            mirrorUrl: null,
            kycRequired: true,
          },
          ...meta,
        });
        return countryRuleView(deps, row);
      }
      return countryRuleView(deps, before);
    }

    const row = findOneOrThrow(
      await tx
        .update(countryRule)
        .set({
          action: input.blacklisted ? 'block' : 'allow',
          redirectIp: input.redirectIp,
          mirrorUrl: next.mirrorUrl,
          kycRequired: input.kycRequired,
          updatedAt: new Date(),
          updatedBy: actorId,
        })
        .where(eq(countryRule.id, before.id))
        .returning(),
      new CountryRuleNotFoundError(input.countryCode),
    );

    for (const field of COUNTRY_RULE_FIELDS) {
      if (countryRuleFieldValue(before, field) === countryRuleFieldValue(row, field)) {
        continue;
      }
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

    return countryRuleView(deps, row);
  });
}
