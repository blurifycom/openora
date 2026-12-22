import type { User } from '@openora/core/contracts';

export const exclusionLockKey = (userId: User['id']) => `rg:exclusion:${userId}`;
