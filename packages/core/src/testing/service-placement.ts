import { isRemoteModule, type RemoteDomain } from '../server/plugin-host/remote-modules.js';
import {
  createServiceDefinition,
  type ExtensionEntry,
  type ServiceDefinition,
} from '../server/plugin-host/service-placement.js';

export function servicesByHome<const S extends readonly [string, ...string[]]>(
  extensions: readonly ExtensionEntry[],
  spec: { services: S; homeOf: (id: string) => S[number]; remote?: readonly RemoteDomain[] },
): ServiceDefinition<S[number]> {
  return createServiceDefinition(extensions, {
    services: spec.services,
    placement: Object.fromEntries(
      extensions
        .filter((e) => e.kind !== 'infra' && !isRemoteModule(e.id))
        .map((e) => [e.id, spec.homeOf(e.id)]),
    ),
    ...(spec.remote ? { remote: spec.remote } : {}),
  });
}
