import { makeNotFoundError } from '@openora/core/server';

export const ProviderGeoRuleNotFoundError = makeNotFoundError('ProviderGeoRule');

export const GeoRuleProviderNotFoundError = makeNotFoundError('GameProvider');
