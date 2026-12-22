import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import * as z from 'zod';
import { PageSchema } from '@openora/core/cms/contract';
import { asAdmin, bootE2e, closeE2e, newStaff, type E2e, type TestClient } from '../index.js';

let e2e: E2e;
let admin: TestClient;

const pages = '/cms/pages';

beforeAll(async () => {
  e2e = await bootE2e();
  admin = await asAdmin(e2e.app.app);
}, 120_000);

afterAll(() => closeE2e(e2e));

const PageListSchema = z.array(PageSchema.omit({ content: true }));

const newPage = () => ({ slug: `page-${randomUUID()}`, title: 'Terms', content: { body: 'v1' } });

const newPublishedPage = () => ({ ...newPage(), publishedAt: new Date().toISOString() });

async function createPage(input: ReturnType<typeof newPage> & { publishedAt?: string }) {
  const response = await admin.post(pages, input);
  expect(response.status).toBe(200);
  return PageSchema.parse(await response.json());
}

const readBySlug = (slug: string) => e2e.app.app.request(`${pages}/${slug}`);

const listedIds = async () =>
  PageListSchema.parse(await (await e2e.app.app.request(pages)).json()).map(({ id }) => id);

it('creates a draft, publishes it, serves it by slug, updates it and deletes it', async () => {
  const input = newPage();
  const created = await createPage(input);
  expect(created).toMatchObject({ ...input, publishedAt: null });
  expect((await readBySlug(input.slug)).status).toBe(404);
  expect(await listedIds()).not.toContain(created.id);

  const publishedAt = new Date().toISOString();
  const published = await admin.put(`${pages}/${created.id}`, { id: created.id, publishedAt });
  expect(published.status).toBe(200);
  expect(PageSchema.parse(await published.json())).toEqual({ ...created, publishedAt });
  expect(PageSchema.parse(await (await readBySlug(input.slug)).json())).toEqual({
    ...created,
    publishedAt,
  });
  expect(await listedIds()).toContain(created.id);

  const renamed = await admin.put(`${pages}/${created.id}`, { id: created.id, title: 'Terms v2' });
  expect(renamed.status).toBe(200);
  expect(await (await readBySlug(input.slug)).json()).toMatchObject({ title: 'Terms v2' });

  const deleted = await admin.del(`${pages}/${created.id}`);
  expect(deleted.status).toBe(200);
  expect(await deleted.json()).toEqual({ success: true });
  expect((await readBySlug(input.slug)).status).toBe(404);
  expect(await listedIds()).not.toContain(created.id);
});

it('refuses page writes without a session or the content grant and leaves the page intact', async () => {
  const existing = await createPage(newPublishedPage());
  const outsider = await newStaff(e2e.app, 'cms-pages-outsider', 'finance-accounting');
  const route = `${pages}/${existing.id}`;
  const change = { id: existing.id, title: 'Hijacked' };
  const anonymous = (path: string, method: string, body?: object) =>
    e2e.app.app.request(path, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body && { body: JSON.stringify(body) }),
    });

  expect((await anonymous(pages, 'POST', newPage())).status).toBe(401);
  expect((await anonymous(route, 'PUT', change)).status).toBe(401);
  expect((await anonymous(route, 'DELETE')).status).toBe(401);

  const refused = newPublishedPage();
  expect((await outsider.client.post(pages, refused)).status).toBe(403);
  expect((await outsider.client.put(route, change)).status).toBe(403);
  expect((await outsider.client.del(route)).status).toBe(403);

  expect((await readBySlug(refused.slug)).status).toBe(404);
  expect(await (await readBySlug(existing.slug)).json()).toEqual(existing);
});

it('answers 404 for an unknown page', async () => {
  const id = randomUUID();
  expect((await readBySlug(`missing-${id}`)).status).toBe(404);
  expect((await admin.put(`${pages}/${id}`, { id, title: 'Nothing' })).status).toBe(404);
  expect((await admin.del(`${pages}/${id}`)).status).toBe(404);
});
