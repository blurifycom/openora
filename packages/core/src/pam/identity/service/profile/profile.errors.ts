import { createDomainError } from '@openora/core/server';

export const AvatarHostNotAllowedError = createDomainError<[]>(
  'AvatarHostNotAllowedError',
  () => 'Avatar URL is not on an allowed host or URL prefix',
  { reason: 'avatar_host_not_allowed' },
);
