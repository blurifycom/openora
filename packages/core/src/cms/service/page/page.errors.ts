import { makeNotFoundError } from '@openora/core/server';

export const PageNotFoundError = makeNotFoundError('Page', 'NOT_FOUND');
