import type { BannerImageRow } from '../../schema/index.js';

export function toBannerImage({ updatedAt: _updatedAt, ...rest }: BannerImageRow) {
  return { ...rest, createdAt: rest.createdAt.toISOString() };
}
