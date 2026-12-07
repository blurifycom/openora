import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  appendExtension,
  assertExtensionList,
  extensionsDir,
  placementKey,
  registerExtension,
} from '../../packages/core/generators/src/register-extension.ts';

const urlPath = (rel) => `fileURLToPath(new URL('${rel}', import.meta.url))`;

test('an overlay is registered after corePlugins with an absolute path', () => {
  const src = [
    "import { corePlugins, defineExtensions } from '@openora/core/server';",
    '',
    'export const extensions = defineExtensions([...corePlugins()]);',
    '',
  ].join('\n');
  assert.equal(
    appendExtension(src, 'kyc-overlay', './extensions/kyc-overlay/plugin.ts'),
    [
      "import { fileURLToPath } from 'node:url';",
      "import { corePlugins, defineExtensions } from '@openora/core/server';",
      '',
      'export const extensions = defineExtensions([',
      '  ...corePlugins(),',
      `  { id: 'kyc-overlay', path: ${urlPath('./extensions/kyc-overlay/plugin.ts')} },`,
      ']);',
      '',
    ].join('\n'),
  );
});

test('a file already importing fileURLToPath is not given a second import', () => {
  const src = [
    "import { fileURLToPath } from 'node:url';",
    `export const extensions = [{ id: 'a', path: ${urlPath('./a.ts')} }];`,
    '',
  ].join('\n');
  assert.equal(
    appendExtension(src, 'b', './b.ts'),
    [
      "import { fileURLToPath } from 'node:url';",
      'export const extensions = [',
      `  { id: 'a', path: ${urlPath('./a.ts')} },`,
      `  { id: 'b', path: ${urlPath('./b.ts')} },`,
      '];',
      '',
    ].join('\n'),
  );
});

test('a module is appended as the last entry of a multi-line list of literal paths', () => {
  const src = [
    'export const extensions = defineExtensions([',
    "  { id: 'audit', path: './a.js' },",
    "  { id: 'iam', path: './b.js' },",
    ']);',
    '',
    'export const services = defineServices(extensions, {',
    "  services: ['api'],",
    '});',
    '',
  ].join('\n');
  assert.equal(
    appendExtension(src, 'wallet', './w.js'),
    [
      'export const extensions = defineExtensions([',
      "  { id: 'audit', path: './a.js' },",
      "  { id: 'iam', path: './b.js' },",
      "  { id: 'wallet', path: './w.js' },",
      ']);',
      '',
      'export const services = defineServices(extensions, {',
      "  services: ['api'],",
      '});',
      '',
    ].join('\n'),
  );
});

test('the comma goes after the last entry, not into its trailing comment', () => {
  const src = [
    'export const extensions = [',
    "  { id: 'audit', path: './a.js' },",
    "  { id: 'iam', path: './b.js' } // keep last",
    '];',
    '',
  ].join('\n');
  assert.equal(
    appendExtension(src, 'x', './x.js'),
    [
      'export const extensions = [',
      "  { id: 'audit', path: './a.js' },",
      "  { id: 'iam', path: './b.js' }, // keep last",
      "  { id: 'x', path: './x.js' },",
      '];',
      '',
    ].join('\n'),
  );
});

test('a ] inside a string or a comment does not close the list', () => {
  const src = [
    'export const extensions = [',
    "  { id: 'odd', path: './odd]dir/plugin.js' }, // ] not the end",
    '];',
    '',
  ].join('\n');
  assert.equal(
    appendExtension(src, 'x', './x.js'),
    [
      'export const extensions = [',
      "  { id: 'odd', path: './odd]dir/plugin.js' }, // ] not the end",
      "  { id: 'x', path: './x.js' },",
      '];',
      '',
    ].join('\n'),
  );
});

test('a first item on the [ line of a multi-line list is reflowed onto its own line', () => {
  const src = 'export const extensions = defineExtensions([...corePlugins(),\n]);\n';
  assert.equal(
    appendExtension(src, 'x', './x.ts'),
    [
      "import { fileURLToPath } from 'node:url';",
      'export const extensions = defineExtensions([',
      '  ...corePlugins(),',
      `  { id: 'x', path: ${urlPath('./x.ts')} },`,
      ']);',
      '',
    ].join('\n'),
  );
});

test('a filtered corePlugins list keeps its inner brackets', () => {
  const src =
    "export const extensions = defineExtensions([...corePlugins().filter((p) => !['chat'].includes(p.id))]);\n";
  assert.equal(
    appendExtension(src, 'x', './x.ts'),
    [
      "import { fileURLToPath } from 'node:url';",
      'export const extensions = defineExtensions([',
      "  ...corePlugins().filter((p) => !['chat'].includes(p.id)),",
      `  { id: 'x', path: ${urlPath('./x.ts')} },`,
      ']);',
      '',
    ].join('\n'),
  );
});

test('a config without a literal list is refused before anything is written', () => {
  assert.throws(
    () => assertExtensionList('export const extensions = load();\n'),
    /has no `export const extensions = \[\.\.\.\]` list/,
  );
});

