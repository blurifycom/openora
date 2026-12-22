import { randomUUID } from 'node:crypto';
import { call } from '@orpc/server';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { auditOutboxWriter } from '@openora/core/audit/server';
import {
  IDENTITY_READER,
  McpTransportConfigSchema,
  USER_COMMANDS,
  type EmailTemplateData,
  type MailDispatchPort,
} from '@openora/core/contracts';
import { user } from '@openora/core/pam/schema/identity';
import {
  createAdminGuard,
  createContainer,
  DRIZZLE,
  EVENT_BUS,
  createModuleRegistry,
  type CoreTokenCatalog,
  createEventBus,
  createDrizzleOutboxWriter,
  createDrizzleProcessedEventLog,
  createRedisRateLimiter,
  createRedisStreamsBroker,
  type OssContext,
} from '@openora/core/server';
import identityPlugin from '@openora/core/pam/plugins/identity';
import {
  createTestDb,
  createTestRedis,
  type TestDb,
  type TestRedis,
} from '../../testing/real-infra.js';
import { seedUser } from '../../testing/seed-player.js';
import { createIamRouter } from '../router/index.js';
import {
  adminInvitation,
  adminRole,
  adminRoleAssignment,
  adminRolePermission,
} from '../schema/index.js';
import { createDbAdminPermissionResolver } from '../service/permission/db-admin-permission-resolver.js';
import { createMcpTokenDeps } from '../service/mcp-token/mcp-token-deps.js';

let testDb: TestDb;
let redis: TestRedis;

beforeAll(async () => {
  testDb = await createTestDb();
  redis = await createTestRedis();
});

afterAll(async () => {
  await Promise.all([testDb?.drop(), redis?.quit()]);
});

function staffContext(userId: string): OssContext {
  return {
    request: { headers: {} },
    clientMeta: { ip: null, userAgent: null },
    auth: { userId, sessionId: randomUUID() },
  };
}

async function staffWorld(isSuperAdmin: boolean, level?: 'read', database = testDb) {
  const { drizzle } = database;
  const { db } = drizzle;
  const { id } = await seedUser(database, { role: 'admin' });
  const roleId = randomUUID();
  await db.insert(adminRole).values({ id: roleId, name: randomUUID(), isSuperAdmin });
  await db.insert(adminRoleAssignment).values({ userId: id, roleId });
  if (level) {
    await db.insert(adminRolePermission).values({ roleId, resource: 'admin', level });
  }

  const events = createEventBus({
    broker: createRedisStreamsBroker(redis.client, { serviceName: randomUUID() }),
    outbox: createDrizzleOutboxWriter(),
    processedEvents: createDrizzleProcessedEventLog({ db }),
  });
  const rateLimiter = createRedisRateLimiter({ client: redis.client });
  const container = createContainer<CoreTokenCatalog>();
  container.register(DRIZZLE, () => drizzle);
  container.register(EVENT_BUS, () => events);
  vi.stubEnv('WITHDRAWAL_PIN_HMAC_SECRET', randomUUID());
  try {
    identityPlugin.register(createModuleRegistry(container));
  } finally {
    vi.unstubAllEnvs();
  }
  const identityReader = container.get(IDENTITY_READER);
  const invitations = new Map<string, EmailTemplateData['adminInvitation']>();
  const mailDispatch: MailDispatchPort = {
    async toUser() {
      throw new Error('Unexpected user mail');
    },
    async toAddress({ email, template }) {
      if (template.key !== 'adminInvitation') {
        throw new Error('Unexpected address mail');
      }
      invitations.set(email, template.data);
    },
  };
  const mcpTokens = createMcpTokenDeps({
    drizzle,
    audit: auditOutboxWriter(drizzle),
    events,
    rateLimiter,
    reauthentication: {
      async assert() {
        throw new Error('Unexpected MCP reauthentication');
      },
    },
    config: McpTransportConfigSchema.parse({}),
  });
  const service = {
    drizzle,
    events,
    mailDispatch,
    identityReader,
    mcpTokens,
    userCommands: container.get(USER_COMMANDS),
    rateLimiter,
  };
  const guard = createAdminGuard({
    drizzle,
    sessions: undefined,
    permissionResolver: createDbAdminPermissionResolver({ drizzle }),
    events,
  });
  return { db, id, roleId, invitations, router: createIamRouter(service, guard, mcpTokens) };
}

