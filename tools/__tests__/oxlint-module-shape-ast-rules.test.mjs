import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { readInformationalTopics } from '../lint/oxlint-module-shape-plugin.mjs';

const OXLINT = resolve('node_modules/.bin/oxlint');
const PLUGIN = resolve('tools/lint/oxlint-module-shape-plugin.mjs');
const EMPTY_BASELINE = { 'no-sleep-in-tests': [] };

function lint(rule, filename, source, baseline = EMPTY_BASELINE) {
  const dir = mkdtempSync(join(tmpdir(), 'oxlint-module-shape-'));
  try {
    const config = {
      jsPlugins: [PLUGIN],
      rules: { [`oss-module-shape/${rule}`]: 'error' },
    };
    writeFileSync(join(dir, '.oxlintrc.json'), JSON.stringify(config));
    writeFileSync(join(dir, 'baseline.json'), JSON.stringify(baseline));
    mkdirSync(dirname(join(dir, filename)), { recursive: true });
    writeFileSync(join(dir, filename), source);
    let output;
    try {
      output = execFileSync(OXLINT, ['--format', 'json', filename], {
        cwd: dir,
        encoding: 'utf8',
        env: { ...process.env, OPENORA_LINT_BASELINE_FILE: join(dir, 'baseline.json') },
      });
    } catch (error) {
      output = error.stdout;
    }
    return JSON.parse(output)
      .diagnostics.filter((d) => d.code === `oss-module-shape(${rule})`)
      .map((d) => d.message);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const ROUTER = 'packages/core/src/wallet/router/index.ts';

test('admin-guard-first flags a handler that runs code before the guard', () => {
  const source = `export const r = os.withdrawals.list.handler(async ({ input, context }) => {
  const rows = await wallet.listWithdrawals(input);
  await adminGuard.assert(context, 'withdrawal', 'view');
  return rows;
});
`;
  const reports = lint('admin-guard-first', ROUTER, source);
  assert.equal(reports.length, 1);
  assert.match(reports[0], /withdrawals\.list/);
});

test('admin-guard-first flags a guard nested in a branch', () => {
  const source = `export const r = os.adjust.handler(async ({ input, context }) => {
  if (input.big) {
    await adminGuard.assertSuperAdmin(context, { resource: 'wallet', action: 'adjust' });
  }
  return 1;
});
`;
  assert.equal(lint('admin-guard-first', ROUTER, source).length, 1);
});

test('admin-guard-first flags an admin handler that never calls the guard', () => {
  const source = `export const r = os.admin.withdrawals.approve.handler(async ({ input }) =>
  wallet.approve(input),
);
export const s = os.backofficeAdjust.handler(async ({ input }) => wallet.adjust(input));
export const t = os.withdraw.handler(async ({ input }) => wallet.withdraw(input));
`;
  const reports = lint('admin-guard-first', ROUTER, source);
  assert.equal(reports.length, 2);
  assert.match(reports[0], /admin\.withdrawals\.approve handler does not call adminGuard/);
  assert.match(reports[1], /backofficeAdjust handler does not call adminGuard/);
});

test('admin-guard-first accepts the guard as the first awaited statement', () => {
  const source = `export const a = os.withdrawals.list.handler(async ({ input, context }) => {
  await adminGuard.assert(context, 'withdrawal', 'view');
  return wallet.listWithdrawals(input);
});
export const b = os.adjust.handler(async ({ input, context }) => {
  const { userId: adminId } = await adminGuard.assertSuperAdmin(context, { resource: 'wallet', action: 'adjust' });
  return wallet.adjust(input, adminId);
});
export const c = os.balance.handler(async ({ input }) => wallet.balance(input));
`;
  assert.deepEqual(lint('admin-guard-first', ROUTER, source), []);
});

test('admin-guard-first ignores files outside router/', () => {
  const source = `export const r = os.list.handler(async ({ context }) => {
  const x = 1;
  await adminGuard.assert(context, 'withdrawal', 'view');
  return x;
});
`;
  assert.deepEqual(
    lint('admin-guard-first', 'packages/core/src/wallet/service/x.service.ts', source),
    [],
  );
});

const COMPLIANCE_SERVICE = 'packages/core/src/compliance/service/compliance.service.ts';

test('no-bare-emit-of-state-event flags a state topic and a dynamic topic', () => {
  const source = `export class ComplianceService {
  async addRule(topic: string) {
    this.event.emit('compliance.geo-rule.added', {});
    this.event.emit(topic, {});
  }
}
`;
  const reports = lint('no-bare-emit-of-state-event', COMPLIANCE_SERVICE, source);
  assert.equal(reports.length, 2);
  assert.match(reports[0], /emitInTransaction/);
});

test('no-bare-emit-of-state-event allows informational topics and emitInTransaction', () => {
  const source = `export class ComplianceService {
  async block(tx: unknown) {
    this.event.emit('compliance.geo.access_blocked', {});
    await this.event.emitInTransaction(tx, 'compliance.geo-rule.added', {});
    await this.emit(tx, 'compliance.geo-rule.added', {});
  }
}
`;
  assert.deepEqual(lint('no-bare-emit-of-state-event', COMPLIANCE_SERVICE, source), []);
});

test('no-bare-emit-of-state-event only covers the money and player-state domains', () => {
  const source = `export class CmsService { run() { this.event.emit('cms.page.published', {}); } }\n`;
  assert.deepEqual(
    lint('no-bare-emit-of-state-event', 'packages/core/src/cms/service/cms.service.ts', source),
    [],
  );
});

test('no-bare-emit-of-state-event honours a baseline entry keyed by path, method and topic', () => {
  const source = `export class ComplianceService {
  addGeoRule() { this.event.emit('compliance.geo-rule.added', {}); }
}
`;
  const baseline = {
    'no-bare-emit-of-state-event': [
      `${COMPLIANCE_SERVICE}:ComplianceService.addGeoRule:compliance.geo-rule.added`,
    ],
  };
  assert.deepEqual(lint('no-bare-emit-of-state-event', COMPLIANCE_SERVICE, source, baseline), []);
});

test('INFORMATIONAL_EVENT_TOPICS parses from events.ts source', () => {
  const topics = readInformationalTopics(
    "export const INFORMATIONAL_EVENT_TOPICS = [\n  'a.b',\n  'c.d',\n] as const satisfies X;",
  );
  assert.deepEqual([...topics], ['a.b', 'c.d']);
});

test('a staff action or a session change is never an informational topic', () => {
  const topics = readInformationalTopics(
    readFileSync(resolve('packages/core/src/contracts/schemas/events.ts'), 'utf8'),
  );
  for (const topic of [
    'identity.password.admin_reset_requested',
    'identity.2fa.verified',
    'identity.user.logout',
    'identity.user.login',
    'identity.user.phone_login',
  ]) {
    assert.equal(topics.has(topic), false, topic);
  }
});

test('no-error-subclass flags a new Error subclass and allows the control-flow allowlist', () => {
  const file = 'packages/core/src/wallet/service/wallet.service.ts';
  const bad = lint('no-error-subclass', file, 'export class PayoutFailed extends Error {}\n');
  assert.equal(bad.length, 1);
  assert.match(bad[0], /createDomainError/);
  assert.deepEqual(
    lint('no-error-subclass', file, 'export class DebitRefused extends Error {}\n'),
    [],
  );
});

test('no-error-subclass skips the kernel', () => {
  assert.deepEqual(
    lint(
      'no-error-subclass',
      'packages/core/src/server/kernel/errors.ts',
      'export class DomainError extends Error {}\n',
    ),
    [],
  );
});

const KYC_SERVICE = 'packages/core/src/compliance/service/kyc.service.ts';

test('no-adapter-call-in-tx flags a vendor call inside a transaction callback', () => {
  const source = `export class KycService {
  async submit() {
    await this.db.transaction((trx) =>
      withLock(trx, 'k', async () => {
        await this.kycAdapter.submit('u');
      }),
    );
    await this.db.transaction(async (trx, smsAdapter) => {
      await smsAdapter.send('u');
    });
  }
}
`;
  const reports = lint('no-adapter-call-in-tx', KYC_SERVICE, source);
  assert.equal(reports.length, 2);
  assert.match(reports[0], /outside/);
});

test('no-adapter-call-in-tx allows the vendor call outside the transaction', () => {
  const source = `export class KycService {
  async submit() {
    const result = await this.kycAdapter.submit('u');
    await this.db.transaction(async (trx) => {
      await trx.insert(result);
    });
  }
}
`;
  assert.deepEqual(lint('no-adapter-call-in-tx', KYC_SERVICE, source), []);
});

const E2E = 'packages/testing/src/__tests__/x.e2e.test.ts';

test('no-sleep-in-tests flags a fixed sleep and a timers/promises import', () => {
  const source = `import { setTimeout as delay } from 'node:timers/promises';
it('waits', async () => {
  await new Promise((resolve) => setTimeout(resolve, 500));
  await new Promise<void>((r) => {
    setTimeout(r, 10);
  });
  await delay(5);
});
`;
  const reports = lint('no-sleep-in-tests', E2E, source);
  assert.equal(reports.length, 3);
  assert.match(reports[0], /eventually\(\)/);
});

test('no-sleep-in-tests allows polling and a race timeout', () => {
  const source = `it('polls', async () => {
  await eventually(async () => true);
  await Promise.race([work(), new Promise((resolve) => setTimeout(() => resolve('blocked'), 50))]);
});
`;
  assert.deepEqual(lint('no-sleep-in-tests', E2E, source), []);
});

test('no-sleep-in-tests ignores non-test files', () => {
  const source = `export const pause = () => new Promise((resolve) => setTimeout(resolve, 5));\n`;
  assert.deepEqual(lint('no-sleep-in-tests', 'packages/testing/src/helpers.ts', source), []);
});

test('router-middleware-once flags a router built on the builder that made its handlers', () => {
  const source = `const os = implement(contract).$context().use(({ next }) => next());
export const router = os.router({ list: os.list.handler(() => []) });
`;
  const reports = lint('router-middleware-once', ROUTER, source);
  assert.equal(reports.length, 1);
  assert.match(reports[0], /runs twice per request/);
});

test('router-middleware-once flags a handler built from the second builder', () => {
  const source = `const os = implement(contract).$context();
const guarded = os.use(({ next }) => next());
export const router = guarded.router({
  list: os.list.handler(() => []),
  admin: guarded.admin.router({ get: guarded.admin.get.handler(() => []) }),
});
`;
  assert.equal(lint('router-middleware-once', ROUTER, source).length, 2);
});

test('router-middleware-once flags a router built on a contract-free builder with middleware', () => {
  const source = `import { os } from '@orpc/server';
const internal = os.$context().use(({ next }) => next());
export const router = internal.router({ ping: internal.handler(() => 'pong') });
`;
  assert.equal(lint('router-middleware-once', ROUTER, source).length, 1);
});

test('router-middleware-once allows middleware added on a second builder', () => {
  const source = `const os = implement(contract).$context();
const guarded = os.use(({ next }) => next());
export const router = guarded.router({ list: os.list.handler(() => []) });
`;
  assert.deepEqual(lint('router-middleware-once', ROUTER, source), []);
});
