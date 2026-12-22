import { sql } from 'drizzle-orm';
import { createCell } from '@openora/core/contracts';
import type { DrizzleService } from '@openora/core/server';
import { sportsbookBet } from '@openora/core/sportsbook/schema/betting';

export function sportsbookLedgerProbe(drizzle: DrizzleService): () => Promise<boolean> {
  const found = createCell(false);
  return async () => {
    if (found.get()) {
      return true;
    }
    const db = drizzle.db;
    const table = await db.execute<{ found: boolean }>(
      sql`select to_regclass('sportsbook_bet') is not null as found`,
    );
    if (table.rows[0]?.found !== true) {
      return false;
    }
    const bets = await db.execute<{ found: boolean }>(
      sql`select exists (select 1 from ${sportsbookBet}) as found`,
    );
    found.set(bets.rows[0]?.found === true);
    return found.get();
  };
}
