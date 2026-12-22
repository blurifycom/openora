import type { AdminCaller } from '@openora/core/server';

export const actorFields = ({ userId, ip, userAgent }: AdminCaller) => ({
  actorId: userId,
  ip,
  userAgent,
});