const consumerConfig = (services = "  services: ['api', 'chat'],") =>
  [
    "import { corePlugins, defineExtensions, defineServices } from '@openora/core/server';",
    '',
    'export const extensions = defineExtensions([...corePlugins()]);',
    '',
    'export const services = defineServices(extensions, {',
    services,
    '  placement: {',
    "    audit: 'api',",
    "    wallet: 'money',",
    "    'chat-commands': 'chat',",
    '  },',
    '});',
    '',
  ].join('\n');

const consumerRepo = (config = consumerConfig()) => {
  const root = mkdtempSync(join(tmpdir(), 'gen-register-extension-'));
  mkdirSync(join(root, 'apps', 'api', 'src', 'extensions'), { recursive: true });
  writeFileSync(join(root, 'apps', 'api', 'src', 'extensions.config.ts'), config);
  return root;
};

const configFile = (root) => join(root, 'apps', 'api', 'src', 'extensions.config.ts');

const placementOf = (root, key) =>
  new RegExp(`\\n    ${key}: '([^']+)',`).exec(readFileSync(configFile(root), 'utf8'))?.[1];

test('a consumer overlay lands in the api app config, next to its extensions dir', (t) => {
  const root = consumerRepo();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(extensionsDir(root), join('apps', 'api', 'src', 'extensions'));
  registerExtension(root, 'kyc-overlay', './extensions/kyc-overlay/plugin.ts');
  assert.equal(existsSync(join(root, 'extensions.config.ts')), false);
  assert.equal(
    readFileSync(join(root, 'apps', 'api', 'src', 'extensions.config.ts'), 'utf8'),
    [
      "import { fileURLToPath } from 'node:url';",
      "import { corePlugins, defineExtensions, defineServices } from '@openora/core/server';",
      '',
      'export const extensions = defineExtensions([',
      '  ...corePlugins(),',
      `  { id: 'kyc-overlay', path: ${urlPath('./extensions/kyc-overlay/plugin.ts')} },`,
      ']);',
      '',
      'export const services = defineServices(extensions, {',
      "  services: ['api', 'chat'],",
      '  placement: {',
      "    'kyc-overlay': 'api',",
      "    audit: 'api',",
      "    wallet: 'money',",
      "    'chat-commands': 'chat',",
      '  },',
      '});',
      '',
    ].join('\n'),
  );
});

test('an overlay that depends on a placed module lands on that module service', (t) => {
  const root = consumerRepo();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(
    registerExtension(root, 'psp-adapter', './extensions/psp-adapter/plugin.ts', 'wallet'),
    `registered 'psp-adapter' in ${configFile(root)}, placed on the 'money' service`,
  );
  assert.equal(placementOf(root, "'psp-adapter'"), 'money');
});

test('a quoted dependsOn key in placement is read as that module service', (t) => {
  const root = consumerRepo();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  registerExtension(root, 'cmd-overlay', './extensions/cmd-overlay/plugin.ts', 'chat-commands');
  assert.equal(placementOf(root, "'cmd-overlay'"), 'chat');
});

test('an overlay whose dependsOn target has no placement is refused before any write', (t) => {
  const root = consumerRepo();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const before = readFileSync(configFile(root), 'utf8');
  assert.throws(
    () => registerExtension(root, 'kyc-adapter', './extensions/kyc-adapter/plugin.ts', 'kyc'),
    /has no placement for 'kyc', which the overlay depends on/,
  );
  assert.equal(readFileSync(configFile(root), 'utf8'), before);
});

test('a defineServices config whose first service cannot be read is refused before any write', (t) => {
  const config = consumerConfig('  services: ["api", "chat"],');
  const root = consumerRepo(config);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const refusal = /calls defineServices\( but the generator cannot read its first service/;
  assert.throws(() => assertExtensionList(config), refusal);
  assert.throws(() => registerExtension(root, 'x', './extensions/x/plugin.ts', 'wallet'), refusal);
  assert.equal(readFileSync(configFile(root), 'utf8'), config);
});

test('a defineServices config without a placement object is refused', () => {
  assert.throws(
    () =>
      assertExtensionList(
        "export const extensions = [];\nexport const services = defineServices(extensions, { services: ['api'] });\n",
      ),
    /cannot read its first service or its placement object/,
  );
});

test('a repo without an extensions config is refused and no file is created', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'gen-register-extension-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.throws(
    () => registerExtension(root, 'x', './extensions/x/plugin.ts'),
    /No extensions.config.ts at extensions.config.ts or apps\/api\/src\/extensions.config.ts/,
  );
  assert.equal(existsSync(join(root, 'extensions.config.ts')), false);
});

test('a module id that is a valid identifier is written unquoted', () => {
  assert.equal(placementKey('foo'), 'foo');
  assert.equal(placementKey('fooBar2'), 'fooBar2');
});

test('a module id that is not a valid identifier is quoted', () => {
  assert.equal(placementKey('chat-commands'), "'chat-commands'");
  assert.equal(placementKey('2fa'), "'2fa'");
});
