import { optionalPort, type CoreTokenCatalog, type TypedContainer } from '@openora/core/server';
import { PLATFORM_CONFIG } from '@openora/core/contracts';

export function allowedThumbnailHosts(c: TypedContainer<CoreTokenCatalog>) {
  return optionalPort(c, PLATFORM_CONFIG)?.gaming.allowedThumbnailHosts ?? [];
}
