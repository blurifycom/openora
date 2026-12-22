import type { User } from '@openora/core/contracts';

export const kycStatusChannel = (userId: User['id']) => `compliance:kyc-status:${userId}`;
