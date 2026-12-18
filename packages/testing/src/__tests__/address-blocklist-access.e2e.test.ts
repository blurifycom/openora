import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { DRIZZLE, loadExtensions } from '@openora/core/server';
import { auditLog } from '@openora/core/audit/schema';
import {
  asAdmin,
  bootE2e,
  closeE2e,
  flushAudit,
  readJson,
  registerAndMaterializePlayer,
  uniqueUsername,
  type E2e,
  type TestClient,
} from '../index.js';
import { blockTestAddress, unblockTestAddress } from '../test-address-blocklist-plugin.js';

const pluginPath = (file: string) => fileURLToPath(new URL(file, import.meta.url));

const GEO_CHECK = '/compliance/geo-check';
const RULES = '/compliance/country-rules';
const BLOCKED_IP = '203.0.113.10';
const BLOCKED_IP_COUNTRY = 'DE';
const UNMAPPED_BLOCKED_IP = '198.18.90.1';
const COUNTRY_THEN_ADDRESS_IP = '203.0.113.40';
const COUNTRY_THEN_ADDRESS_COUNTRY = 'LI';
const OPEN_IP = '203.0.113.20';
const PASSWORD = 'password1234';

let e2e: E2e;
let admin: TestClient;

beforeAll(async () => {
  e2e = await bootE2e({
    plugins: [
      ...(await loadExtensions()),
      { id: 'testing-geo-ip', path: pluginPath('../test-geo-ip-plugin.ts') },
      { id: 'testing-address-blocklist', path: pluginPath('../test-address-blocklist-plugin.ts') },
    ],
  });
  admin = await asAdmin(e2e.app.app);
}, 120_000);

afterAll(() => closeE2e(e2e));

afterEach(() => {
  unblockTestAddress(BLOCKED_IP);
  unblockTestAddress(UNMAPPED_BLOCKED_IP);
  unblockTestAddress(COUNTRY_THEN_ADDRESS_IP);
});

const GeoCheckSchema = z.object({
  allowed: z.boolean(),
  countryCode: z.string().nullable(),
  reason: z.string().nullable(),
});

const geoCheckFrom = async (ip: string) => {
  const res = await e2e.app.app.request(GEO_CHECK, { headers: { 'x-real-ip': ip } });
  expect(res.status).toBe(200);
  return GeoCheckSchema.parse(await res.json());
};

const loginFrom = (ip: string, email: string) =>
  e2e.app.app.request('/identity/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-real-ip': ip },
    body: JSON.stringify({ email, password: PASSWORD }),
  });

const registerFrom = (ip: string) =>
  e2e.app.app.request('/identity/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-real-ip': ip },
    body: JSON.stringify({
      email: `blocked-${randomUUID()}@e2e.test`,
      password: PASSWORD,
      username: uniqueUsername('blocked'),
      acceptedTerms: true,
      acceptedAge: true,
    }),
  });

