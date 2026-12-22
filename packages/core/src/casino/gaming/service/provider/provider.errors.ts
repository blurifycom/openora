import { makeNotFoundError, makeConflictError, createDomainError } from '@openora/core/server';

export const GameProviderNotFoundError = makeNotFoundError('GameProvider');

export const GameProviderSlugTakenError = makeConflictError(
  { name: 'GameProviderSlugTakenError', code: 'CONFLICT' },
  'A provider with this slug already exists',
);

export const GameProviderVendorIdTakenError = makeConflictError(
  { name: 'GameProviderVendorIdTakenError', code: 'CONFLICT' },
  'A provider with this vendor ID already exists for the aggregator',
);

export const GameProviderLogoHostNotAllowedError = createDomainError<[host: string]>(
  { name: 'GameProviderLogoHostNotAllowedError', code: 'BAD_REQUEST' },
  (host) => `Custom logo URL rejected: host not allowed: ${host}`,
);

export const GameProviderMappingInUseError = createDomainError<
  [providerId: string, aggregator: string]
>(
  { name: 'GameProviderMappingInUseError', code: 'CONFLICT' },
  (providerId, aggregator) =>
    `Provider ${providerId} still has games on aggregator ${aggregator}; move them before removing the mapping`,
);
