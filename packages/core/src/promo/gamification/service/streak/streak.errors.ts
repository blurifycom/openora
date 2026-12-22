import { makeNotFoundError } from '@openora/core/server';

export const StreakConfigNotSetError = makeNotFoundError('StreakConfig');

export const StreakMilestoneNotClaimableError = makeNotFoundError('StreakMilestone');