describe('a blocked address is refused ahead of every country rule', () => {
  it('refuses the visitor check with its own reason, keeps the resolved country, and audits it', async () => {
    expect(await geoCheckFrom(BLOCKED_IP)).toMatchObject({ allowed: true, reason: null });

    blockTestAddress(BLOCKED_IP);
    expect(await geoCheckFrom(BLOCKED_IP)).toEqual({
      allowed: false,
      countryCode: BLOCKED_IP_COUNTRY,
      reason: 'address_blocked',
    });
    expect(await geoCheckFrom(OPEN_IP)).toMatchObject({ allowed: true, reason: null });

    const rows = await vi.waitFor(
      async () => {
        await flushAudit(e2e.app);
        const found = await e2e.app.container
          .get(DRIZZLE)
          .db.select({ after: auditLog.after })
          .from(auditLog)
          .where(
            and(
              eq(auditLog.resourceType, 'geo-access'),
              sql`${auditLog.after} ->> 'reason' = 'address_blocked'`,
            ),
          );
        expect(found).not.toEqual([]);
        return found;
      },
      { timeout: 10_000, interval: 100 },
    );
    expect(rows).toContainEqual({
      after: { countryCode: BLOCKED_IP_COUNTRY, reason: 'address_blocked' },
    });
  });

  it('refuses an address whose country cannot be resolved, where an open unresolved address passes', async () => {
    expect(await geoCheckFrom(UNMAPPED_BLOCKED_IP)).toMatchObject({ allowed: true });

    blockTestAddress(UNMAPPED_BLOCKED_IP);
    expect(await geoCheckFrom(UNMAPPED_BLOCKED_IP)).toEqual({
      allowed: false,
      countryCode: null,
      reason: 'address_blocked',
    });
  });

  it('reads the list on every request, so adding and removing an address takes effect at once', async () => {
    blockTestAddress(BLOCKED_IP);
    expect((await geoCheckFrom(BLOCKED_IP)).allowed).toBe(false);
    unblockTestAddress(BLOCKED_IP);
    expect((await geoCheckFrom(BLOCKED_IP)).allowed).toBe(true);
  });

  it('answers a blocked address with the address reason even when its country is also blocked', async () => {
    const before = z
      .array(z.object({ countryCode: z.string(), updatedAt: z.string().nullable() }))
      .parse(await readJson(await admin.get(RULES)))
      .find((row) => row.countryCode === BLOCKED_IP_COUNTRY);
    const setBlacklisted = async (blacklisted: boolean, expectedUpdatedAt: string | null) => {
      const res = await admin.put(RULES, {
        countryCode: BLOCKED_IP_COUNTRY,
        blacklisted,
        redirectIp: false,
        kycRequired: true,
        mirrorUrl: null,
        expectedUpdatedAt,
        confirm: true,
      });
      expect(res.status, await res.clone().text()).toBe(200);
      return z.object({ updatedAt: z.string().nullable() }).parse(await res.json()).updatedAt;
    };
    const stamp = await setBlacklisted(true, before?.updatedAt ?? null);
    try {
      expect(await geoCheckFrom(BLOCKED_IP)).toMatchObject({
        allowed: false,
        reason: 'Country DE is blocked',
      });
      blockTestAddress(BLOCKED_IP);
      expect(await geoCheckFrom(BLOCKED_IP)).toMatchObject({
        allowed: false,
        countryCode: BLOCKED_IP_COUNTRY,
        reason: 'address_blocked',
      });
    } finally {
      await setBlacklisted(false, stamp);
    }
  });

  it('audits an address refusal even when the same visitor was refused by country within the hour', async () => {
    const before = z
      .array(z.object({ countryCode: z.string(), updatedAt: z.string().nullable() }))
      .parse(await readJson(await admin.get(RULES)))
      .find((row) => row.countryCode === COUNTRY_THEN_ADDRESS_COUNTRY);
    const setBlacklisted = async (blacklisted: boolean, expectedUpdatedAt: string | null) => {
      const res = await admin.put(RULES, {
        countryCode: COUNTRY_THEN_ADDRESS_COUNTRY,
        blacklisted,
        redirectIp: false,
        kycRequired: true,
        mirrorUrl: null,
        expectedUpdatedAt,
        confirm: true,
      });
      expect(res.status, await res.clone().text()).toBe(200);
      return z.object({ updatedAt: z.string().nullable() }).parse(await res.json()).updatedAt;
    };
    const auditedReasons = async () => {
      await flushAudit(e2e.app);
      const rows = await e2e.app.container
        .get(DRIZZLE)
        .db.select({ reason: sql<string>`${auditLog.after} ->> 'reason'` })
        .from(auditLog)
        .where(
          and(
            eq(auditLog.resourceType, 'geo-access'),
            sql`${auditLog.after} ->> 'countryCode' = ${COUNTRY_THEN_ADDRESS_COUNTRY}`,
          ),
        );
      return rows.map((row) => row.reason);
    };
    const stamp = await setBlacklisted(true, before?.updatedAt ?? null);
    try {
      expect((await geoCheckFrom(COUNTRY_THEN_ADDRESS_IP)).allowed).toBe(false);
      await vi.waitFor(
        async () => expect(await auditedReasons()).toContain('Country LI is blocked'),
        { timeout: 10_000, interval: 100 },
      );

      blockTestAddress(COUNTRY_THEN_ADDRESS_IP);
      expect((await geoCheckFrom(COUNTRY_THEN_ADDRESS_IP)).reason).toBe('address_blocked');
      await vi.waitFor(async () => expect(await auditedReasons()).toContain('address_blocked'), {
        timeout: 10_000,
        interval: 100,
      });
    } finally {
      await setBlacklisted(false, stamp);
    }
  });

  it('refuses registration and player sign-in from a blocked address but lets staff in', async () => {
    const player = await registerAndMaterializePlayer(e2e.app, {
      email: `sign-in-${randomUUID()}@e2e.test`,
    });
    const email = (await readJson(await player.client.get('/identity/me'))).email as string;

    blockTestAddress(BLOCKED_IP);

    expect((await registerFrom(BLOCKED_IP)).status).toBe(403);

    const refused = await loginFrom(BLOCKED_IP, email);
    expect(refused.status).toBe(403);
    expect(await readJson(refused)).toMatchObject({ data: { code: 'GEO_BLOCKED' } });
    expect((await loginFrom(OPEN_IP, email)).status).toBe(200);

    expect((await loginFrom(BLOCKED_IP, 'admin@oss.dev')).status).toBe(200);
  });
});
