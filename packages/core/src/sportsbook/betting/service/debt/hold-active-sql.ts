import { sql } from 'drizzle-orm';
import { sportsbookPlayerDebt } from '../../schema/index.js';

export const holdActiveSql = sql<boolean>`exists (
  select 1 from ${sportsbookPlayerDebt} as other
  where other.user_id = ${sportsbookPlayerDebt}.user_id and other.outstanding > 0
)`;
