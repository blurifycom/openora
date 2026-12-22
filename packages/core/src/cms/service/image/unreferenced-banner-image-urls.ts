import { or, inArray } from 'drizzle-orm';
import type { DrizzleTx } from '@openora/core/server';
import { bannerImage as bannerImageTable } from '../../schema/index.js';

export async function unreferencedBannerImageUrls(tx: DrizzleTx, candidates: string[]) {
  const uniqueCandidates = [...new Set(candidates)];
  if (uniqueCandidates.length === 0) {
    return [];
  }
  const references = await tx
    .select({
      desktopImageUrl: bannerImageTable.desktopImageUrl,
      mobileImageUrl: bannerImageTable.mobileImageUrl,
    })
    .from(bannerImageTable)
    .where(
      or(
        inArray(bannerImageTable.desktopImageUrl, uniqueCandidates),
        inArray(bannerImageTable.mobileImageUrl, uniqueCandidates),
      ),
    );
  const referencedUrls = new Set(
    references.flatMap((reference) => [reference.desktopImageUrl, reference.mobileImageUrl]),
  );
  return uniqueCandidates.filter((url) => !referencedUrls.has(url));
}
