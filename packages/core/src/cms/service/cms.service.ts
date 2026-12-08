import { MINUTE_MS } from '@openora/core/contracts';
import { randomUUID } from 'node:crypto';
import {
  type EventBus,
  type DrizzleTx,
  makeNotFoundError,
  makeConflictError,
  createDomainError,
  DrizzleService,
  findOneOrThrow,
  cached,
  invalidate,
  withAdvisoryXactLock,
} from '@openora/core/server';
import type {
  BannerImageCountBoundsOverrides,
  CacheAdapter,
  ClientMeta,
  User,
  Uuid,
} from '@openora/core/contracts';
import { eq, ne, and, or, asc, desc, isNotNull, inArray, sql, gt, lt, lte } from 'drizzle-orm';
import {
  page as pageTable,
  bannerConfiguration as bannerConfigurationTable,
  bannerImage as bannerImageTable,
  bannerSchedule as bannerScheduleTable,
  type BannerImage as BannerImageRow,
} from '../schema/index.js';
import {
  BANNER_IMAGE_COUNT_BOUNDS,
  DEFAULT_LOCALE,
  type BannerLayout,
  type ReorderBannerSlotsInput,
} from '../contract/index.js';
import { validateBannerImageUrl } from '../moderation/validate-banner-image-url.js';

export const PageNotFoundError = makeNotFoundError('Page');
export const BannerConfigurationNotFoundError = makeNotFoundError('BannerConfiguration');
export const BannerImageNotFoundError = makeNotFoundError('BannerImage');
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
export const BannerSlotLimitError = createDomainError<[max: number]>(
  'BannerSlotLimitError',
  (max) => `This banner configuration allows at most ${max} slots`,
  { reason: 'slotLimit' },
);
export const BannerSlotOrderConflictError = makeConflictError(
  'BannerSlotOrderConflictError',
  'The banner slots have changed. Reload the configuration and try again.',
);
export const DefaultBannerCannotBeScheduledError = makeConflictError(
  'DefaultBannerCannotBeScheduledError',
  'Set a different placement default before scheduling this configuration',
  { reason: 'defaultConfiguration' },
);
export const BannerScheduleExtensionError = createDomainError<[]>(
  'BannerScheduleExtensionError',
  () => 'The new end must not be later than the current schedule end',
  { reason: 'scheduleExtension' },
);
export const BannerImageHostNotAllowedError = createDomainError<[reason: string]>(
  'BannerImageHostNotAllowedError',
  (reason) => `Banner image URL rejected: ${reason}`,
);
export const BannerScheduleNotFoundError = makeNotFoundError('BannerSchedule');
export const BannerConfigurationHasScheduleError = makeConflictError(
  'BannerConfigurationHasScheduleError',
  'This configuration has a banner schedule attached - it cannot be deleted or re-scheduled while one exists',
);
export const BannerPlacementHasScheduleError = makeConflictError(
  'BannerPlacementHasScheduleError',
  'This placement has an active or future banner schedule - its default configuration cannot be unset',
);
export const BannerScheduleInvalidRangeError = createDomainError<[reason: string]>(
  'BannerScheduleInvalidRangeError',
  (reason) => `Invalid banner schedule range: ${reason}`,
);
export const BannerScheduleExpiredError = makeConflictError(
  'BannerScheduleExpiredError',
  'An expired banner schedule cannot be resumed',
);
export type BannerScheduleOverlapData = { startsAt: string; endsAt: string };
export class BannerScheduleOverlapError extends Error {
  readonly data: BannerScheduleOverlapData;

  constructor(startsAt: Date | string, endsAt: Date | string) {
    const startsAtIso = startsAt instanceof Date ? startsAt.toISOString() : startsAt;
    const endsAtIso = endsAt instanceof Date ? endsAt.toISOString() : endsAt;
    super(`This placement already has a schedule for ${startsAtIso} - ${endsAtIso}`);
    this.name = 'BannerScheduleOverlapError';
    this.data = { startsAt: startsAtIso, endsAt: endsAtIso };
  }
}

const CMS_CACHE_TTL_MS = MINUTE_MS;

const pageCacheKey = (slug: string) => `cms:page:${slug}`;
const publicBannerCacheEpochKey = (placement: string) => `cms:banner-placement:${placement}:epoch`;
const publicBannerCacheKey = (
  placement: string,
  epoch: string,
  activeId: Uuid | 'default',
  locale: string,
) => `cms:banner-placement:${placement}:${epoch}:${activeId}:${locale}:v3`;
const bannerConfigurationCreateLockKey = (placement: string) =>
  `cms:banner-configuration-create:${placement}`;
const bannerScheduleLockKey = (placement: string) => `cms:banner-schedule:${placement}`;
const bannerConfigurationMutationLockKey = (bannerConfigurationId: Uuid) =>
  `cms:banner-configuration:${bannerConfigurationId}`;
const bannerImageUrlLockKey = (url: string) => `cms:banner-image-url:${url}`;

function currentPublicBannerCacheEpoch(cache: CacheAdapter | undefined, placement: string) {
  return cached(cache, publicBannerCacheEpochKey(placement), CMS_CACHE_TTL_MS, async () =>
    randomUUID(),
  );
}

async function withBannerImageUrlLocks<T>(
  tx: DrizzleTx,
  urls: readonly string[],
  fn: () => Promise<T>,
) {
  const lockKeys = [...new Set(urls)].sort().map(bannerImageUrlLockKey);
  const locked = lockKeys.reduceRight<() => Promise<T>>(
    (next, key) => () => withAdvisoryXactLock(tx, key, next),
    fn,
  );
  return locked();
}

