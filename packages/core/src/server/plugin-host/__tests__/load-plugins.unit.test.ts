import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { afterAll, describe, expect, it } from 'vitest';
import type { TokenCatalog } from '@openora/core/contracts';
import { createContainer } from '../../kernel/index.js';
import type { Plugin } from '../define-plugin.js';
import { loadPlugins, topoSort, type PluginEntry } from '../load-plugins.js';

const plugin = (id: string, dependsOn: string[] = []): Plugin<TokenCatalog> => ({
  id,
  dependsOn,
  register: () => undefined,
});

const ids = (plugins: readonly Plugin<TokenCatalog>[]) => plugins.map((p) => p.id);

describe('topoSort', () => {
  it('returns an empty list for no plugins', () => {
    expect(topoSort([])).toEqual([]);
  });

  it('keeps the list order when nothing depends on anything', () => {
    expect(ids(topoSort([plugin('c'), plugin('a'), plugin('b')]))).toEqual(['c', 'a', 'b']);
  });

  it('puts a dependency before the plugin that needs it', () => {
    expect(ids(topoSort([plugin('wallet', ['identity']), plugin('identity')]))).toEqual([
      'identity',
      'wallet',
    ]);
  });

  it('places a diamond dependency once', () => {
    const sorted = ids(
      topoSort([
        plugin('top', ['left', 'right']),
        plugin('left', ['base']),
        plugin('right', ['base']),
        plugin('base'),
      ]),
    );
    expect(sorted).toEqual(['base', 'left', 'right', 'top']);
  });

  it.each([
    ['a self dependency', [plugin('a', ['a'])], 'a -> a'],
    ['a two cycle', [plugin('a', ['b']), plugin('b', ['a'])], 'a -> b -> a'],
    [
      'a three cycle',
      [plugin('a', ['b']), plugin('b', ['c']), plugin('c', ['a'])],
      'a -> b -> c -> a',
    ],
    [
      'a cycle below an acyclic root',
      [plugin('root', ['a']), plugin('a', ['b']), plugin('b', ['a'])],
      'root -> a -> b -> a',
    ],
  ])('refuses %s and names the path', (_name, plugins, path) => {
    expect(() => topoSort(plugins)).toThrow(`Circular plugin dependency: ${path}`);
  });

  it('refuses a dependency that is not registered', () => {
    expect(() => topoSort([plugin('wallet', ['identity'])])).toThrow(
      'Plugin "wallet" depends on "identity" which is not registered',
    );
  });

  it('orders any acyclic graph so every dependency comes first, whatever the input order', () => {
    const graph = fc.integer({ min: 1, max: 8 }).chain((size) =>
      fc.tuple(
        fc.constant(size),
        fc.array(fc.array(fc.nat({ max: size - 1 }), { maxLength: 3 }), {
          minLength: size,
          maxLength: size,
        }),
      ),
    );
    fc.assert(
      fc.property(graph, fc.nat(), ([size, deps], seed) => {
        const plugins = Array.from({ length: size }, (_, index) =>
          plugin(
            `p${index}`,
            (deps[index] ?? []).filter((dep) => dep < index).map((dep) => `p${dep}`),
          ),
        );
        const shuffled = [...plugins].sort(
          (a, b) => ((a.id.charCodeAt(1) * 31 + seed) % 7) - ((b.id.charCodeAt(1) * 31 + seed) % 7),
        );
        const sorted = topoSort(shuffled);
        expect([...ids(sorted)].sort()).toEqual([...ids(plugins)].sort());
        const position = new Map(sorted.map((p, index) => [p.id, index]));
        for (const p of sorted) {
          for (const dep of p.dependsOn ?? []) {
            expect(position.get(dep) ?? Infinity).toBeLessThan(position.get(p.id) ?? -1);
          }
        }
      }),
    );
  });
});

const PORT = Symbol.for('load-plugins-test.PORT');
const dir = mkdtempSync(join(tmpdir(), 'load-plugins-'));

function binderOf(id: string, bindsPorts?: string): PluginEntry {
  const path = join(dir, `${id}.mjs`);
  const declared = bindsPorts === undefined ? '' : ` bindsPorts: [Symbol.for('${bindsPorts}')],`;
  writeFileSync(
    path,
    `export default { id: '${id}',${declared} register: (ctx) => ctx.provide(Symbol.for('load-plugins-test.PORT'), () => '${id}') };`,
  );
  return { id, path };
}

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('loadPlugins with an install order', () => {
  const loaded = [binderOf('w'), binderOf('z')];

  it('registers the loaded modules in the install order it is given', async () => {
    const container = createContainer();
    const registry = await loadPlugins(loaded, container, {
      requiredPorts: 'defer',
      order: ['z', 'y', 'w'],
    });
    expect(registry.registrationOrder()).toEqual(['z', 'w']);
    expect(container.get(PORT as never)).toBe('w');
  });

  it('refuses an install order that leaves out a loaded module', async () => {
    await expect(
      loadPlugins(loaded, createContainer(), { requiredPorts: 'defer', order: ['z'] }),
    ).rejects.toThrow(/registration order has no w/);
  });
});

describe('loadPlugins with declared port binders', () => {
  it('registers a plugin that binds only the ports it declares', async () => {
    const container = createContainer();
    await loadPlugins([binderOf('declared', 'load-plugins-test.PORT')], container, {
      requiredPorts: 'defer',
    });
    expect(container.get(PORT as never)).toBe('declared');
  });

  it('refuses a plugin that binds a port its bindsPorts leaves out', async () => {
    await expect(
      loadPlugins([binderOf('undeclared', 'load-plugins-test.OTHER')], createContainer(), {
        requiredPorts: 'defer',
      }),
    ).rejects.toThrow(/Plugin "undeclared" binds load-plugins-test.PORT, which its `bindsPorts`/);
  });
});
