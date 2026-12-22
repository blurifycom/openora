import {
  EVENT_BUS,
  DRIZZLE,
  AUDIT_DRIZZLE,
  AUDIT_SHIPPER_DRIZZLE,
  ADMIN_GUARD,
  createDrizzleService,
  createLogger,
  type Container,
  type CoreTokenCatalog,
  type DrizzleDb,
  type DrizzleTx,
  type Plugin,
} from '@openora/core/server';
import { AUDIT_READER, AUDIT_WRITER, IDENTITY_READER, createCell } from '@openora/core/contracts';
import { createAuditReaderService } from './service/query/audit-reader-service.js';
import { enqueueEventAuditInTransaction } from './service/outbox/enqueue-audit-in-transaction.js';
import { writeAuditRecord } from './service/event-record/write-audit-record.js';
import { auditOutboxWriter } from './service/outbox/audit-outbox-writer.js';
import { createAuditShipper } from './service/outbox/audit-shipper.js';
import { createAuditRouter } from './router/index.js';
import { AUDIT_COVERAGE_GAPS } from './contract/event-record/coverage.js';
import { SUBSCRIBED_TOPICS } from './contract/event-record/subscribed-topics.js';
import { auditRecordFor } from './service/event-record/audit-record-for.js';

const AUDIT_CONSUMER_GROUP = 'audit';

const shippedDatabases = new WeakSet<object>();

const AUDITED_TOPICS: ReadonlySet<string> = new Set([
  ...SUBSCRIBED_TOPICS,
  ...Object.entries(AUDIT_COVERAGE_GAPS)
    .filter(([, coverage]) => coverage.kind === 'atSource')
    .map(([topic]) => topic),
]);

const AUDIT_POOL_SIZE_ENV = { env: 'AUDIT_DATABASE_POOL_MAX', fallback: 3 };

function splitAuditUrls(): { audit: string; shipper: string } | null {
  const audit = process.env['AUDIT_DATABASE_URL'];
  if (!audit) {
    return null;
  }
  const shipper = process.env['AUDIT_SHIPPER_DATABASE_URL'];
  if (!shipper) {
    throw new Error(
      'AUDIT_SHIPPER_DATABASE_URL is required with AUDIT_DATABASE_URL: only its role may delete shipped audit_outbox rows',
    );
  }
  return { audit, shipper };
}

export default {
  id: 'audit',
  register(ctx) {
    const dbRef = createCell<DrizzleDb | null>(null);

    const split = splitAuditUrls();
    const ownPool = (
      c: Pick<Container<CoreTokenCatalog>, 'onDispose'>,
      url: string,
      poolName: string,
    ) => {
      const svc = createDrizzleService(url, {
        poolSize: AUDIT_POOL_SIZE_ENV,
        poolName,
      });
      c.onDispose(() => svc.dispose());
      return svc;
    };
    ctx.provideSealed(AUDIT_DRIZZLE, (c) =>
      split ? ownPool(c, split.audit, 'audit') : c.get(DRIZZLE),
    );
    ctx.provideSealed(AUDIT_SHIPPER_DRIZZLE, (c) =>
      split ? ownPool(c, split.shipper, 'audit-shipper') : c.get(DRIZZLE),
    );
    ctx.provide(AUDIT_READER, (c) =>
      createAuditReaderService({ drizzle: c.get(DRIZZLE), auditDrizzle: c.get(AUDIT_DRIZZLE) }),
    );

    ctx.provideSealed(AUDIT_WRITER, (c) => ({
      ...auditOutboxWriter(c.get(DRIZZLE)),
      auditedTopics: AUDITED_TOPICS,
    }));

    for (const topic of SUBSCRIBED_TOPICS) {
      ctx.events.on(
        topic,
        async (payload, envelope) => {
          const record = auditRecordFor(topic, payload, envelope);
          if (!record) {
            return;
          }
          const db = dbRef.get();
          if (!db) {
            throw new Error(`audit record for '${topic}' skipped - service not constructed`);
          }
          await writeAuditRecord(db, record, envelope);
        },
        { consumerGroup: AUDIT_CONSUMER_GROUP },
      );
    }

    ctx.routers.add('audit', (c) => {
      const drizzle = c.get(DRIZZLE);
      const events = c.get(EVENT_BUS);
      const auditDrizzle = c.get(AUDIT_DRIZZLE);
      const deps = { drizzle, identityReader: c.get(IDENTITY_READER), auditDrizzle };
      dbRef.set(drizzle.db);
      events.tapTransactional(async (tx, envelope) => {
        const record = auditRecordFor(envelope.topic, envelope.payload, envelope);
        if (record) {
          await enqueueEventAuditInTransaction(tx as DrizzleTx, record, envelope);
        }
      });
      if (!shippedDatabases.has(drizzle.db)) {
        shippedDatabases.add(drizzle.db);
        const shipper = createAuditShipper(c.get(AUDIT_SHIPPER_DRIZZLE).db, {
          chainDb: auditDrizzle.db,
          onError: (err) => createLogger('audit-shipper').error({ err }, 'audit shipping failed'),
        });
        shipper.start();
        c.onDispose(async () => {
          await shipper.stop();
          shippedDatabases.delete(drizzle.db);
        });
      }
      return createAuditRouter(deps, c.get(AUDIT_WRITER), c.get(ADMIN_GUARD));
    });
  },
} as const satisfies Plugin<CoreTokenCatalog>;
