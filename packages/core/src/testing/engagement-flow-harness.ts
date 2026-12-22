import { randomUUID } from 'node:crypto';
import {
  createEventBus,
  DrizzleOutboxWriter,
  DrizzleProcessedEventLog,
  RedisPubSubRealtimeTransport,
  RedisStreamsBroker,
} from '@openora/core/server';
import { auditOutboxWriter } from '../audit/service/outbox/audit-outbox-writer.js';
import { DrizzleAccountReader } from '../pam/identity/adapters/account-reader.service.js';
import { IdentityReaderService } from '../pam/identity/adapters/identity-reader.service.js';
import { DrizzleMailRecipientDirectory } from '../pam/identity/admin-user-directory.js';
import { PlayEligibilityService } from '../pam/identity/service/eligibility/play-eligibility.service.js';
import type { TestDb, TestRedis } from './real-infra.js';

export function engagementFlowHarness({ drizzle }: TestDb, { client }: TestRedis) {
  const scope = randomUUID();
  const realtime = new RedisPubSubRealtimeTransport(client, scope);
  const broker = new RedisStreamsBroker(client, { serviceName: scope });
  const events = createEventBus({
    broker,
    outbox: new DrizzleOutboxWriter(),
    processedEvents: new DrizzleProcessedEventLog(drizzle.db),
  });
  const identity = new IdentityReaderService(drizzle);
  return {
    events,
    realtime,
    identity,
    accounts: new DrizzleAccountReader(drizzle),
    audit: auditOutboxWriter(drizzle),
    eligibility: new PlayEligibilityService(drizzle),
    directory: new DrizzleMailRecipientDirectory(drizzle),
    async close() {
      await Promise.all([broker.close(), realtime.close()]);
    },
  };
}
