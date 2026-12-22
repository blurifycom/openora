import { MONEY_MODULE_IDS, MONEY_TX_BOUND_PORTS, type TokenCatalog } from '@openora/core/contracts';
import type { Plugin } from './define-plugin.js';
import type { PluginEntry } from './load-plugins.js';

export const REMOTE_DOMAIN_NAMES = ['chat', 'money'] as const;

export type RemoteDomain = (typeof REMOTE_DOMAIN_NAMES)[number];

export const REMOTE_DOMAINS = {
  chat: { env: 'CHAT_SERVICE_URL', module: 'chat-remote', roots: ['chat'] },
  money: { env: 'MONEY_SERVICE_URL', module: 'money-remote', roots: MONEY_MODULE_IDS },
} as const satisfies Record<
  RemoteDomain,
  { env: string; module: string; roots: readonly string[] }
>;

export type RemoteModuleId = (typeof REMOTE_DOMAINS)[RemoteDomain]['module'];
type RemoteDomainEnv = (typeof REMOTE_DOMAINS)[RemoteDomain]['env'];

const REMOTE_MODULE_IDS: ReadonlySet<string> = new Set(
  REMOTE_DOMAIN_NAMES.map((domain) => REMOTE_DOMAINS[domain].module),
);

export function isRemoteModule(id: string): boolean {
  return REMOTE_MODULE_IDS.has(id);
}

export class RemoteDomainSelfRefusal extends Error {
  override readonly name = 'RemoteDomainSelfRefusal';
}

export type RemoteModulesResult = {
  entries: readonly PluginEntry[];
  dropped: { env: RemoteDomainEnv; modules: string[] }[];
};

export function dependentsOf<C extends TokenCatalog>(
  plugins: readonly Plugin<C>[],
  domains: readonly RemoteDomain[],
): Map<string, RemoteDomain> {
  const roots = domains.flatMap((domain) =>
    REMOTE_DOMAINS[domain].roots.map((root) => [root, domain] as const),
  );
  return withDependents(plugins, new Map<string, RemoteDomain>(roots));
}

function withDependents<C extends TokenCatalog>(
  plugins: readonly Plugin<C>[],
  dropped: Map<string, RemoteDomain>,
): Map<string, RemoteDomain> {
  const grown = plugins.reduce((known, plugin) => {
    const cause = known.has(plugin.id)
      ? undefined
      : plugin.dependsOn?.map((id) => known.get(id)).find(Boolean);
    return cause ? new Map([...known, [plugin.id, cause] as const]) : known;
  }, dropped);
  return grown.size === dropped.size ? dropped : withDependents(plugins, grown);
}

export async function withoutRemoteModules<C extends TokenCatalog>(
  entries: readonly PluginEntry[],
  readPlugin: (entry: PluginEntry) => Promise<Plugin<C>>,
  env: NodeJS.ProcessEnv = process.env,
): Promise<RemoteModulesResult> {
  const domains = REMOTE_DOMAIN_NAMES.filter((domain) => env[REMOTE_DOMAINS[domain].env]);
  if (domains.length === 0) {
    return { entries, dropped: [] };
  }
  const plugins = await Promise.all(entries.map(readPlugin));
  const dropped = dependentsOf(plugins, domains);
  if (domains.includes('money')) {
    refuseTxBoundMoneyPorts(plugins.filter((plugin) => !dropped.has(plugin.id)));
  }
  return {
    entries: entries.filter((entry) => !dropped.has(entry.id)),
    dropped: domains.map((domain) => ({
      env: REMOTE_DOMAINS[domain].env,
      modules: entries.filter((e) => dropped.get(e.id) === domain).map((e) => e.id),
    })),
  };
}

export function refuseTxBoundMoneyPorts<C extends TokenCatalog>(kept: readonly Plugin<C>[]): void {
  const offenders = kept.flatMap((plugin) =>
    (plugin.requiresPorts ?? [])
      .filter((token) => MONEY_TX_BOUND_PORTS.includes(token))
      .map((token) => `${plugin.id} requires ${token.description ?? 'a port'}`),
  );
  if (offenders.length > 0) {
    throw new Error(
      `MONEY_SERVICE_URL is set, but ${offenders.join('; ')}: that port takes the caller's ` +
        'transaction and cannot be reached over the network. Run the module in the money ' +
        'service, or move it to a port money-remote binds.',
    );
  }
}
