import { gameGeoRule } from '../../schema/index.js';

export function geoRuleAuditEntry(rule: typeof gameGeoRule.$inferSelect) {
  return {
    ruleId: rule.id,
    gameId: rule.gameId,
    countryCode: rule.countryCode,
    reason: rule.reason,
    source: rule.source,
  };
}
