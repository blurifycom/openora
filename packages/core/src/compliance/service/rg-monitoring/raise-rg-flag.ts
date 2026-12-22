import { sql } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import type { RgFlagDetail } from '../../contract/index.js';
import { rgFlag } from '../../schema/index.js';
import type { RgMonitorDeps } from './deps.js';

export async function raiseRgFlag(
  deps: RgMonitorDeps,
  {
    userId,
    flagType,
    limitType,
    detail,
  }: {
    userId: User['id'];
    flagType: (typeof rgFlag.$inferSelect)['flagType'];
    limitType: string | null;
    detail: RgFlagDetail;
  },
): Promise<void> {
  await deps.drizzle.db.execute(sql`
      insert into ${rgFlag} (user_id, flag_type, limit_type, detail)
      values (${userId}, ${flagType}, ${limitType}, ${JSON.stringify(detail)}::jsonb)
      on conflict (user_id, flag_type, coalesce(limit_type, '')) where status = 'active'
      do update set detail = excluded.detail
    `);
}
