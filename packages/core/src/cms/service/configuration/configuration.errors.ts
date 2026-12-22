import { makeNotFoundError, makeConflictError } from '@openora/core/server';
import type { BannerLayout } from '../../contract/index.js';
import type { ImageCountBounds } from './configuration.types.js';

export const BannerConfigurationNotFoundError = makeNotFoundError('BannerConfiguration');

export const BannerConfigurationIsDefaultError = makeConflictError(
  'BannerConfigurationIsDefaultError',
  'This configuration is currently the placement default - set a different default or unset it before deleting',
);

export class BannerConfigurationImageCountError extends Error {
  readonly data: { min: number; max: number; actual: number };

  constructor(layout: BannerLayout, { min, max }: ImageCountBounds, actual: number) {
    super(
      min === max
        ? `A ${layout} banner configuration needs exactly ${min} slot(s) (has ${actual})`
        : `A ${layout} banner configuration needs ${min}-${max} slots (has ${actual})`,
    );
    this.name = 'BannerConfigurationImageCountError';
    this.data = { min, max, actual };
  }
}

export const BannerConfigurationHasScheduleError = makeConflictError(
  'BannerConfigurationHasScheduleError',
  'This configuration has a banner schedule attached - it cannot be deleted or re-scheduled while one exists',
);

export const BannerPlacementHasScheduleError = makeConflictError(
  'BannerPlacementHasScheduleError',
  'This placement has an active or future banner schedule - its default configuration cannot be unset',
);
