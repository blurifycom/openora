import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { diffCatalogs, formatFindings } from '../pr/catalog-compat.mjs';

const script = join(dirname(fileURLToPath(import.meta.url)), '../pr/catalog-compat.mjs');

const base = {
  modules: [
    { id: 'a', tables: ['t1', 't2'], routes: ['a.x', 'a.y'] },
    { id: 'b', tables: ['t3'], routes: ['b.z'] },
  ],
  events: ['e.one', 'e.two'],
  adapters: [{ token: 'PAY', methods: ['charge', 'refund'] }],
  config: { fields: [{ key: 'k1' }, { key: 'k2' }] },
  agentActions: [{ id: 'act.one' }],
  schemas: [
    {
      name: 'Payload',
      fields: [
        { name: 'kept', type: 'string', optional: false },
        { name: 'loose', type: 'string', optional: true },
        { name: 'retyped', type: 'string', optional: false },
        { name: 'gone', type: 'number', optional: false },
      ],
    },
  ],
};

const head = {
  modules: [{ id: 'a', tables: ['t1'], routes: ['a.x', 'a.new'] }],
  events: ['e.one', 'e.three'],
  adapters: [{ token: 'PAY', methods: ['charge', 'capture'] }],
  config: { fields: [{ key: 'k2' }] },
  agentActions: [],
  schemas: [
    {
      name: 'Payload',
      fields: [
        { name: 'kept', type: 'string', optional: false },
        { name: 'loose', type: 'string', optional: false },
        { name: 'retyped', type: 'number', optional: false },
      ],
    },
  ],
};

const kinds = (findings) => findings.map((finding) => `${finding.kind} ${finding.subject}`).sort();

test('additions alone produce no findings', () => {
  const grown = {
    modules: [...base.modules, { id: 'c', tables: [], routes: ['c.q'] }],
    events: [...base.events, 'e.new'],
    adapters: [{ token: 'PAY', methods: ['charge', 'refund', 'capture'] }],
    config: { fields: [...base.config.fields, { key: 'k3' }] },
    agentActions: [...base.agentActions, { id: 'act.two' }],
    schemas: [
      {
        name: 'Payload',
        fields: [...base.schemas[0].fields, { name: 'extra', type: 'string', optional: true }],
      },
    ],
  };
  assert.deepEqual(diffCatalogs(base, grown), []);
  assert.equal(formatFindings([]), 'catalog-compat: no removed or narrowed surface.\n');
});

test('removed modules, routes, tables, events, ports, config fields and actions are findings', () => {
  assert.deepEqual(kinds(diffCatalogs(base, head)), [
    'action-removed act.one',
    'adapter-method-removed PAY.refund',
    'config-field-removed k1',
    'event-removed e.two',
    'module-removed b',
    'route-removed a.y',
    'route-removed b.z',
    'schema-field-removed Payload.gone',
    'schema-field-required Payload.loose',
    'schema-field-type-changed Payload.retyped',
    'table-removed a.t2',
    'table-removed b.t3',
  ]);
});

test('a removed adapter port is a finding of its own', () => {
  const findings = diffCatalogs(base, { ...head, adapters: [] });
  assert.ok(
    findings.some((finding) => finding.kind === 'adapter-removed' && finding.subject === 'PAY'),
  );
});

test('a schema field type change reports both types', () => {
  const finding = diffCatalogs(base, head).find(
    (item) => item.kind === 'schema-field-type-changed',
  );
  assert.equal(finding.detail, 'string to number');
  assert.match(
    formatFindings([finding]),
    /- schema-field-type-changed: Payload.retyped \(string to number\)/,
  );
});

test('the CLI fails on findings without the semver:major label and passes with it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'catalog-compat-'));
  try {
    const basePath = join(dir, 'base.json');
    const headPath = join(dir, 'head.json');
    const labelsPath = join(dir, 'labels.json');
    writeFileSync(basePath, JSON.stringify(base));
    writeFileSync(headPath, JSON.stringify(head));
    writeFileSync(labelsPath, JSON.stringify([{ name: 'semver:minor' }]));
    const args = ['--base', basePath, '--head', headPath, '--labels', labelsPath];
    const failed = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
    assert.equal(failed.status, 1);
    assert.match(failed.stdout, /module-removed: b/);
    writeFileSync(labelsPath, JSON.stringify([{ name: 'semver:major' }]));
    const passed = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
    assert.equal(passed.status, 0);
    assert.match(passed.stdout, /module-removed: b/);
    const broken = spawnSync(process.execPath, [script, '--base', basePath], { encoding: 'utf8' });
    assert.equal(broken.status, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
