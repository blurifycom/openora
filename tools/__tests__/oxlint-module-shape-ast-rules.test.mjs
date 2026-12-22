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

test('admin-guard-first reads a guard passed in deps', () => {
  const handler = (body) =>
    `export const r = os.admin.withdrawals.list.handler(async ({ context }) => {${body}});\n`;
  const guard = "await deps.adminGuard.assert(context, 'withdrawal', 'view');";
  const file = 'packages/core/src/wallet/router/withdrawal.router.ts';
  assert.deepEqual(lint('admin-guard-first', file, handler(`${guard} return 1;`)), []);
  assert.equal(
    lint('admin-guard-first', file, handler(`await load(); ${guard} return 1;`)).length,
    1,
  );
});

test('admin-guard-first accepts requireAdmin as the first middleware', () => {
  const route = (chain) =>
    `export const r = os.admin.withdrawals.list${chain}.handler(async ({ input }) => list(input));\n`;
  const guard = ".use(requireAdmin(adminGuard, 'withdrawal', 'view'))";
  assert.deepEqual(lint('admin-guard-first', ROUTER, route(guard)), []);
  assert.deepEqual(lint('admin-guard-first', ROUTER, route(`${guard}.use(audit)`)), []);
  const late = lint('admin-guard-first', ROUTER, route(`.use(audit)${guard}`));
  assert.equal(late.length, 1);
  assert.match(
    late[0],
    /admin\.withdrawals\.list route runs another middleware before requireAdmin/,
  );
  for (const chain of ['.use(audit)', '.use(requireAdmin(adminGuard))', '.use(requireAdmin)']) {
    const reports = lint('admin-guard-first', ROUTER, route(chain));
    assert.equal(reports.length, 1, chain);
    assert.match(reports[0], /admin\.withdrawals\.list handler does not call adminGuard/);
  }
});

test('admin-guard-first checks the order of requireAdmin on a route without an admin name', () => {
  const guard = ".use(requireAdmin(adminGuard, 'withdrawal', 'view'))";
  const route = (chain, body) =>
    `export const r = os.withdrawals.list${chain}.handler(async ({ input }) => {${body}});\n`;
  const second = "if (input.big) { await adminGuard.assertSuperAdmin(context, 'x', 'y'); }";
  assert.equal(lint('admin-guard-first', ROUTER, route(`.use(load)${guard}`, '')).length, 1);
  assert.deepEqual(lint('admin-guard-first', ROUTER, route(guard, `await load(); ${second}`)), []);
});

test('admin-guard-first follows an alias back to the admin contract', () => {
  const handler = 'handler(async ({ input }) => wipe(input));';
  const guard = ".use(requireAdmin(adminGuard, 'wallet', 'adjust'))";
  for (const setup of [
    `const staff = os.admin; export const r = staff.wipe.${handler}`,
    `const { admin: staff } = os; export const r = staff.wipe.${handler}`,
    `const os = implement(contract.admin).$context(); export const r = os.wipe.${handler}`,
    `const staff = os.admin!; export const r = (staff as Staff).wipe.${handler}`,
    `const staff = os['admin']; export const r = staff.wipe.${handler}`,
  ]) {
    const reports = lint('admin-guard-first', ROUTER, setup);
    assert.equal(reports.length, 1, setup);
    assert.match(reports[0], /wipe handler does not call adminGuard/);
  }
  for (const setup of [
    `const staff = os.admin${guard}; export const r = staff.wipe.${handler}`,
    `const { chat } = contract; const os = implement(chat).use(errors); export const r = os.wipe${guard}.${handler}`,
    `const os = implement(contract).use(errors); export const r = os.admin.wipe${guard}.${handler}`,
  ]) {
    assert.deepEqual(lint('admin-guard-first', ROUTER, setup), [], setup);
  }
});

test('admin-guard-first follows a named requireAdmin', () => {
  const can = "const canView = requireAdmin(adminGuard, 'wallet', 'view'); export const r = os.";
  const handler = 'handler(async ({ input }) => list(input));';
  assert.deepEqual(
    lint('admin-guard-first', ROUTER, `${can}admin.list.use(canView).${handler}`),
    [],
  );
  assert.match(
    lint('admin-guard-first', ROUTER, `${can}list.use(audit).use(canView).${handler}`)[0],
    /list route runs another middleware before requireAdmin/,
  );
  assert.match(
    lint(
      'admin-guard-first',
      ROUTER,
      `const canView = audit; ${can.split('; ')[1]}admin.list.use(canView).${handler}`,
    )[0],
    /admin\.list handler does not call adminGuard/,
  );
});

test('admin-guard-first reads an alias in its own scope', () => {
  const player = 'const s = os.player; return s.list.handler(async () => list());';
  const staff = 'const s = os.admin; return s.wipe.handler(async () => wipe());';
  for (const code of [
    `function a() { ${player} } function b() { ${staff} }`,
    `function b() { ${staff} } function a() { ${player} }`,
    `const s = os.player; function b() { ${staff} } export const r = s.list.handler(async () => list());`,
  ]) {
    const reports = lint('admin-guard-first', ROUTER, code);
    assert.equal(reports.length, 1, code);
    assert.match(reports[0], /admin\.wipe handler does not call adminGuard/);
  }
});

