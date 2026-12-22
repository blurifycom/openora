import { makeNotFoundError, makeConflictError, createDomainError } from '@openora/core/server';

export const GameProviderNotFoundError = makeNotFoundError('GameProvider');

export const GameProviderSlugTakenError = makeConflictError(
  'GameProviderSlugTakenError',
  'A provider with this slug already exists',
);

export const GameProviderVendorIdTakenError = makeConflictError(
  'GameProviderVendorIdTakenError',
  'A provider with this vendor ID already exists for the aggregator',
);

export const GameProviderLogoHostNotAllowedError = createDomainError<[host: string]>(
  'GameProviderLogoHostNotAllowedError',
  (host) => `Custom logo URL rejected: host not allowed: ${host}`,
);

export const GameProviderMappingInUseError = createDomainError<
  [providerId: string, aggregator: string]
>(
  'GameProviderMappingInUseError',
  (providerId, aggregator) =>
    `Provider ${providerId} still has games on aggregator ${aggregator}; move them before removing the mapping`,
);
