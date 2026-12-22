import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { DRIZZLE, loadExtensions } from '@openora/core/server';
import { user } from '@openora/core/pam/schema/identity';
import { game, gameProvider } from '@openora/core/casino/schema/gaming';
import { featuredSlot, lobbyCategory, lobbyCategoryGame } from '@openora/core/casino/schema/lobby';
import { adminRole, adminRoleAssignment, adminRolePermission } from '@openora/core/iam/schema';
import {
  asAdmin,
  asPlayer,
  bootE2e,
  closeE2e,
  newPlayer,
  readJson,
  type E2e,
  type TestClient,
} from '../index.js';
import {
  REFUSED_LOBBY_HEADING,
  TEST_LOBBY_SECTION_TYPE,
} from './support/test-lobby-section-plugin.js';

let e2e: E2e;
let admin: TestClient;
let viewer: TestClient;
let outsider: TestClient;
let player: TestClient;

const GAME_NAME = 'Lobby Routes Game';
const CATEGORY_SLUG = 'lobby-routes-category';

const db = () => e2e.app.container.get(DRIZZLE).db;
const anonymous = {
  get: (path: string) => e2e.app.app.request(path),
  put: (path: string, body: unknown) =>
    e2e.app.app.request(path, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
};
const heading = (text: string) => ({ type: TEST_LOBBY_SECTION_TYPE, config: { heading: text } });

async function staffWithRead(resource: 'content' | 'game-config') {
  const roleId = randomUUID();
  await db()
    .insert(adminRole)
    .values({ id: roleId, name: `${resource} only ${roleId}`, isSuperAdmin: false });
  await db().insert(adminRolePermission).values({ roleId, resource, level: 'read' });
  const staff = await newPlayer(e2e.app, `lobby-${resource}`);
  await db().update(user).set({ role: 'admin' }).where(eq(user.id, staff.userId));
  await db().insert(adminRoleAssignment).values({ userId: staff.userId, roleId });
  return asPlayer(e2e.app.app, { email: staff.email });
}

async function seedLobby() {
  const [provider] = await db()
    .insert(gameProvider)
    .values({ slug: 'lobby-routes-provider', name: 'Lobby Routes Provider', isActive: true })
    .returning();
  const [playable, hidden] = await db()
    .insert(game)
    .values(
      [true, false].map((isActive) => ({
        name: isActive ? GAME_NAME : `${GAME_NAME} hidden`,
        slug: `lobby-routes-game-${isActive}`,
        providerId: provider!.id,
        aggregator: 'direct',
        isActive,
        reviewStatus: isActive ? ('approved' as const) : ('pending' as const),
      })),
    )
    .returning();
  const [category] = await db()
    .insert(lobbyCategory)
    .values({ name: 'Lobby Routes', slug: CATEGORY_SLUG })
    .returning();
  await db()
    .insert(lobbyCategoryGame)
    .values([playable!, hidden!].map(({ id }) => ({ categoryId: category!.id, gameId: id })));
  await db()
    .insert(featuredSlot)
    .values(
      [playable!, hidden!].map(({ id, name }) => ({ gameId: id, title: name, placement: 'hero' })),
    );
}

async function readAs(response: Response | Promise<Response>, status: number) {
  const res = await response;
  expect(res.status, await res.clone().text()).toBe(status);
  return readJson(res);
}

const currentLayout = async () => readAs(admin.get('/backoffice/lobby/layout'), 200);

beforeAll(async () => {
  e2e = await bootE2e({
    plugins: [
      ...(await loadExtensions()),
      {
        id: 'testing-lobby-section',
        path: fileURLToPath(new URL('./support/test-lobby-section-plugin.ts', import.meta.url)),
      },
    ],
  });
  await seedLobby();
  admin = await asAdmin(e2e.app.app);
  viewer = await staffWithRead('game-config');
  outsider = await staffWithRead('content');
  const { email } = await newPlayer(e2e.app, 'lobby-player');
  player = await asPlayer(e2e.app.app, { email });
}, 180_000);

afterAll(async () => closeE2e(e2e));

describe('public lobby routes', () => {
  it('counts and lists only the playable games of a category', async () => {
    const categories = await readAs(anonymous.get('/lobby/categories'), 200);
    expect(categories).toContainEqual(
      expect.objectContaining({ slug: CATEGORY_SLUG, gameCount: 1 }),
    );

    const category = await readAs(anonymous.get(`/lobby/categories/${CATEGORY_SLUG}`), 200);
    expect(category.games.map((listed: { name: string }) => listed.name)).toEqual([GAME_NAME]);
  });

  it('answers 404 for a category that does not exist', async () => {
    const body = await readAs(anonymous.get('/lobby/categories/no-such-category'), 404);
    expect(body).toMatchObject({ code: 'NOT_FOUND' });
  });

  it('features and finds only playable games', async () => {
    const featured = await readAs(anonymous.get('/lobby/featured'), 200);
    expect(featured.map((slot: { title: string }) => slot.title)).toEqual([GAME_NAME]);

    const found = await readAs(anonymous.get('/lobby/search?q=Lobby%20Routes'), 200);
    expect(found.map((listed: { name: string }) => listed.name)).toEqual([GAME_NAME]);
  });

  it('answers 400 for a search without a query', async () => {
    await readAs(anonymous.get('/lobby/search'), 400);
  });
});

describe('lobby layout', () => {
  it('saves a layout that players then see', async () => {
    const { version } = await currentLayout();
    const saved = await readAs(
      admin.put('/backoffice/lobby/layout', { version, sections: [heading('Welcome')] }),
      200,
    );
    expect(saved).toMatchObject({ version: version + 1, sections: [heading('Welcome')] });
    expect(await currentLayout()).toEqual(saved);

    const resolved = await readAs(anonymous.get('/lobby/layout'), 200);
    expect(JSON.stringify(resolved)).toContain('Welcome');
  });

  it('refuses a stale version and keeps the stored layout', async () => {
    const before = await currentLayout();
    const body = await readAs(
      admin.put('/backoffice/lobby/layout', { version: before.version + 5, sections: [] }),
      409,
    );
    expect(body).toMatchObject({ code: 'CONFLICT' });
    expect(await currentLayout()).toEqual(before);
  });

  it('answers 404 for a section id the layout does not have', async () => {
    const { version } = await currentLayout();
    const body = await readAs(
      admin.put('/backoffice/lobby/layout', {
        version,
        sections: [{ id: randomUUID(), ...heading('Unknown') }],
      }),
      404,
    );
    expect(body).toMatchObject({ code: 'NOT_FOUND' });
  });

  it.each([
    ['an unknown section type', { sections: [{ type: 'no-such-type', config: {} }] }],
    ['a config the section refuses', { sections: [{ ...heading(''), config: { heading: 1 } }] }],
    ['a heading the validator refuses', { sections: [heading(REFUSED_LOBBY_HEADING)] }],
    ['a layout key while keyed layouts are off', { layoutKey: 'vip', sections: [] }],
    ['a body without sections', {}],
  ])('answers 400 for %s', async (_case, body) => {
    const { version } = await currentLayout();
    await readAs(admin.put('/backoffice/lobby/layout', { version, ...body }), 400);
    expect((await currentLayout()).version).toBe(version);
  });

  it('asks for a session', async () => {
    await readAs(anonymous.get('/backoffice/lobby/layout'), 401);
    await readAs(anonymous.put('/backoffice/lobby/layout', { version: 0, sections: [] }), 401);
  });

  it('refuses a player and staff without the permission', async () => {
    const { version } = await currentLayout();
    for (const client of [player, outsider]) {
      await readAs(client.get('/backoffice/lobby/layout'), 403);
      await readAs(client.put('/backoffice/lobby/layout', { version, sections: [] }), 403);
    }
    await readAs(viewer.get('/backoffice/lobby/layout'), 200);
    await readAs(viewer.put('/backoffice/lobby/layout', { version, sections: [] }), 403);
    expect((await currentLayout()).version).toBe(version);
  });
});
