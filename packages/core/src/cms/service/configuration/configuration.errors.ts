import { createDomainError, makeNotFoundError, makeConflictError } from '@openora/core/server';
import type { BannerLayout } from '../../contract/index.js';
import type { ImageCountBounds } from './configuration.types.js';

export const BannerConfigurationNotFoundError = makeNotFoundError(
  'BannerConfiguration',
  'NOT_FOUND',
);

export const BannerConfigurationIsDefaultError = makeConflictError(
  { name: 'BannerConfigurationIsDefaultError', code: 'CONFLICT' },
  'This configuration is currently the placement default - set a different default or unset it before deleting',
);

export const BannerConfigurationImageCountError = createDomainError<
  [layout: BannerLayout, bounds: ImageCountBounds, actual: number],
  { min: number; max: number; actual: number }
>(
  { name: 'BannerConfigurationImageCountError', code: 'CONFLICT' },
  (layout, { min, max }, actual) =>
    min === max
      ? `A ${layout} banner configuration needs exactly ${min} slot(s) (has ${actual})`
      : `A ${layout} banner configuration needs ${min}-${max} slots (has ${actual})`,
  (_layout, { min, max }, actual) => ({ min, max, actual }),
);

export const BannerConfigurationHasScheduleError = makeConflictError(
  { name: 'BannerConfigurationHasScheduleError', code: 'CONFLICT' },
  'This configuration has a banner schedule attached - it cannot be deleted or re-scheduled while one exists',
);

export const BannerPlacementHasScheduleError = makeConflictError(
  { name: 'BannerPlacementHasScheduleError', code: 'CONFLICT' },
  'This placement has an active or future banner schedule - its default configuration cannot be unset',
);
