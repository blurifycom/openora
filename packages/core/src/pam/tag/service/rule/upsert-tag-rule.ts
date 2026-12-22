import { eq, asc } from 'drizzle-orm';
import type { TagKey, UpsertTagRuleInput, User, ClientMeta } from '@openora/core/contracts';
import { findOneOrThrow } from '@openora/core/server';
import { tagRule, tag } from '../../schema/index.js';
import type { TagRuleDeps } from '../shared/deps.js';
import { toTagRule } from '../shared/shared.mappers.js';
import { TagRuleNotFoundError } from './rule.errors.js';

export async function listTagRules(deps: TagRuleDeps) {
  const rows = await deps.drizzle.db
    .select({
      id: tagRule.id,
      tagId: tagRule.tagId,
      isEnabled: tagRule.isEnabled,
      threshold: tagRule.threshold,
      thresholdDays: tagRule.thresholdDays,
      thresholdCount: tagRule.thresholdCount,
      createdAt: tagRule.createdAt,
      updatedAt: tagRule.updatedAt,
      tagKey: tag.key,
    })
    .from(tagRule)
    .innerJoin(tag, eq(tagRule.tagId, tag.id))
    .orderBy(asc(tag.key));
  return rows.map(toTagRule);
}

export async function getTagRule(deps: TagRuleDeps, tagKey: TagKey) {
  const results = await deps.drizzle.db
    .select({
      id: tagRule.id,
      tagId: tagRule.tagId,
      isEnabled: tagRule.isEnabled,
      threshold: tagRule.threshold,
      thresholdDays: tagRule.thresholdDays,
      thresholdCount: tagRule.thresholdCount,
      createdAt: tagRule.createdAt,
      updatedAt: tagRule.updatedAt,
      tagKey: tag.key,
    })
    .from(tagRule)
    .innerJoin(tag, eq(tagRule.tagId, tag.id))
    .where(eq(tag.key, tagKey))
    .limit(1);
  return toTagRule(findOneOrThrow(results, new TagRuleNotFoundError(tagKey)));
}

export async function upsertTagRule(
  deps: TagRuleDeps,
  input: UpsertTagRuleInput,
  actorId: User['id'],
  meta?: ClientMeta,
) {
  const tagRow = findOneOrThrow(
    await deps.drizzle.db
      .select({ id: tag.id })
      .from(tag)
      .where(eq(tag.key, input.tagKey))
      .limit(1),
    new TagRuleNotFoundError(input.tagKey),
  );

  const values = {
    tagId: tagRow.id,
    isEnabled: input.isEnabled,
    threshold: input.threshold,
    thresholdDays: input.thresholdDays,
    thresholdCount: input.thresholdCount,
  };
  const { tagId: _id, ...updateValues } = values;
  const row = findOneOrThrow(
    await deps.drizzle.db
      .insert(tagRule)
      .values(values)
      .onConflictDoUpdate({ target: tagRule.tagId, set: updateValues })
      .returning(),
    new TagRuleNotFoundError(input.tagKey),
  );
  const result = toTagRule({ ...row, tagKey: input.tagKey });
  void deps.events.emit('tag.rule.upserted', {
    tagKey: input.tagKey,
    actorId,
    after: result,
    ip: meta?.ip ?? null,
    userAgent: meta?.userAgent ?? null,
  });
  return result;
}
