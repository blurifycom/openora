import { MONEY_MODULE_IDS, MONEY_TX_BOUND_PORTS, type TokenCatalog } from '@openora/core/contracts';
import type { Plugin } from './define-plugin.js';
import type { PluginEntry } from './load-plugins.js';

export const REMOTE_DOMAINS = {
  chat: { env: 'CHAT_SERVICE_URL', module: 'chat-remote', roots: ['chat'] },
  money: { env: 'MONEY_SERVICE_URL', module: 'money-remote', roots: MONEY_MODULE_IDS },
} as const;

export type RemoteDomain = keyof typeof REMOTE_DOMAINS;
export type RemoteModuleId = (typeof REMOTE_DOMAINS)[RemoteDomain]['module'];
type RemoteDomainEnv = (typeof REMOTE_DOMAINS)[RemoteDomain]['env'];

export const REMOTE_DOMAIN_NAMES = ['chat', 'money'] as const satisfies readonly RemoteDomain[];

const REMOTE_MODULE_IDS: ReadonlySet<string> = new Set(
  REMOTE_DOMAIN_NAMES.map((domain) => REMOTE_DOMAINS[domain].module),
);

export function isRemoteModule(id: string): boolean {
  return REMOTE_MODULE_IDS.has(id);
}

const REMOTE_DOMAIN_ROOT_IDS: ReadonlySet<string> = new Set(
  REMOTE_DOMAIN_NAMES.flatMap((domain): readonly string[] => REMOTE_DOMAINS[domain].roots),
);

export function isRemoteDomainRoot(id: string): boolean {
  return REMOTE_DOMAIN_ROOT_IDS.has(id);
}

export type RemoteModulesResult = {
  entries: readonly PluginEntry[];
  dropped: { env: RemoteDomainEnv; modules: string[] }[];
};

export function dependentsOf<C extends TokenCatalog>(
  plugins: readonly Plugin<C>[],
  domains: readonly RemoteDomain[],
): Map<string, RemoteDomain> {
  const dropped = new Map<string, RemoteDomain>();
  for (const domain of domains) {
    for (const root of REMOTE_DOMAINS[domain].roots) {
      dropped.set(root, domain);
    }
  }
  let grew = true;
  while (grew) {
    grew = false;
    for (const plugin of plugins) {
      if (dropped.has(plugin.id)) {
        continue;
      }
      const cause = plugin.dependsOn?.map((id) => dropped.get(id)).find(Boolean);
      if (cause) {
        dropped.set(plugin.id, cause);
        grew = true;
      }
    }
  }
  return dropped;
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
