import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  appendExtension,
  newExtensionsConfig,
} from '../../packages/core/generators/src/register-extension.ts';

test('an overlay is registered after corePlugins so its binding wins', () => {
  const src = [
    "import { corePlugins, defineExtensions } from '@openora/core/server';",
    '',
    'export const extensions = defineExtensions([...corePlugins()]);',
    '',
  ].join('\n');
  assert.equal(
    appendExtension(src, 'kyc-overlay', './extensions/kyc-overlay/plugin.ts'),
    [
      "import { corePlugins, defineExtensions } from '@openora/core/server';",
      '',
      'export const extensions = defineExtensions([',
      '  ...corePlugins(),',
      "  { id: 'kyc-overlay', path: './extensions/kyc-overlay/plugin.ts' },",
      ']);',
      '',
    ].join('\n'),
  );
});

test('a module is appended as the last entry of a multi-line list', () => {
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

test('a filtered corePlugins list keeps its inner brackets', () => {
  const src =
    "export const extensions = defineExtensions([...corePlugins().filter((p) => !['chat'].includes(p.id))]);\n";
  assert.equal(
    appendExtension(src, 'x', './x.ts'),
    [
      'export const extensions = defineExtensions([',
      "  ...corePlugins().filter((p) => !['chat'].includes(p.id)),",
      "  { id: 'x', path: './x.ts' },",
      ']);',
      '',
    ].join('\n'),
  );
});

test('an empty list gets the entry on its own line', () => {
  assert.equal(
    appendExtension('export const extensions = [];\n', 'x', './x.ts'),
    "export const extensions = [\n  { id: 'x', path: './x.ts' },\n];\n",
  );
});

test('a new config file carries only the list', () => {
  assert.equal(
    newExtensionsConfig('x', './x.ts'),
    "export const extensions = [\n  { id: 'x', path: './x.ts' },\n];\n",
  );
});
