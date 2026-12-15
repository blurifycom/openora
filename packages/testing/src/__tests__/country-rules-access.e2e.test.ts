import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { DRIZZLE } from '@openora/core/server';
import { auditLog } from '@openora/core/audit/schema';
import {
  asAdmin,
  bootE2e,
  closeE2e,
  flushAudit,
  newStaff,
  type E2e,
  type TestClient,
} from '../index.js';

const RULES = '/compliance/country-rules';
const COUNTRY = 'NO';

let e2e: E2e;
let admin: TestClient;

beforeAll(async () => {
  e2e = await bootE2e();
  admin = await asAdmin(e2e.app.app);
}, 120_000);

afterAll(() => closeE2e(e2e));

const db = () => e2e.app.container.get(DRIZZLE).db;

const ruleRows = z.array(
  z.object({ countryCode: z.string(), blacklisted: z.boolean(), updatedAt: z.string().nullable() }),
);

async function storedRule(client: TestClient) {
  const rows = ruleRows.parse(await (await client.get(RULES)).json());
  return rows.find((row) => row.countryCode === COUNTRY) ?? null;
}

describe('the country rules are limited to the regulatory-overview grant and audited', () => {
  it('serves the rules to the grant holders only and audits a manager change', async () => {
    const manager = await newStaff(e2e.app, 'country-rules-manager', 'compliance-manager');
    const outsider = await newStaff(e2e.app, 'country-rules-outsider', 'admin');
    const managerClient = manager.client;
    const outsiderClient = outsider.client;

    expect((await admin.get(RULES)).status).toBe(200);
    expect((await managerClient.get(RULES)).status).toBe(200);
    expect((await outsiderClient.get(RULES)).status).toBe(403);

    const before = await storedRule(admin);
    const refused = await outsiderClient.put(RULES, {
      countryCode: COUNTRY,
      blacklisted: true,
      redirectIp: false,
      kycRequired: true,
      mirrorUrl: null,
      expectedUpdatedAt: before?.updatedAt ?? null,
      confirm: true,
    });
    expect(refused.status).toBe(403);
    expect((await storedRule(admin))?.blacklisted).not.toBe(true);

    const blacklistedCount = async () =>
      ruleRows.parse(await (await managerClient.get(RULES)).json()).filter((row) => row.blacklisted)
        .length;
    const countBefore = await blacklistedCount();

    const changed = await managerClient.put(RULES, {
      countryCode: COUNTRY,
      blacklisted: true,
      redirectIp: false,
      kycRequired: true,
      mirrorUrl: null,
      expectedUpdatedAt: before?.updatedAt ?? null,
      confirm: true,
    });
    expect(changed.status, await changed.clone().text()).toBe(200);
    expect(await blacklistedCount()).toBe(countBefore + 1);

    await flushAudit(e2e.app);
    const audit = await db()
      .select({ actorId: auditLog.actorId, before: auditLog.before, after: auditLog.after })
      .from(auditLog)
      .where(
        and(
          eq(auditLog.action, 'compliance.country_rule.setting_changed'),
          eq(auditLog.resourceId, COUNTRY),
        ),
      );
    const managerEntries = audit.filter(
      (entry) => entry.actorId === manager.userId && entry.after?.['setting'] === 'blacklisted',
    );
    expect(managerEntries).toHaveLength(1);
    expect(managerEntries[0]?.before).toMatchObject({ value: false });
    expect(managerEntries[0]?.after).toMatchObject({ value: true });

    const stored = await storedRule(admin);
    const restored = await admin.put(RULES, {
      countryCode: COUNTRY,
      blacklisted: false,
      redirectIp: false,
      kycRequired: true,
      mirrorUrl: null,
      expectedUpdatedAt: stored?.updatedAt ?? null,
      confirm: true,
    });
    expect(restored.status).toBe(200);
  });
});
