import { inArray, asc, count } from 'drizzle-orm';
import { pageToOffset } from '@openora/core/server';
import type { ListProviderGeoRulesInput } from '../../contract/index.js';
import { providerGeoRule } from '../../schema/index.js';
import { serializeGeoRule } from '../game-geo/serialize-geo-rule.js';
import type { GeoDeps } from '../shared/geo-deps.js';

export async function listProviderGeoRules(
  deps: GeoDeps,
  { providerIds, page, limit }: ListProviderGeoRulesInput,
) {
  const where = providerIds ? inArray(providerGeoRule.providerId, providerIds) : undefined;
  const db = deps.drizzle.db;
  const [rows, [{ n }]] = await Promise.all([
    db
      .select()
      .from(providerGeoRule)
      .where(where)
      .orderBy(asc(providerGeoRule.providerId), asc(providerGeoRule.countryCode))
      .limit(limit)
      .offset(pageToOffset(page, limit)),
    db.select({ n: count() }).from(providerGeoRule).where(where),
  ]);
  return { items: rows.map(serializeGeoRule), total: Number(n), page, limit };
}
