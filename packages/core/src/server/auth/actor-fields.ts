import type { AdminCaller } from './admin-guard.js';

export const actorFields = ({ userId, ip, userAgent }: AdminCaller) => ({
  actorId: userId,
  ip,
  userAgent,
});
