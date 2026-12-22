import { randomUUID } from 'node:crypto';
import {
  createEventBus,
  createDrizzleOutboxWriter,
  createDrizzleProcessedEventLog,
  createRedisPubSubRealtimeTransport,
  createRedisStreamsBroker,
} from '@openora/core/server';
import { auditOutboxWriter } from '../audit/service/outbox/audit-outbox-writer.js';
import { createDrizzleAccountReader } from '../pam/identity/adapters/account-reader.service.js';
import { createIdentityReaderService } from '../pam/identity/adapters/identity-reader.service.js';
import { createDrizzleMailRecipientDirectory } from '../pam/identity/admin-user-directory.js';
import { createPlayEligibilityService } from '../pam/identity/service/eligibility/play-eligibility.service.js';
import type { TestDb, TestRedis } from './real-infra.js';

export function engagementFlowHarness({ drizzle }: TestDb, { client }: TestRedis) {
  const scope = randomUUID();
  const realtime = createRedisPubSubRealtimeTransport(client, scope);
  const broker = createRedisStreamsBroker(client, { serviceName: scope });
  const events = createEventBus({
    broker,
    outbox: createDrizzleOutboxWriter(),
    processedEvents: createDrizzleProcessedEventLog({ db: drizzle.db }),
  });
  const identity = createIdentityReaderService({ drizzle });
  return {
    events,
    realtime,
    identity,
    accounts: createDrizzleAccountReader({ drizzle }),
    audit: auditOutboxWriter(drizzle),
    eligibility: createPlayEligibilityService(drizzle),
    directory: createDrizzleMailRecipientDirectory({ drizzle }),
    async close() {
      await Promise.all([broker.close(), realtime.close()]);
    },
  };
}