test('admin-guard-first refuses to hand only the admin part of a contract to a group router', () => {
  for (const part of ['os.admin', 'staff']) {
    const code = `const staff = os.admin; export const r = walletRouter(${part}, deps, adminGuard);`;
    assert.match(
      lint('admin-guard-first', ROUTER, code)[0],
      /walletRouter receives only the admin/,
    );
  }
  const whole = 'export const r = walletRouter(os, deps, adminGuard);';
  assert.deepEqual(lint('admin-guard-first', ROUTER, whole), []);
});

test('admin-guard-first lets a guarded handler pass the admin caller to a helper', () => {
  const code = `export const r = os.revoke
  .use(requireAdmin(adminGuard, 'sessions', 'revoke'))
  .handler(({ context }) => revoke(actorFields(context.admin)));`;
  assert.deepEqual(lint('admin-guard-first', ROUTER, code), []);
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

const GROUP = 'packages/core/src/wallet/service/withdrawal';

test('file-matches-export accepts the main export in any case and its create factory', () => {
  const use = 'export const approveWithdrawal = () => 1;\nexport type Input = 1;\n';
  assert.deepEqual(lint('file-matches-export', `${GROUP}/approve-withdrawal.ts`, use), []);
  const port = 'class WithdrawalPort {}\nexport { WithdrawalPort };\n';
  assert.deepEqual(lint('file-matches-export', `${GROUP}/withdrawal-port.ts`, port), []);
  const factory = 'export function createLockReader() {}\n';
  assert.deepEqual(lint('file-matches-export', `${GROUP}/lock-reader.ts`, factory), []);
  const constant = 'export const QUEUE_LOCK = 1;\n';
  assert.deepEqual(lint('file-matches-export', `${GROUP}/queue-lock.ts`, constant), []);
  for (const name of ['deps.ts', 'withdrawal.errors.ts', 'withdrawal.types.ts']) {
    assert.deepEqual(lint('file-matches-export', `${GROUP}/${name}`, 'export type D = 1;\n'), []);
  }
  const flat = 'packages/core/src/wallet/service/wallet.service.ts';
  assert.deepEqual(lint('file-matches-export', flat, 'export const other = 1;\n'), []);
});

test('file-matches-export refuses a file named after nothing it exports', () => {
  const source = 'export const rejectWithdrawal = () => 1;\n';
  const [message] = lint('file-matches-export', `${GROUP}/approve-withdrawal.ts`, source);
  assert.match(message, /exports none of approveWithdrawal, ApproveWithdrawal, APPROVE_WITHDRAWAL/);
  const [grouped] = lint('file-matches-export', `${GROUP}/deposit.mappers.ts`, source);
  assert.match(grouped, /Rename it to withdrawal\.mappers\.ts/);
});

test('error-class-in-errors-file refuses classes and factory errors elsewhere', () => {
  const source = `export class LockLost extends Error {}
export const WithdrawalNotFoundError = makeNotFoundError('Withdrawal');
class Plain extends Base {}
`;
  const reports = lint('error-class-in-errors-file', `${GROUP}/approve-withdrawal.ts`, source);
  assert.equal(reports.length, 2);
  assert.match(reports[1], /Move it to the \*\.errors\.ts of its group/);
  assert.deepEqual(lint('error-class-in-errors-file', `${GROUP}/withdrawal.errors.ts`, source), []);
});

test('one-class-per-file refuses the second class and leaves error classes out', () => {
  const file = `${GROUP}/withdrawal-queue.ts`;
  const one = 'export class WithdrawalQueue {}\nclass Stop extends Error {}\n';
  assert.deepEqual(lint('one-class-per-file', file, one), []);
  const [message, ...rest] = lint('one-class-per-file', file, `${one}class Other {}\n`);
  assert.equal(rest.length, 0);
  assert.match(message, /already declares the class WithdrawalQueue\. Move Other to its own file/);
});

test('plugin-is-wiring refuses a drizzle import and a query in plugin.ts and wiring/', () => {
  const source = `import { eq } from 'drizzle-orm';
export const wire = (c) => c.get(DRIZZLE).db.select().from(player).where(eq(1, 1));
`;
  for (const file of ['wallet/plugin.ts', 'pam/identity/wiring/session.ts']) {
    const reports = lint('plugin-is-wiring', `packages/core/src/${file}`, source);
    assert.equal(reports.length, 2, file);
    assert.match(reports[1], /\.select\(\) puts a query in .*Move the query to a function/);
  }
});

test('plugin-is-wiring accepts passing the database on and a type import', () => {
  const source = `import type { SQL } from 'drizzle-orm';
export const wire = (c) => {
  seen.delete(c.db);
  return new WalletService(c.get(DRIZZLE).db);
};
`;
  assert.deepEqual(lint('plugin-is-wiring', 'packages/core/src/wallet/plugin.ts', source), []);
  assert.deepEqual(lint('plugin-is-wiring', `${GROUP}/list-withdrawals.ts`, 'db.select();\n'), []);
});
