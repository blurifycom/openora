import { createDomainError } from '@openora/core/server';

export const InvalidGrantError = createDomainError(
  'InvalidGrantError',
  () => 'Unknown module or level',
);

export const GrantEscalationError = createDomainError(
  'GrantEscalationError',
  () => 'Cannot grant or assign permissions you do not hold',
);
