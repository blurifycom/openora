import { sql, or, isNull, gt } from 'drizzle-orm';
import { AUTO_LOGOUT_MINUTES, ADMIN_IDLE_MINUTES } from '@openora/core/contracts';
import { user, session } from '../../schema/index.js';

function idleWindowMinutesCase() {
  return sql.join(
    [
      sql`CASE WHEN ${user.role} = 'player' THEN CASE ${user.autoLogoutDuration}`,
      ...Object.entries(AUTO_LOGOUT_MINUTES).map(
        ([duration, minutes]) => sql`WHEN ${duration} THEN ${minutes}`,
      ),
      sql`END ELSE ${ADMIN_IDLE_MINUTES} END`,
    ],
    sql` `,
  );
}

export function notIdledOut() {
  return or(
    isNull(session.lastSeenAt),
    gt(session.lastSeenAt, sql`now() - make_interval(mins => (${idleWindowMinutesCase()})::int)`),
  );
}
