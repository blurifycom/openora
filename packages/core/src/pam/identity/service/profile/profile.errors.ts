import { createDomainError } from '@openora/core/server';

export const AvatarHostNotAllowedError = createDomainError<[]>(
  { name: 'AvatarHostNotAllowedError', code: 'BAD_REQUEST' },
  () => 'Avatar URL is not on an allowed host or URL prefix',
  { reason: 'avatar_host_not_allowed' },
);