async function unreferencedBannerImageUrls(tx: DrizzleTx, candidates: string[]) {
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

function toPage(record: {
  id: string;
  slug: string;
  title: string;
  content: unknown;
  publishedAt: Date | null;
  createdAt: Date;
}) {
  return {
    id: record.id,
    slug: record.slug,
    title: record.title,
    content: record.content,
    publishedAt: record.publishedAt ? record.publishedAt.toISOString() : null,
    createdAt: record.createdAt.toISOString(),
  };
}

function toBannerImage({ updatedAt: _updatedAt, ...rest }: BannerImageRow) {
  return { ...rest, createdAt: rest.createdAt.toISOString() };
}

type ImageCountBounds = { min: number; max: number };

function toBannerConfiguration(
  record: {
    id: string;
    placement: string;
    layout: BannerLayout;
    isDefault: boolean;
    createdBy: string;
    createdAt: Date;
  },
  images: ReturnType<typeof toBannerImage>[],
  imageCountBounds: ImageCountBounds,
) {
  return {
    id: record.id,
    placement: record.placement,
    layout: record.layout,
    isDefault: record.isDefault,
    createdBy: record.createdBy,
    createdAt: record.createdAt.toISOString(),
    imageCountBounds,
    images,
  };
}

function toBannerConfigurationSummary(
  record: {
    id: string;
    placement: string;
    layout: BannerLayout;
    isDefault: boolean;
    createdBy: string;
    createdAt: Date;
  },
  counts: { imageCount: number; slotCount: number },
  imageCountBounds: ImageCountBounds,
) {
  return {
    id: record.id,
    placement: record.placement,
    layout: record.layout,
    isDefault: record.isDefault,
    createdBy: record.createdBy,
    createdAt: record.createdAt.toISOString(),
    imageCountBounds,
    ...counts,
  };
}

function toBannerSchedule(record: {
  id: string;
  bannerConfigurationId: Uuid;
  startsAt: Date;
  endsAt: Date;
  createdBy: string;
  createdAt: Date;
}) {
  return {
    id: record.id,
    bannerConfigurationId: record.bannerConfigurationId,
    startsAt: record.startsAt.toISOString(),
    endsAt: record.endsAt.toISOString(),
    createdBy: record.createdBy,
    createdAt: record.createdAt.toISOString(),
  };
}

export class CmsService {
  constructor(
    private readonly drizzle: DrizzleService,
    private readonly events: EventBus,
    private readonly cache?: CacheAdapter,
    private readonly allowedBannerImageHosts: readonly string[] = [],
    private readonly bannerImageCountBounds: BannerImageCountBoundsOverrides = {},
  ) {}

  async listPages() {
    const pages = await this.drizzle.db
      .select({
        id: pageTable.id,
        slug: pageTable.slug,
        title: pageTable.title,
        publishedAt: pageTable.publishedAt,
        createdAt: pageTable.createdAt,
      })
      .from(pageTable)
      .where(isNotNull(pageTable.publishedAt))
      .orderBy(desc(pageTable.createdAt));
    return pages.map((p) => ({
      id: p.id,
      slug: p.slug,
      title: p.title,
      publishedAt: p.publishedAt ? p.publishedAt.toISOString() : null,
      createdAt: p.createdAt.toISOString(),
    }));
  }

  async getPage(slug: string) {
    return cached(this.cache, pageCacheKey(slug), CMS_CACHE_TTL_MS, async () => {
      const record = findOneOrThrow(
        await this.drizzle.db
          .select()
          .from(pageTable)
          .where(and(eq(pageTable.slug, slug), isNotNull(pageTable.publishedAt))),
        new PageNotFoundError(slug),
      );
      return toPage(record);
    });
  }

  async createPage(
    input: {
      slug: string;
      title: string;
      content?: unknown;
      publishedAt?: string;
    },
    actorId: User['id'],
    meta?: ClientMeta,
  ) {
    const record = findOneOrThrow(
      await this.drizzle.db
        .insert(pageTable)
        .values({
          slug: input.slug,
          title: input.title,
          content: (input.content ?? {}) as object,
          publishedAt: input.publishedAt ? new Date(input.publishedAt) : null,
        })
        .returning(),
      new PageNotFoundError(input.slug),
    );
    await invalidate(this.cache, pageCacheKey(input.slug));
    this.events.emit('cms.page.created', {
      pageId: record.id,
      actorId,
      ip: meta?.ip ?? null,
      userAgent: meta?.userAgent ?? null,
    });
    if (record.publishedAt) {
      this.events.emit('cms.page.published', {
        pageId: record.id,
        slug: record.slug,
        ip: meta?.ip ?? null,
        userAgent: meta?.userAgent ?? null,
      });
    }
    return toPage(record);
  }

  async updatePage(
    input: {
      id: string;
      slug?: string;
      title?: string;
      content?: unknown;
      publishedAt?: string | null;
    },
    actorId: User['id'],
    meta?: ClientMeta,
  ) {
    const existing = findOneOrThrow(
      await this.drizzle.db.select().from(pageTable).where(eq(pageTable.id, input.id)),
      new PageNotFoundError(input.id),
    );

    const wasPublished = existing.publishedAt !== null;

    const patch: Partial<typeof pageTable.$inferInsert> = {};
    if (input.slug !== undefined) {
      patch.slug = input.slug;
    }
    if (input.title !== undefined) {
      patch.title = input.title;
    }
    if (input.content !== undefined) {
      patch.content = input.content as object;
    }
    if (input.publishedAt !== undefined) {
      patch.publishedAt = input.publishedAt ? new Date(input.publishedAt) : null;
    }

    const record = findOneOrThrow(
      await this.drizzle.db
        .update(pageTable)
        .set(patch)
        .where(eq(pageTable.id, input.id))
        .returning(),
      new PageNotFoundError(input.id),
    );

    await invalidate(this.cache, [existing.slug, input.slug ?? existing.slug].map(pageCacheKey));

    this.events.emit('cms.page.updated', {
      pageId: record.id,
      actorId,
      ip: meta?.ip ?? null,
      userAgent: meta?.userAgent ?? null,
    });
    const nowPublished = record.publishedAt !== null;
    if (!wasPublished && nowPublished) {
      this.events.emit('cms.page.published', {
        pageId: record.id,
        slug: record.slug,
        ip: meta?.ip ?? null,
        userAgent: meta?.userAgent ?? null,
      });
    }

    return toPage(record);
  }

  async deletePage(id: string, actorId: User['id'], meta?: ClientMeta): Promise<{ success: true }> {
    const existing = findOneOrThrow(
      await this.drizzle.db.select().from(pageTable).where(eq(pageTable.id, id)),
      new PageNotFoundError(id),
    );
    await this.drizzle.db.delete(pageTable).where(eq(pageTable.id, id));
    await invalidate(this.cache, pageCacheKey(existing.slug));
    this.events.emit('cms.page.deleted', {
      pageId: id,
      actorId,
      ip: meta?.ip ?? null,
      userAgent: meta?.userAgent ?? null,
    });
    return { success: true };
  }

  async listPlacements() {
    const now = new Date();
    const [placementRows, defaultRows, scheduledRows] = await Promise.all([
      this.drizzle.db
        .selectDistinct({ placement: bannerConfigurationTable.placement })
        .from(bannerConfigurationTable),
      this.drizzle.db
        .select()
        .from(bannerConfigurationTable)
        .where(eq(bannerConfigurationTable.isDefault, true)),
      this.drizzle.db
        .select({
          id: bannerConfigurationTable.id,
          placement: bannerConfigurationTable.placement,
          layout: bannerConfigurationTable.layout,
          slotCount: sql<number>`count(${bannerImageTable.id})::int`,
        })
        .from(bannerScheduleTable)
        .innerJoin(
          bannerConfigurationTable,
          eq(bannerConfigurationTable.id, bannerScheduleTable.bannerConfigurationId),
        )
        .leftJoin(
          bannerImageTable,
          and(
            eq(bannerImageTable.bannerConfigurationId, bannerConfigurationTable.id),
            eq(bannerImageTable.locale, DEFAULT_LOCALE),
          ),
        )
        .where(and(lte(bannerScheduleTable.startsAt, now), gt(bannerScheduleTable.endsAt, now)))
        .groupBy(
          bannerConfigurationTable.id,
          bannerConfigurationTable.placement,
          bannerConfigurationTable.layout,
        ),
    ]);

    const scheduledByPlacement = new Map(
      scheduledRows.map(({ placement, ...summary }) => [placement, summary]),
    );
    const defaultByPlacement = new Map(defaultRows.map((r) => [r.placement, r]));

    const defaultIds = defaultRows.map((r) => r.id);
    const defaultImages = defaultIds.length
      ? await this.drizzle.db
          .select()
          .from(bannerImageTable)
          .where(inArray(bannerImageTable.bannerConfigurationId, defaultIds))
          .orderBy(asc(bannerImageTable.sortOrder))
      : [];
    const imagesByConfig = new Map<string, typeof defaultImages>();
    for (const image of defaultImages) {
      const list = imagesByConfig.get(image.bannerConfigurationId) ?? [];
      list.push(image);
      imagesByConfig.set(image.bannerConfigurationId, list);
    }

    const nonDefaultPlacements = placementRows
      .map((r) => r.placement)
      .filter((p) => !defaultByPlacement.has(p));
    const latestUpdatedByPlacement = new Map<string, Date>();
    if (nonDefaultPlacements.length > 0) {
      const rows = await this.drizzle.db
        .select({
          placement: bannerConfigurationTable.placement,
          updatedAt: sql<string>`max(${bannerConfigurationTable.updatedAt})`,
        })
        .from(bannerConfigurationTable)
        .where(inArray(bannerConfigurationTable.placement, nonDefaultPlacements))
        .groupBy(bannerConfigurationTable.placement);
      for (const row of rows) {
        latestUpdatedByPlacement.set(row.placement, new Date(row.updatedAt));
      }
    }

    return placementRows.map(({ placement }) => {
      const defaultRow = defaultByPlacement.get(placement);
      const scheduledConfiguration = scheduledByPlacement.get(placement) ?? null;
      if (defaultRow) {
        return {
          placement,
          scheduledConfiguration,
          defaultConfigurationId: defaultRow.id,
          defaultConfiguration: toBannerConfiguration(
            defaultRow,
            (imagesByConfig.get(defaultRow.id) ?? []).map(toBannerImage),
            this.imageCountBounds(defaultRow),
          ),
          updatedAt: defaultRow.updatedAt.toISOString(),
        };
      }
      const updatedAt = latestUpdatedByPlacement.get(placement) ?? new Date(0);
      return {
        placement,
        scheduledConfiguration,
        defaultConfigurationId: null,
        defaultConfiguration: null,
        updatedAt: updatedAt.toISOString(),
      };
    });
  }

  async listConfigurationsByPlacement(placement: string) {
    const configs = await this.drizzle.db
      .select()
      .from(bannerConfigurationTable)
      .where(eq(bannerConfigurationTable.placement, placement))
      .orderBy(desc(bannerConfigurationTable.createdAt));

    const ids = configs.map((c) => c.id);
    const counts = ids.length
      ? await this.drizzle.db
          .select({
            bannerConfigurationId: bannerImageTable.bannerConfigurationId,
            imageCount: sql<number>`count(*)::int`,
            slotCount: sql<number>`count(distinct ${bannerImageTable.sortOrder})::int`,
          })
          .from(bannerImageTable)
          .where(inArray(bannerImageTable.bannerConfigurationId, ids))
          .groupBy(bannerImageTable.bannerConfigurationId)
      : [];
    const countByConfig = new Map(
      counts.map(({ bannerConfigurationId, ...count }) => [bannerConfigurationId, count]),
    );

    return configs.map((record) =>
      toBannerConfigurationSummary(
        record,
        countByConfig.get(record.id) ?? { imageCount: 0, slotCount: 0 },
        this.imageCountBounds(record),
      ),
    );
  }

  async getConfiguration(id: string) {
    const record = findOneOrThrow(
      await this.drizzle.db
        .select()
        .from(bannerConfigurationTable)
        .where(eq(bannerConfigurationTable.id, id)),
      new BannerConfigurationNotFoundError(id),
    );
    const images = await this.drizzle.db
      .select()
      .from(bannerImageTable)
      .where(eq(bannerImageTable.bannerConfigurationId, id))
      .orderBy(asc(bannerImageTable.sortOrder));
    return toBannerConfiguration(record, images.map(toBannerImage), this.imageCountBounds(record));
  }

  async createConfiguration(
    input: { placement: string; layout: BannerLayout; reuseExisting?: boolean },
    actorId: User['id'],
    meta?: ClientMeta,
  ) {
    const { record, images, created } = await this.drizzle.db.transaction((tx) =>
      withAdvisoryXactLock(tx, bannerConfigurationCreateLockKey(input.placement), async () => {
        if (input.reuseExisting) {
          const [existing] = await tx
            .select()
            .from(bannerConfigurationTable)
            .where(eq(bannerConfigurationTable.placement, input.placement))
            .orderBy(
              desc(bannerConfigurationTable.isDefault),
              desc(bannerConfigurationTable.createdAt),
              desc(bannerConfigurationTable.id),
            )
            .limit(1);
          if (existing) {
            const existingImages = await tx
              .select()
              .from(bannerImageTable)
              .where(eq(bannerImageTable.bannerConfigurationId, existing.id))
              .orderBy(asc(bannerImageTable.sortOrder));
            return { record: existing, images: existingImages.map(toBannerImage), created: false };
          }
        }
        const inserted = findOneOrThrow(
          await tx
            .insert(bannerConfigurationTable)
            .values({
              placement: input.placement,
              layout: input.layout,
              isDefault: false,
              createdBy: actorId,
            })
            .returning(),
          new BannerConfigurationNotFoundError(input.placement),
        );
        return { record: inserted, images: [], created: true };
      }),
    );
    if (created) {
      this.events.emit('cms.banner.configuration.created', {
        bannerConfigurationId: record.id,
        actorId,
        ip: meta?.ip ?? null,
        userAgent: meta?.userAgent ?? null,
      });
    }
    return toBannerConfiguration(record, images, this.imageCountBounds(record));
  }

  async deleteConfiguration(
    id: string,
    actorId: User['id'],
    meta?: ClientMeta,
  ): Promise<{ success: true }> {
    const droppedImageUrls = await this.drizzle.db.transaction((tx) =>
      withAdvisoryXactLock(tx, bannerConfigurationMutationLockKey(id), async () => {
        const existing = findOneOrThrow(
          await tx
            .select()
            .from(bannerConfigurationTable)
            .where(eq(bannerConfigurationTable.id, id)),
          new BannerConfigurationNotFoundError(id),
        );
        if (existing.isDefault) {
          throw new BannerConfigurationIsDefaultError();
        }
        const [schedule] = await tx
          .select({ id: bannerScheduleTable.id })
          .from(bannerScheduleTable)
          .where(eq(bannerScheduleTable.bannerConfigurationId, id));
        if (schedule) {
          throw new BannerConfigurationHasScheduleError();
        }
        const images = await tx
          .select({
            desktopImageUrl: bannerImageTable.desktopImageUrl,
            mobileImageUrl: bannerImageTable.mobileImageUrl,
          })
          .from(bannerImageTable)
          .where(eq(bannerImageTable.bannerConfigurationId, id));
        const imageUrls = images.flatMap((image) => [image.desktopImageUrl, image.mobileImageUrl]);
        return withBannerImageUrlLocks(tx, imageUrls, async () => {
          await tx.delete(bannerConfigurationTable).where(eq(bannerConfigurationTable.id, id));
          return unreferencedBannerImageUrls(tx, imageUrls);
        });
      }),
    );
    this.events.emit('cms.banner.configuration.deleted', {
      bannerConfigurationId: id,
      droppedImageUrls,
      actorId,
      ip: meta?.ip ?? null,
      userAgent: meta?.userAgent ?? null,
    });
    return { success: true };
  }

  async setDefaultConfiguration(id: string, actorId: User['id'], meta?: ClientMeta) {
    const placement = await this.drizzle.db.transaction(async (tx) => {
      const initialConfig = findOneOrThrow(
        await tx.select().from(bannerConfigurationTable).where(eq(bannerConfigurationTable.id, id)),
        new BannerConfigurationNotFoundError(id),
      );
      return withAdvisoryXactLock(tx, bannerScheduleLockKey(initialConfig.placement), async () => {
        const config = findOneOrThrow(
          await tx
            .select()
            .from(bannerConfigurationTable)
            .where(eq(bannerConfigurationTable.id, id)),
          new BannerConfigurationNotFoundError(id),
        );
        const [schedule] = await tx
          .select({ id: bannerScheduleTable.id })
          .from(bannerScheduleTable)
          .where(eq(bannerScheduleTable.bannerConfigurationId, id));
        if (schedule) {
          throw new BannerConfigurationHasScheduleError();
        }
        await this.assertBannerConfigurationImageCount(tx, config);

        await tx
          .update(bannerConfigurationTable)
          .set({ isDefault: false })
          .where(
            and(
              eq(bannerConfigurationTable.placement, config.placement),
              eq(bannerConfigurationTable.isDefault, true),
            ),
          );
        await tx
          .update(bannerConfigurationTable)
          .set({ isDefault: true })
          .where(eq(bannerConfigurationTable.id, id));

        return config.placement;
      });
    });

    await invalidate(this.cache, publicBannerCacheEpochKey(placement));
    this.events.emit('cms.banner.configuration.set_default', {
      bannerConfigurationId: id,
      actorId,
      ip: meta?.ip ?? null,
      userAgent: meta?.userAgent ?? null,
    });
    return this.getPlacementSummary(placement);
  }

  async unsetDefaultConfiguration(placement: string, actorId: User['id'], meta?: ClientMeta) {
    const previousBannerConfigurationId = await this.drizzle.db.transaction((tx) =>
      withAdvisoryXactLock(tx, bannerScheduleLockKey(placement), async () => {
        const [schedule] = await tx
          .select({ id: bannerScheduleTable.id })
          .from(bannerScheduleTable)
          .innerJoin(
            bannerConfigurationTable,
            eq(bannerScheduleTable.bannerConfigurationId, bannerConfigurationTable.id),
          )
          .where(
            and(
              eq(bannerConfigurationTable.placement, placement),
              gt(bannerScheduleTable.endsAt, new Date()),
            ),
          )
          .limit(1);
        if (schedule) {
          throw new BannerPlacementHasScheduleError();
        }

        const [current] = await tx
          .select()
          .from(bannerConfigurationTable)
          .where(
            and(
              eq(bannerConfigurationTable.placement, placement),
              eq(bannerConfigurationTable.isDefault, true),
            ),
          );
        if (!current) {
          return null;
        }
        await tx
          .update(bannerConfigurationTable)
          .set({ isDefault: false })
          .where(eq(bannerConfigurationTable.id, current.id));
        return current.id;
      }),
    );

    await invalidate(this.cache, publicBannerCacheEpochKey(placement));
    this.events.emit('cms.banner.configuration.unset_default', {
      placement,
      previousBannerConfigurationId,
      actorId,
      ip: meta?.ip ?? null,
      userAgent: meta?.userAgent ?? null,
    });
    return this.getPlacementSummary(placement);
  }

  async setBannerImage(
    input: {
      bannerConfigurationId: Uuid;
      sortOrder: number;
      locale?: string;
      desktopImageUrl: string;
      mobileImageUrl: string;
      linkUrl?: string | null;
      desktopImageSizeBytes?: number | null;
      mobileImageSizeBytes?: number | null;
    },
    actorId: User['id'],
    meta?: ClientMeta,
  ) {
    for (const url of [input.desktopImageUrl, input.mobileImageUrl]) {
      const result = validateBannerImageUrl(url, this.allowedBannerImageHosts);
      if (!result.ok) {
        throw new BannerImageHostNotAllowedError(result.reason);
      }
    }

    const locale = input.locale ?? DEFAULT_LOCALE;
    const { configuration, record, droppedImageUrls } = await this.drizzle.db.transaction((tx) =>
      withAdvisoryXactLock(
        tx,
        bannerConfigurationMutationLockKey(input.bannerConfigurationId),
        async () => {
          const configuration = findOneOrThrow(
            await tx
              .select()
              .from(bannerConfigurationTable)
              .where(eq(bannerConfigurationTable.id, input.bannerConfigurationId)),
            new BannerConfigurationNotFoundError(input.bannerConfigurationId),
          );

          const positions = await tx
            .selectDistinct({ sortOrder: bannerImageTable.sortOrder })
            .from(bannerImageTable)
            .where(eq(bannerImageTable.bannerConfigurationId, configuration.id));
          const max = this.imageCountBounds(configuration).max;
          if (
            positions.length >= max &&
            !positions.some((slot) => slot.sortOrder === input.sortOrder)
          ) {
            throw new BannerSlotLimitError(max);
          }

          const [replaced] = await tx
            .select({
              desktopImageUrl: bannerImageTable.desktopImageUrl,
              mobileImageUrl: bannerImageTable.mobileImageUrl,
            })
            .from(bannerImageTable)
            .where(
              and(
                eq(bannerImageTable.bannerConfigurationId, input.bannerConfigurationId),
                eq(bannerImageTable.sortOrder, input.sortOrder),
                eq(bannerImageTable.locale, locale),
              ),
            );
          const retained = new Set([input.desktopImageUrl, input.mobileImageUrl]);
          const droppedImageUrlCandidates = replaced
            ? [replaced.desktopImageUrl, replaced.mobileImageUrl].filter(
                (url) => !retained.has(url),
              )
            : [];

          return withBannerImageUrlLocks(
            tx,
            [
              input.desktopImageUrl,
              input.mobileImageUrl,
              ...(replaced ? [replaced.desktopImageUrl, replaced.mobileImageUrl] : []),
            ],
            async () => {
              const fields = {
                desktopImageUrl: input.desktopImageUrl,
                mobileImageUrl: input.mobileImageUrl,
                linkUrl: input.linkUrl ?? null,
                desktopImageSizeBytes: input.desktopImageSizeBytes ?? null,
                mobileImageSizeBytes: input.mobileImageSizeBytes ?? null,
              };
              const record = findOneOrThrow(
                await tx
                  .insert(bannerImageTable)
                  .values({
                    bannerConfigurationId: input.bannerConfigurationId,
                    sortOrder: input.sortOrder,
                    locale,
                    ...fields,
                  })
                  .onConflictDoUpdate({
                    target: [
                      bannerImageTable.bannerConfigurationId,
                      bannerImageTable.sortOrder,
                      bannerImageTable.locale,
                    ],
                    set: fields,
                  })
                  .returning(),
                new BannerConfigurationNotFoundError(input.bannerConfigurationId),
              );

              const droppedImageUrls = await unreferencedBannerImageUrls(
                tx,
                droppedImageUrlCandidates,
              );
              return { configuration, record, droppedImageUrls };
            },
          );
        },
      ),
    );

    if (configuration.isDefault) {
      await invalidate(this.cache, publicBannerCacheEpochKey(configuration.placement));
    }

    this.events.emit('cms.banner.image.set', {
      bannerImageId: record.id,
      bannerConfigurationId: input.bannerConfigurationId,
      droppedImageUrls,
      actorId,
      ip: meta?.ip ?? null,
      userAgent: meta?.userAgent ?? null,
    });
    return toBannerImage(record);
  }

  async deleteBannerImage(
    id: string,
    actorId: User['id'],
    meta?: ClientMeta,
  ): Promise<{ success: true }> {
    const { existing, configuration, droppedImageUrls } = await this.drizzle.db.transaction(
      async (tx) => {
        const initial = findOneOrThrow(
          await tx
            .select({ bannerConfigurationId: bannerImageTable.bannerConfigurationId })
            .from(bannerImageTable)
            .where(eq(bannerImageTable.id, id)),
          new BannerImageNotFoundError(id),
        );

        return withAdvisoryXactLock(
          tx,
          bannerConfigurationMutationLockKey(initial.bannerConfigurationId),
          async () => {
            const existing = findOneOrThrow(
              await tx
                .select({
                  id: bannerImageTable.id,
                  bannerConfigurationId: bannerImageTable.bannerConfigurationId,
                  locale: bannerImageTable.locale,
                  desktopImageUrl: bannerImageTable.desktopImageUrl,
                  mobileImageUrl: bannerImageTable.mobileImageUrl,
                })
                .from(bannerImageTable)
                .where(eq(bannerImageTable.id, id)),
              new BannerImageNotFoundError(id),
            );
            return withBannerImageUrlLocks(
              tx,
              [existing.desktopImageUrl, existing.mobileImageUrl],
              async () => {
                const [deleted] = await tx
                  .delete(bannerImageTable)
                  .where(eq(bannerImageTable.id, id))
                  .returning({
                    id: bannerImageTable.id,
                    bannerConfigurationId: bannerImageTable.bannerConfigurationId,
                    locale: bannerImageTable.locale,
                    desktopImageUrl: bannerImageTable.desktopImageUrl,
                    mobileImageUrl: bannerImageTable.mobileImageUrl,
                  });
                if (!deleted) {
                  throw new BannerImageNotFoundError(id);
                }
                const [configuration] = await tx
                  .select({
                    placement: bannerConfigurationTable.placement,
                    isDefault: bannerConfigurationTable.isDefault,
                  })
                  .from(bannerConfigurationTable)
                  .where(eq(bannerConfigurationTable.id, deleted.bannerConfigurationId));
                const droppedImageUrls = await unreferencedBannerImageUrls(tx, [
                  deleted.desktopImageUrl,
                  deleted.mobileImageUrl,
                ]);
                return { existing: deleted, configuration, droppedImageUrls };
              },
            );
          },
        );
      },
    );
    if (configuration?.isDefault) {
      await invalidate(this.cache, publicBannerCacheEpochKey(configuration.placement));
    }

    this.events.emit('cms.banner.image.deleted', {
      bannerImageId: id,
      bannerConfigurationId: existing.bannerConfigurationId,
      droppedImageUrls,
      actorId,
      ip: meta?.ip ?? null,
      userAgent: meta?.userAgent ?? null,
    });
    return { success: true };
  }

  async reorderBannerSlots(input: ReorderBannerSlotsInput, actorId: User['id'], meta?: ClientMeta) {
    const { id, slotImageIds } = input;
    const outcome = await this.drizzle.db.transaction((tx) =>
      withAdvisoryXactLock(tx, bannerConfigurationMutationLockKey(id), async () => {
        const configuration = findOneOrThrow(
          await tx
            .select()
            .from(bannerConfigurationTable)
            .where(eq(bannerConfigurationTable.id, id)),
          new BannerConfigurationNotFoundError(id),
        );
        const images = await tx
          .select({ id: bannerImageTable.id, sortOrder: bannerImageTable.sortOrder })
          .from(bannerImageTable)
          .where(eq(bannerImageTable.bannerConfigurationId, id))
          .orderBy(asc(bannerImageTable.sortOrder));
        const positions = [...new Set(images.map((image) => image.sortOrder))];
        const positionsById = new Map(images.map((image) => [image.id, image.sortOrder]));
        const requested = slotImageIds.map((imageId) => positionsById.get(imageId));
        if (
          requested.length !== positions.length ||
          requested.includes(undefined) ||
          new Set(requested).size !== requested.length
        ) {
          throw new BannerSlotOrderConflictError();
        }
        const changes = positions.flatMap((next, index) => {
          const previous = requested[index];
          return previous === undefined || previous === next ? [] : [{ previous, next }];
        });
        if (changes.length === 0) {
          return null;
        }
        await tx
          .update(bannerImageTable)
          .set({ sortOrder: sql`-${bannerImageTable.sortOrder} - 1` })
          .where(
            and(
              eq(bannerImageTable.bannerConfigurationId, id),
              inArray(
                bannerImageTable.sortOrder,
                changes.map(({ previous }) => previous),
              ),
            ),
          );
        const sortOrderCases = changes.map(
          ({ previous, next }) => sql`when ${-previous - 1} then ${next}::int`,
        );
        await tx
          .update(bannerImageTable)
          .set({
            sortOrder: sql`case ${bannerImageTable.sortOrder} ${sql.join(sortOrderCases, sql` `)} end`,
          })
          .where(
            and(
              eq(bannerImageTable.bannerConfigurationId, id),
              inArray(
                bannerImageTable.sortOrder,
                changes.map(({ previous }) => -previous - 1),
              ),
            ),
          );

        return { placement: configuration.placement, changes };
      }),
    );
    if (outcome) {
      await invalidate(this.cache, publicBannerCacheEpochKey(outcome.placement));
      this.events.emit('cms.banner.slots.reordered', {
        bannerConfigurationId: id,
        changes: outcome.changes,
        actorId,
        ip: meta?.ip ?? null,
        userAgent: meta?.userAgent ?? null,
      });
    }
    return { success: true as const };
  }

  async getPublicBanner(placement: string, locale = DEFAULT_LOCALE) {
    const epoch = await currentPublicBannerCacheEpoch(this.cache, placement);
    const windows = await cached(
      this.cache,
      `cms:banner-placement:${placement}:${epoch}:windows`,
      CMS_CACHE_TTL_MS,
      async () => {
        const rows = await this.drizzle.db
          .select({
            id: bannerConfigurationTable.id,
            layout: bannerConfigurationTable.layout,
            startsAt: bannerScheduleTable.startsAt,
            endsAt: bannerScheduleTable.endsAt,
          })
          .from(bannerScheduleTable)
          .innerJoin(
            bannerConfigurationTable,
            eq(bannerConfigurationTable.id, bannerScheduleTable.bannerConfigurationId),
          )
          .where(
            and(
              eq(bannerConfigurationTable.placement, placement),
              gt(bannerScheduleTable.endsAt, new Date()),
            ),
          )
          .orderBy(asc(bannerScheduleTable.startsAt));
        return rows.map(({ startsAt, endsAt, ...record }) => ({
          ...record,
          startsAtMs: startsAt.getTime(),
          endsAtMs: endsAt.getTime(),
        }));
      },
    );
    const now = Date.now();
    const scheduled = windows.find(
      ({ startsAtMs, endsAtMs }) => startsAtMs <= now && now < endsAtMs,
    );

    return cached(
      this.cache,
      publicBannerCacheKey(placement, epoch, scheduled?.id ?? 'default', locale),
      CMS_CACHE_TTL_MS,
      async () => {
        const activeConfig =
          scheduled ??
          (
            await this.drizzle.db
              .select({
                id: bannerConfigurationTable.id,
                layout: bannerConfigurationTable.layout,
              })
              .from(bannerConfigurationTable)
              .where(
                and(
                  eq(bannerConfigurationTable.placement, placement),
                  eq(bannerConfigurationTable.isDefault, true),
                ),
              )
          )[0];

        if (!activeConfig) {
          return null;
        }

        const images = await this.drizzle.db
          .select()
          .from(bannerImageTable)
          .where(eq(bannerImageTable.bannerConfigurationId, activeConfig.id))
          .orderBy(asc(bannerImageTable.sortOrder));

        const localeRowBySlot = new Map(
          images.filter((i) => i.locale === locale).map((i) => [i.sortOrder, i]),
        );
        const baseRows = images.filter((i) => i.locale === DEFAULT_LOCALE);

        const slots = baseRows
          .map((base) => {
            const resolved = localeRowBySlot.get(base.sortOrder) ?? base;
            return {
              sortOrder: base.sortOrder,
              desktopImageUrl: resolved.desktopImageUrl,
              mobileImageUrl: resolved.mobileImageUrl,
              linkUrl: resolved.linkUrl,
              desktopImageSizeBytes: resolved.desktopImageSizeBytes,
              mobileImageSizeBytes: resolved.mobileImageSizeBytes,
            };
          })
          .sort((a, b) => a.sortOrder - b.sortOrder);

        return { placement, layout: activeConfig.layout, slots };
      },
    );
  }

  async createBannerSchedule(
    bannerConfigurationId: Uuid,
    input: { startsAt: string; endsAt: string },
    actorId: User['id'],
    meta?: ClientMeta,
  ) {
    const startsAt = new Date(input.startsAt);
    const endsAt = new Date(input.endsAt);

    const { record, placement } = await this.drizzle.db.transaction(async (tx) => {
      const initialConfig = findOneOrThrow(
        await tx
          .select()
          .from(bannerConfigurationTable)
          .where(eq(bannerConfigurationTable.id, bannerConfigurationId)),
        new BannerConfigurationNotFoundError(bannerConfigurationId),
      );
      return withAdvisoryXactLock(tx, bannerScheduleLockKey(initialConfig.placement), async () => {
        const config = findOneOrThrow(
          await tx
            .select()
            .from(bannerConfigurationTable)
            .where(eq(bannerConfigurationTable.id, bannerConfigurationId)),
          new BannerConfigurationNotFoundError(bannerConfigurationId),
        );
        if (config.isDefault) {
          throw new DefaultBannerCannotBeScheduledError();
        }
        const [defaultConfig] = await tx
          .select({ id: bannerConfigurationTable.id })
          .from(bannerConfigurationTable)
          .where(
            and(
              eq(bannerConfigurationTable.placement, config.placement),
              eq(bannerConfigurationTable.isDefault, true),
            ),
          );
        if (!defaultConfig) {
          throw new BannerConfigurationNotFoundError(config.placement);
        }

        const [existingSchedule] = await tx
          .select({ id: bannerScheduleTable.id })
          .from(bannerScheduleTable)
          .where(eq(bannerScheduleTable.bannerConfigurationId, bannerConfigurationId));
        if (existingSchedule) {
          throw new BannerConfigurationHasScheduleError();
        }

        if (endsAt <= startsAt) {
          throw new BannerScheduleInvalidRangeError('endsAt must be after startsAt');
        }
        if (startsAt <= new Date()) {
          throw new BannerScheduleInvalidRangeError('startsAt must be in the future');
        }
        await this.assertBannerConfigurationImageCount(tx, config);
        await this.assertNoScheduleOverlap(tx, config.placement, bannerConfigurationId, {
          startsAt,
          endsAt,
        });

        const inserted = findOneOrThrow(
          await tx
            .insert(bannerScheduleTable)
            .values({ bannerConfigurationId, startsAt, endsAt, createdBy: actorId })
            .returning(),
          new BannerConfigurationNotFoundError(bannerConfigurationId),
        );
        return { record: inserted, placement: config.placement };
      });
    });

    await invalidate(this.cache, publicBannerCacheEpochKey(placement));
    this.events.emit('cms.banner.schedule.created', {
      bannerScheduleId: record.id,
      bannerConfigurationId,
      placement,
      startsAt: record.startsAt.toISOString(),
      endsAt: record.endsAt.toISOString(),
      actorId,
      ip: meta?.ip ?? null,
      userAgent: meta?.userAgent ?? null,
    });
    return toBannerSchedule(record);
  }

  async updateBannerScheduleEnd(
    bannerConfigurationId: Uuid,
    input: { endsAt: string },
    actorId: User['id'],
    meta?: ClientMeta,
  ) {
    const newEndsAt = new Date(input.endsAt);

    const { record, placement, previousEndsAt } = await this.drizzle.db.transaction(async (tx) => {
      const initialConfig = findOneOrThrow(
        await tx
          .select()
          .from(bannerConfigurationTable)
          .where(eq(bannerConfigurationTable.id, bannerConfigurationId)),
        new BannerConfigurationNotFoundError(bannerConfigurationId),
      );
      return withAdvisoryXactLock(tx, bannerScheduleLockKey(initialConfig.placement), async () => {
        const config = findOneOrThrow(
          await tx
            .select()
            .from(bannerConfigurationTable)
            .where(eq(bannerConfigurationTable.id, bannerConfigurationId)),
          new BannerConfigurationNotFoundError(bannerConfigurationId),
        );
        const schedule = findOneOrThrow(
          await tx
            .select()
            .from(bannerScheduleTable)
            .where(eq(bannerScheduleTable.bannerConfigurationId, bannerConfigurationId)),
          new BannerScheduleNotFoundError(bannerConfigurationId),
        );

        if (newEndsAt <= schedule.startsAt) {
          throw new BannerScheduleInvalidRangeError('endsAt must be after startsAt');
        }
        const now = new Date();
        if (schedule.endsAt <= now && newEndsAt > now) {
          throw new BannerScheduleExpiredError();
        }

        if (newEndsAt > schedule.endsAt) {
          throw new BannerScheduleExtensionError();
        }
        await this.assertNoScheduleOverlap(tx, config.placement, bannerConfigurationId, {
          startsAt: schedule.startsAt,
          endsAt: newEndsAt,
        });

        const updated = findOneOrThrow(
          await tx
            .update(bannerScheduleTable)
            .set({ endsAt: newEndsAt })
            .where(eq(bannerScheduleTable.id, schedule.id))
            .returning(),
          new BannerScheduleNotFoundError(bannerConfigurationId),
        );
        return { record: updated, placement: config.placement, previousEndsAt: schedule.endsAt };
      });
    });

    await invalidate(this.cache, publicBannerCacheEpochKey(placement));
    this.events.emit('cms.banner.schedule.updated', {
      bannerScheduleId: record.id,
      bannerConfigurationId,
      placement,
      startsAt: record.startsAt.toISOString(),
      endsAt: record.endsAt.toISOString(),
      before: { endsAt: previousEndsAt.toISOString() },
      actorId,
      ip: meta?.ip ?? null,
      userAgent: meta?.userAgent ?? null,
    });
    return toBannerSchedule(record);
  }

  async listBannerSchedulesByPlacement(placement: string) {
    const rows = await this.drizzle.db
      .select({ schedule: bannerScheduleTable, configuration: bannerConfigurationTable })
      .from(bannerScheduleTable)
      .innerJoin(
        bannerConfigurationTable,
        eq(bannerConfigurationTable.id, bannerScheduleTable.bannerConfigurationId),
      )
      .where(eq(bannerConfigurationTable.placement, placement))
      .orderBy(asc(bannerScheduleTable.startsAt));

    const configIds = rows.map((r) => r.configuration.id);
    const counts = configIds.length
      ? await this.drizzle.db
          .select({
            bannerConfigurationId: bannerImageTable.bannerConfigurationId,
            imageCount: sql<number>`count(*)::int`,
            slotCount: sql<number>`count(distinct ${bannerImageTable.sortOrder})::int`,
          })
          .from(bannerImageTable)
          .where(inArray(bannerImageTable.bannerConfigurationId, configIds))
          .groupBy(bannerImageTable.bannerConfigurationId)
      : [];
    const countByConfig = new Map(
      counts.map(({ bannerConfigurationId, ...count }) => [bannerConfigurationId, count]),
    );

    return rows.map((r) => ({
      ...toBannerSchedule(r.schedule),
      configuration: toBannerConfigurationSummary(
        r.configuration,
        countByConfig.get(r.configuration.id) ?? { imageCount: 0, slotCount: 0 },
        this.imageCountBounds(r.configuration),
      ),
    }));
  }

  private async assertNoScheduleOverlap(
    tx: DrizzleTx,
    placement: string,
    excludeBannerConfigurationId: Uuid,
    range: { startsAt: Date; endsAt: Date },
  ) {
    const [conflict] = await tx
      .select({ startsAt: bannerScheduleTable.startsAt, endsAt: bannerScheduleTable.endsAt })
      .from(bannerScheduleTable)
      .innerJoin(
        bannerConfigurationTable,
        eq(bannerConfigurationTable.id, bannerScheduleTable.bannerConfigurationId),
      )
      .where(
        and(
          eq(bannerConfigurationTable.placement, placement),
          ne(bannerScheduleTable.bannerConfigurationId, excludeBannerConfigurationId),
          gt(bannerScheduleTable.endsAt, range.startsAt),
          lt(bannerScheduleTable.startsAt, range.endsAt),
        ),
      )
      .limit(1);
    if (conflict) {
      throw new BannerScheduleOverlapError(conflict.startsAt, conflict.endsAt);
    }
  }

  private imageCountBounds(configuration: { placement: string; layout: BannerLayout }) {
    return (
      this.bannerImageCountBounds[configuration.placement]?.[configuration.layout] ??
      BANNER_IMAGE_COUNT_BOUNDS[configuration.layout]
    );
  }

  private async assertBannerConfigurationImageCount(
    tx: DrizzleTx,
    configuration: { id: Uuid; placement: string; layout: BannerLayout },
  ) {
    const slotRows = await tx
      .select({ sortOrder: bannerImageTable.sortOrder })
      .from(bannerImageTable)
      .where(
        and(
          eq(bannerImageTable.bannerConfigurationId, configuration.id),
          eq(bannerImageTable.locale, DEFAULT_LOCALE),
        ),
      );
    const slotCount = new Set(slotRows.map((row) => row.sortOrder)).size;
    const bounds = this.imageCountBounds(configuration);
    if (slotCount < bounds.min || slotCount > bounds.max) {
      throw new BannerConfigurationImageCountError(configuration.layout, bounds, slotCount);
    }
  }

  private async getPlacementSummary(placement: string) {
    const [defaultRow] = await this.drizzle.db
      .select()
      .from(bannerConfigurationTable)
      .where(
        and(
          eq(bannerConfigurationTable.placement, placement),
          eq(bannerConfigurationTable.isDefault, true),
        ),
      );

    if (defaultRow) {
      const images = await this.drizzle.db
        .select()
        .from(bannerImageTable)
        .where(eq(bannerImageTable.bannerConfigurationId, defaultRow.id))
        .orderBy(asc(bannerImageTable.sortOrder));
      return {
        placement,
        defaultConfigurationId: defaultRow.id,
        defaultConfiguration: toBannerConfiguration(
          defaultRow,
          images.map(toBannerImage),
          this.imageCountBounds(defaultRow),
        ),
        updatedAt: defaultRow.updatedAt.toISOString(),
      };
    }

    const [latest] = await this.drizzle.db
      .select({ updatedAt: sql<string | null>`max(${bannerConfigurationTable.updatedAt})` })
      .from(bannerConfigurationTable)
      .where(eq(bannerConfigurationTable.placement, placement));

    return {
      placement,
      defaultConfigurationId: null,
      defaultConfiguration: null,
      updatedAt: (latest?.updatedAt ? new Date(latest.updatedAt) : new Date()).toISOString(),
    };
  }
}
