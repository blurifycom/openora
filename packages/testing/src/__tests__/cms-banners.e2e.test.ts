import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { loadExtensions } from '@openora/core/server';
import {
  BannerConfigurationSchema,
  BannerImageSchema,
  BannerPlacementSummarySchema,
  PublicBannerSchema,
  type BannerLayout,
} from '@openora/core/cms/contract';
import { asAdmin, bootE2e, closeE2e, type E2e, type TestClient } from '../index.js';
import { BANNER_TEST_MEDIA_HOST } from './support/test-banner-media-config-plugin.js';

let e2e: E2e;
let admin: TestClient;

const configurations = '/cms/banner-configurations';
const images = '/cms/banner-images';
const testMedia = `https://${BANNER_TEST_MEDIA_HOST}`;

beforeAll(async () => {
  e2e = await bootE2e({
    plugins: [
      ...(await loadExtensions()),
      {
        id: 'testing-banner-media-config',
        path: fileURLToPath(
          new URL('./support/test-banner-media-config-plugin.ts', import.meta.url),
        ),
      },
    ],
  });
  admin = await asAdmin(e2e.app.app);
});

afterAll(async () => {
  await closeE2e(e2e);
});

async function create(placement: string, layout: BannerLayout) {
  const response = await admin.post(configurations, { placement, layout });
  expect(response.status).toBe(200);
  return BannerConfigurationSchema.parse(await response.json());
}

function imageInput(bannerConfigurationId: string, sortOrder: number, locale = 'default') {
  return {
    bannerConfigurationId,
    sortOrder,
    locale,
    desktopImageUrl: `${testMedia}/${locale}-desktop-${sortOrder}.webp`,
    mobileImageUrl: `${testMedia}/${locale}-mobile-${sortOrder}.webp`,
  };
}

async function saveSlot(input: ReturnType<typeof imageInput>) {
  const response = await admin.put(images, input);
  expect(response.status).toBe(200);
  return BannerImageSchema.parse(await response.json());
}

it('limits distinct slots, reports missing slots and reorders every locale atomically', async () => {
  const placement = `grid-${randomUUID()}`;
  const { id } = await create(placement, 'grid');
  const first = await saveSlot(imageInput(id, 0));
  const tooFew = await admin.post(`${configurations}/${id}/set-default`);
  expect(tooFew.status).toBe(409);
  expect(await tooFew.json()).toMatchObject({ data: { min: 3, max: 3, actual: 1 } });

  const second = await saveSlot(imageInput(id, 1));
  const third = await saveSlot(imageInput(id, 2));
  const override = await saveSlot(imageInput(id, 0, 'de'));
  const tooMany = await admin.put(images, imageInput(id, 3));
  expect(tooMany.status).toBe(400);
  expect(await tooMany.json()).toMatchObject({ data: { reason: 'slotLimit' } });

  const summary = await admin.get(`/cms/banner-placements/${placement}/configurations`);
  expect(await summary.json()).toMatchObject([{ id, imageCount: 4, slotCount: 3 }]);

  const route = `${configurations}/${id}/slot-order`;
  const order = { id, slotImageIds: [second.id, first.id, third.id] };
  const withoutSession = await e2e.app.app.request(route, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(order),
  });
  expect(withoutSession.status).toBe(401);
  expect(
    (await admin.put(route, { id, slotImageIds: [first.id, override.id, third.id] })).status,
  ).toBe(409);

  expect((await admin.put(route, order)).status).toBe(200);
  expect((await admin.put(route, order)).status).toBe(200);
  const updated = await admin.get(`${configurations}/${id}`);
  const result = BannerConfigurationSchema.parse(await updated.json());
  expect(result.images.map(({ id: imageId, sortOrder }) => [imageId, sortOrder])).toEqual(
    expect.arrayContaining([
      [first.id, 1],
      [override.id, 1],
      [second.id, 0],
      [third.id, 2],
    ]),
  );
});

it('rejects default scheduling and extensions and serves the scheduled banner at both boundaries', async () => {
  const placement = `schedule-${randomUUID()}`;
  const fallback = await create(placement, 'single');
  const scheduled = await create(placement, 'grid');
  await saveSlot(imageInput(fallback.id, 0));
  await saveSlot(imageInput(scheduled.id, 0));
  await saveSlot(imageInput(scheduled.id, 1));
  await saveSlot(imageInput(scheduled.id, 2));
  expect((await admin.post(`${configurations}/${fallback.id}/set-default`)).status).toBe(200);

  const now = Date.now();
  const startsAt = new Date(now + 20_000).toISOString();
  const endsAt = new Date(now + 45_000).toISOString();
  const earlier = new Date(now + 30_000).toISOString();
  const later = new Date(now + 55_000).toISOString();
  const schedule = (id: string) => `${configurations}/${id}/schedule`;

  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    vi.setSystemTime(now);
    const defaultSchedule = await admin.post(schedule(fallback.id), {
      id: fallback.id,
      startsAt,
      endsAt,
    });
    expect(defaultSchedule.status).toBe(409);
    expect(await defaultSchedule.json()).toMatchObject({
      data: { reason: 'defaultConfiguration' },
    });
    expect(
      (await admin.post(schedule(scheduled.id), { id: scheduled.id, startsAt, endsAt })).status,
    ).toBe(200);

    const extend = await admin.put(schedule(scheduled.id), { id: scheduled.id, endsAt: later });
    expect(extend.status).toBe(400);
    expect(await extend.json()).toMatchObject({ data: { reason: 'scheduleExtension' } });
    const shorten = await admin.put(schedule(scheduled.id), { id: scheduled.id, endsAt: earlier });
    expect(shorten.status).toBe(200);
    expect(await shorten.json()).toMatchObject({ endsAt: earlier });

    const publicLayout = async () => {
      const response = await e2e.app.app.request(`/cms/banners/${placement}`);
      return PublicBannerSchema.parse(await response.json()).layout;
    };
    expect(await publicLayout()).toBe('single');
    vi.setSystemTime(new Date(startsAt));
    expect(await publicLayout()).toBe('grid');
    const listing = await admin.get('/cms/banner-placements');
    const summaries = BannerPlacementSummarySchema.array().parse(await listing.json());
    expect(summaries.find((row) => row.placement === placement)).toMatchObject({
      defaultConfigurationId: fallback.id,
      scheduledConfiguration: { id: scheduled.id, layout: 'grid', slotCount: 3 },
    });

    vi.setSystemTime(new Date(earlier));
    expect(await publicLayout()).toBe('single');
  } finally {
    vi.useRealTimers();
  }
});
