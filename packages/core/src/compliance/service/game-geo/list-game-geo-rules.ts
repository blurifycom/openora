import { inArray, asc, count } from 'drizzle-orm';
import { pageToOffset } from '@openora/core/server';
import type { ListGameGeoRulesInput } from '../../contract/index.js';
import { gameGeoRule } from '../../schema/index.js';
import type { GeoDeps } from '../shared/geo-deps.js';
import { serializeGeoRule } from './serialize-geo-rule.js';

export async function listGameGeoRules(
  deps: GeoDeps,
  { gameIds, page, limit }: ListGameGeoRulesInput,
) {
  const where = gameIds ? inArray(gameGeoRule.gameId, gameIds) : undefined;
  const db = deps.drizzle.db;
  const [rows, [{ n }]] = await Promise.all([
    db
      .select()
      .from(gameGeoRule)
      .where(where)
      .orderBy(asc(gameGeoRule.gameId), asc(gameGeoRule.countryCode))
      .limit(limit)
      .offset(pageToOffset(page, limit)),
    db.select({ n: count() }).from(gameGeoRule).where(where),
  ]);
  return { items: rows.map(serializeGeoRule), total: Number(n), page, limit };
}