it('lets read-only staff view the catalog and rejects writes and deactivated staff', async () => {
  const { db, id, router } = await staffWorld(false, 'read');
  const context = staffContext(id);
  const name = randomUUID();

  await expect(call(router.listCatalog, undefined, { context })).resolves.toBeDefined();
  await expect(call(router.createRole, { name }, { context })).rejects.toMatchObject({
    code: 'FORBIDDEN',
  });
  expect(await db.select().from(adminRole).where(eq(adminRole.name, name))).toEqual([]);

  await db.update(user).set({ isActive: false }).where(eq(user.id, id));
  await expect(call(router.listCatalog, undefined, { context })).rejects.toMatchObject({
    code: 'FORBIDDEN',
  });
});

it('returns a forbidden error when staff have no read grant', async () => {
  const { id, router } = await staffWorld(false);

  await expect(
    call(router.listCatalog, undefined, { context: staffContext(id) }),
  ).rejects.toMatchObject({
    code: 'FORBIDDEN',
  });
});

it('accepts one of two parallel invitations and refuses to take over an existing email', async () => {
  const { db, id, invitations, roleId, router } = await staffWorld(true);
  const context = staffContext(id);
  const publicContext = {
    request: { headers: {} },
    clientMeta: {
      ip: `2001:db8::${randomUUID().split('-').slice(1, 4).join(':')}`,
      userAgent: null,
    },
  };
  const invite = (email: string) => call(router.inviteAdmin, { email, roleId }, { context });
  const accept = (email: string) => {
    const token = invitations.get(email)?.token;
    if (!token) {
      throw new Error('Missing invitation token');
    }
    return call(
      router.acceptInvitation,
      { token, name: 'Invited staff', password: 'a-test-passphrase' },
      { context: publicContext },
    );
  };
  const email = `${randomUUID()}@test.dev`;
  const invitation = await invite(email);
  expect(invitations.get(email)).toEqual({
    token: expect.any(String),
    expiresAt: expect.any(String),
    email,
  });
  const results = await Promise.allSettled([accept(email), accept(email)]);
  expect(results).toContainEqual({ status: 'fulfilled', value: { success: true, email } });
  expect(results).toContainEqual({
    status: 'rejected',
    reason: expect.objectContaining({ code: 'CONFLICT' }),
  });
  const users = await db.select().from(user).where(eq(user.email, email));
  expect(users).toEqual([expect.objectContaining({ role: 'admin' })]);
  expect(
    await db.select().from(adminInvitation).where(eq(adminInvitation.id, invitation.id)),
  ).toEqual([expect.objectContaining({ status: 'accepted' })]);

  const existing = await seedUser(testDb, { role: 'player' });
  const duplicate = await invite(existing.email);
  await expect(accept(existing.email)).rejects.toMatchObject({
    code: 'CONFLICT',
    data: { reason: 'email_taken' },
  });
  expect(await db.select().from(user).where(eq(user.email, existing.email))).toEqual([existing]);
  expect(
    await db.select().from(adminRoleAssignment).where(eq(adminRoleAssignment.userId, existing.id)),
  ).toEqual([]);
  expect(
    await db.select().from(adminInvitation).where(eq(adminInvitation.id, duplicate.id)),
  ).toEqual([expect.objectContaining({ status: 'pending' })]);
});

it('protects the last active Super Admin assignment', async () => {
  const database = await createTestDb();
  try {
    const { db, router, id, roleId } = await staffWorld(true, undefined, database);
    await expect(
      call(router.unassignRole, { userId: id, roleId }, { context: staffContext(id) }),
    ).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'Cannot remove the last active super-admin',
    });
    expect(
      await db.select().from(adminRoleAssignment).where(eq(adminRoleAssignment.userId, id)),
    ).toEqual([expect.objectContaining({ roleId })]);
  } finally {
    await database.drop();
  }
});
