import { createDomainError } from '@openora/core/server';

export const LobbyCategoryNotFoundError = createDomainError(
  { name: 'LobbyCategoryNotFoundError', code: 'NOT_FOUND' },
  (slug: string) => `Lobby category not found: ${slug}`,
);
