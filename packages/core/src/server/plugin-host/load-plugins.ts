import type { Container } from '../kernel/index.js';
import { foldAsync } from '../kernel/fold-async.js';
import { createLogger } from '../kernel/logger.js';
import type { TokenCatalog } from '@openora/core/contracts';
import type { Plugin, ServiceView } from './define-plugin.js';
import {
  createModuleRegistry,
  type HostModuleRegistry,
  MONOLITH_SERVICE,
} from './module-registry.js';

const logger = createLogger('plugin-host');

export type PluginEntry = {
  id: string;
  path: string;
  kind?: 'module' | 'infra';
  noRoutes?: boolean;
};

export function validateEntries(entries: unknown): asserts entries is readonly PluginEntry[] {
  if (!Array.isArray(entries)) {
    throw new Error(
      `extensions.config.ts must export \`extensions\` as an array of { id, path }. Got ${typeof entries}.`,
    );
  }
  const seen = new Set<string>();
  entries.forEach((entry, i) => {
    const at = `extensions[${i}]`;
    if (typeof entry !== 'object' || entry === null) {
      throw new Error(`${at} must be an object { id, path }. Got ${JSON.stringify(entry)}.`);
    }
    const { id, path } = entry as Record<string, unknown>;
    if (typeof id !== 'string' || id.length === 0) {
      throw new Error(`${at} is missing a non-empty string \`id\`. Got ${JSON.stringify(entry)}.`);
    }
    if (typeof path !== 'string' || path.length === 0) {
      throw new Error(`${at} (id "${id}") is missing a non-empty string \`path\`.`);
    }
    if (seen.has(id)) {
      throw new Error(
        `Duplicate plugin id "${id}" in extensions.config.ts - each id must be unique.`,
      );
    }
    seen.add(id);
  });
}

function assertEntryMatchesPlugin<C extends TokenCatalog>(
  entry: PluginEntry,
  plugin: Plugin<C>,
): void {
  if (entry.id !== plugin.id) {
    throw new Error(
      `Registry entry id "${entry.id}" does not match the plugin's own id "${plugin.id}" ` +
        `(loaded from ${entry.path}).`,
    );
  }
}

export function topoSort<C extends TokenCatalog>(plugins: Plugin<C>[]): Plugin<C>[] {
  const byId = new Map<string, Plugin<C>>(plugins.map((p) => [p.id, p]));
  const addAfterDependencies = (
    sorted: readonly Plugin<C>[],
    plugin: Plugin<C>,
    path: readonly string[],
  ): Plugin<C>[] => {
    if (sorted.some(({ id }) => id === plugin.id)) {
      return [...sorted];
    }
    if (path.includes(plugin.id)) {
      throw new Error(`Circular plugin dependency: ${[...path, plugin.id].join(' -> ')}`);
    }
    const dependencies = (plugin.dependsOn ?? []).reduce<readonly Plugin<C>[]>((known, dep) => {
      const depPlugin = byId.get(dep);
      if (!depPlugin) {
        throw new Error(`Plugin "${plugin.id}" depends on "${dep}" which is not registered`);
      }
      return addAfterDependencies(known, depPlugin, [...path, plugin.id]);
    }, sorted);
    return [...dependencies, plugin];
  };
  return plugins.reduce<Plugin<C>[]>(
    (sorted, plugin) => addAfterDependencies(sorted, plugin, []),
    [],
  );
}

function inInstallOrder<C extends TokenCatalog>(
  plugins: readonly Plugin<C>[],
  order: readonly string[],
): Plugin<C>[] {
  const unordered = plugins.filter((p) => !order.includes(p.id)).map((p) => p.id);
  if (unordered.length > 0) {
    throw new Error(
      `The install's registration order has no ${unordered.join(', ')}, so the service cannot ` +
        'register its modules in the order the monolith does.',
    );
  }
  const byId = new Map(plugins.map((p) => [p.id, p]));
  return order.flatMap((id) => byId.get(id) ?? []);
}

