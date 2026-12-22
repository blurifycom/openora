import { makeNotFoundError } from '@openora/core/server';

export const StreakConfigNotSetError = makeNotFoundError('StreakConfig', 'NOT_FOUND');

export const StreakMilestoneNotClaimableError = makeNotFoundError('StreakMilestone', 'NOT_FOUND');
