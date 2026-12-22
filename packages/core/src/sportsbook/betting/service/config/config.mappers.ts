import {
  type SportsbookConfig,
  SPORTSBOOK_CONFIG_DEFAULTS,
  SPORTSBOOK_PROMOTIONS_DEFAULTS,
} from '../../contract/index.js';
import type { SportsbookConfigRow } from '../../schema/index.js';

const DEFAULT_SPORTSBOOK_CONFIG: SportsbookConfig = {
  enabled: false,
  suspended: false,
  currencies: [],
  blockedCountries: [],
  ...SPORTSBOOK_CONFIG_DEFAULTS,
  promotions: SPORTSBOOK_PROMOTIONS_DEFAULTS,
  updatedAt: null,
};

export function toConfig(row: SportsbookConfigRow | undefined): SportsbookConfig {
  if (!row) {
    return DEFAULT_SPORTSBOOK_CONFIG;
  }
  return {
    enabled: row.enabled,
    suspended: row.suspended,
    currencies: row.currencies,
    blockedCountries: row.blockedCountries,
    reserveTimeoutSeconds: row.reserveTimeoutSeconds,
    settlementGraceMinutes: row.settlementGraceMinutes,
    sessionTtlMinutes: row.sessionTtlMinutes,
    promotions: row.promotions,
    updatedAt: row.updatedAt.toISOString(),
  };
}