export async function importPlugin<C extends TokenCatalog>(entry: PluginEntry): Promise<Plugin<C>> {
  const mod = (await import(entry.path)) as { default?: Plugin<C> };
  const plugin = mod.default;
  if (!plugin || typeof plugin.register !== 'function') {
    throw new Error(`Plugin at "${entry.path}" does not default-export a valid plugin`);
  }
  assertEntryMatchesPlugin(entry, plugin);
  return plugin;
}

export function serviceView(
  name: string | undefined,
  entries: readonly PluginEntry[],
): ServiceView {
  if (name === undefined) {
    return MONOLITH_SERVICE;
  }
  const served = new Set(entries.filter((e) => !e.noRoutes).map((e) => e.id));
  return { name, serves: (id) => served.has(id) };
}

export async function loadPlugins<C extends TokenCatalog>(
  entries: readonly PluginEntry[],
  container: Container<C>,
  {
    requiredPorts = 'assert',
    service,
    order,
  }: { requiredPorts?: 'assert' | 'defer'; service?: string; order?: readonly string[] } = {},
): Promise<HostModuleRegistry<C>> {
  validateEntries(entries);
  const plugins = await foldAsync(entries, {
    seed: [] as Plugin<C>[],
    step: async (loaded, entry) => [...loaded, await importPlugin<C>(entry)],
  });

  const ordered = order === undefined ? topoSort(plugins) : inInstallOrder(plugins, order);
  const registry = createModuleRegistry<C>(container, serviceView(service, entries));
  for (const entry of entries) {
    if (entry.noRoutes) {
      registry.requireOnly(entry.id);
    }
  }

  for (const plugin of ordered) {
    registry.setOwner(plugin.id);
    await plugin.register(registry);
    registry.setOwner(null);
    assertDeclaredBindings(plugin, registry.boundBy(plugin.id));
    registry.recordRegistration(plugin.id);
  }

  if (requiredPorts === 'assert') {
    assertRequiredPorts(ordered, container);
  }
  for (const { plugin, port, without } of unboundOptionalPorts(ordered, container)) {
    logger.warn({ plugin, port }, `${plugin} runs without ${port}: ${without}`);
  }

  return registry;
}

export function portName(port: symbol) {
  return String(port.description ?? port);
}

function unboundOptionalPorts<C extends TokenCatalog>(
  plugins: Plugin<C>[],
  container: Container<C>,
): { plugin: string; port: string; without: string }[] {
  return plugins.flatMap((plugin) =>
    [...(plugin.optionalPorts ?? []), ...(plugin.controlPorts ?? [])]
      .filter(({ port }) => !container.has(port))
      .map(({ port, without }) => ({ plugin: plugin.id, port: portName(port), without })),
  );
}

export function assertDeclaredBindings<C extends TokenCatalog>(
  plugin: Plugin<C>,
  bound: readonly symbol[],
): void {
  if (plugin.bindsPorts === undefined) {
    return;
  }
  const declared = new Set<symbol>(plugin.bindsPorts);
  const undeclared = [...new Set(bound)].filter((port) => !declared.has(port));
  if (undeclared.length > 0) {
    throw new Error(
      `[plugin-host] Plugin "${plugin.id}" binds ${undeclared.map(portName).join(', ')}, which its ` +
        '`bindsPorts` does not declare. A split service reads `bindsPorts` instead of registering ' +
        'a plugin it does not home, so add each port to `bindsPorts`.',
    );
  }
}

function assertRequiredPorts<C extends TokenCatalog>(
  plugins: Plugin<C>[],
  container: Container<C>,
): void {
  const unbound = plugins.flatMap((plugin) =>
    (plugin.requiresPorts ?? [])
      .filter((token) => !container.has(token))
      .map(
        (token) => `  - plugin "${plugin.id}" requires port ${String(token.description ?? token)}`,
      ),
  );
  if (unbound.length > 0) {
    throw new Error(
      `[plugin-host] Required ports are unbound at boot:\n${unbound.join('\n')}\n` +
        `A domain reaches another domain only through a port the other domain binds. ` +
        `Load the module that binds each port (eg wallet binds WALLET_COMMANDS) or remove the ` +
        `plugin that requires it. See ADR-0024.`,
    );
  }
}
