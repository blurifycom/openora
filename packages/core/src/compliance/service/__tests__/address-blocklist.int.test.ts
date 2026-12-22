import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AddressBlocklist, GeoIpAdapter } from '@openora/core/contracts';
import { migrate as migrateServer } from '@openora/core/server/migrate';
import { createTestDb, makeAuditWriter, makeEventBus, type TestDb } from '@openora/core/testing';
import { migrate } from '../../migrate.js';
import { countryRule } from '../../schema/index.js';
import { createGeoDeps } from '../shared/geo-deps.js';
import { checkAccess } from '../geo-check/geo-check.js';
import { checkGame } from '../game-geo/check-game.js';

const BLOCKED_IP = '203.0.113.10';
const OTHER_IP = '203.0.113.20';
const COUNTRY = 'DE';

let db: TestDb;

beforeEach(async () => {
  db = await createTestDb([migrateServer, migrate]);
});

afterEach(async () => {
  await db.drop();
});

const geoIp: GeoIpAdapter = { lookup: async () => ({ countryCode: COUNTRY }) };

const blocklistOf = (...blocked: string[]): AddressBlocklist => ({
  isBlocked: vi.fn(async (address: string) => blocked.includes(address)),
});

const serviceWith = (options: { geoIp?: GeoIpAdapter | null; blocklist?: AddressBlocklist }) => {
  const events = makeEventBus();
  const service = createGeoDeps({
    drizzle: db.drizzle,
    events,
    geoIp: options.geoIp === undefined ? geoIp : options.geoIp,
    audit: makeAuditWriter(),
    addressBlocklist: options.blocklist,
  });
  return { service, events };
};

const blockCountry = () =>
  db.drizzle.db.insert(countryRule).values({ countryCode: COUNTRY, action: 'block' });

describe('the address blocklist port in the access decision', () => {
  it('refuses a listed address ahead of a country rule and reports the reason on the blocked-access event', async () => {
    await blockCountry();
    const { service, events } = serviceWith({ blocklist: blocklistOf(BLOCKED_IP) });

    expect(await checkAccess(service, BLOCKED_IP)).toEqual({
      allowed: false,
      countryCode: COUNTRY,
      redirectUrl: null,
      reason: 'address_blocked',
    });
    expect(events.emit).toHaveBeenCalledWith('compliance.geo.access_blocked', {
      countryCode: COUNTRY,
      reason: 'address_blocked',
      ip: BLOCKED_IP,
    });
  });

  it('keeps the refusal when the country cannot be looked up or no lookup is bound', async () => {
    const failing: GeoIpAdapter = {
      lookup: async () => {
        throw new Error('lookup down');
      },
    };

    for (const unresolvable of [failing, null]) {
      const { service } = serviceWith({ geoIp: unresolvable, blocklist: blocklistOf(BLOCKED_IP) });
      expect(await checkAccess(service, BLOCKED_IP)).toMatchObject({
        allowed: false,
        countryCode: null,
        reason: 'address_blocked',
      });
    }
  });

  it('refuses a game launch from a listed address with the address reason', async () => {
    const { service } = serviceWith({ blocklist: blocklistOf(BLOCKED_IP) });

    expect(await checkGame(service, { gameId: randomUUID(), ipAddress: BLOCKED_IP })).toEqual({
      allowed: false,
      countryCode: COUNTRY,
      reason: 'address_blocked',
    });
  });

  it('leaves the country rules in charge for an unlisted address, a missing address and an unbound port', async () => {
    await blockCountry();
    const blocklist = blocklistOf(BLOCKED_IP);
    const bound = serviceWith({ blocklist }).service;
    const unbound = serviceWith({}).service;

    expect(await checkAccess(bound, OTHER_IP)).toMatchObject({
      allowed: false,
      countryCode: COUNTRY,
      reason: `Country ${COUNTRY} is blocked`,
    });
    expect(await checkAccess(unbound, BLOCKED_IP)).toMatchObject({
      allowed: false,
      reason: `Country ${COUNTRY} is blocked`,
    });
    await checkAccess(bound, null);
    expect(blocklist.isBlocked).toHaveBeenCalledTimes(1);
  });
});
