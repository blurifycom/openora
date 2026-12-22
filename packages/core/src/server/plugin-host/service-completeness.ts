import type { TokenCatalog } from '@openora/core/contracts';
import { portName } from './load-plugins.js';
import type { RemoteDomain } from './remote-modules.js';
import type { ServicePlan } from './service-selection.js';

type Finding =
  | { kind: 'required'; owner: string; port: string; binders: readonly string[] }
  | { kind: 'control'; owner: string; port: string; boundBy: string; without: string }
  | {
      kind: 'dropped-control';
      owner: string;
      port: string;
      boundBy: string;
      domain: RemoteDomain;
      without: string;
    }
  | { kind: 'unknown-control'; owner: string; port: string; without: string }
  | { kind: 'reordered'; port: string; resolved: string; registeredLast: string }
  | {
      kind: 'overridden';
      owners: readonly string[];
      port: string;
      resolved: string;
      domain: RemoteDomain | undefined;
    };

function findingLine(finding: Finding) {
  switch (finding.kind) {
    case 'required':
      return finding.binders.length === 0
        ? ` - ${finding.owner} requires ${finding.port}, which no module in the plugin list binds`
        : ` - ${finding.owner} requires ${finding.port} (bound by ${finding.binders.join(', ')}, which left it unbound here)`;
    case 'control':
      return ` - ${finding.owner} runs without ${finding.port} (bound by ${finding.boundBy}): ${finding.without}`;
    case 'dropped-control':
      return ` - ${finding.owner} runs without ${finding.port} (bound by ${finding.boundBy}, which is not loaded because it depends on the ${finding.domain} modules this service reaches remotely): ${finding.without}`;
    case 'unknown-control':
      return ` - ${finding.owner} runs without ${finding.port}, and a module that failed to register may bind it: ${finding.without}`;
    case 'reordered':
      return ` - ${finding.port} resolves to ${finding.registeredLast} here, but the install resolves it to ${finding.resolved}: the service registered its modules out of the install's order`;
    case 'overridden':
      return finding.domain === undefined
        ? ` - ${finding.owners.join(', ')} binds ${finding.port}, but the install resolves it to ${finding.resolved}, which is not loaded`
        : ` - ${finding.owners.join(', ')} binds ${finding.port}, but the install resolves it to ${finding.resolved}, which is not loaded because it depends on the ${finding.domain} modules this service reaches remotely`;
  }
}

export async function assertServiceComplete<C extends TokenCatalog>(
  plan: ServicePlan<C>,
  registered: readonly string[],
) {
  const {
    selection,
    plugins,
    binders,
    droppedBinders,
    resolvedBinders,
    replaced,
    dropped,
    failed,
  } = plan;
  const findings: Finding[] = [];
  const loadedIds = new Set(plan.entries.map((e) => e.id));
  for (const [port, resolved] of resolvedBinders) {
    const owners = (binders.get(port) ?? []).filter((id) => loadedIds.has(id));
    if (owners.length > 0 && !replaced.has(port) && !loadedIds.has(resolved)) {
      findings.push({
        kind: 'overridden',
        owners,
        port: portName(port),
        resolved,
        domain: dropped.get(resolved),
      });
    }
    const registeredLast = registered.filter((id) => owners.includes(id)).at(-1);
    if (
      !replaced.has(port) &&
      loadedIds.has(resolved) &&
      registeredLast !== undefined &&
      registeredLast !== resolved
    ) {
      findings.push({ kind: 'reordered', port: portName(port), resolved, registeredLast });
    }
  }
  for (const entry of plan.entries) {
    for (const port of plugins.get(entry.id)?.requiresPorts ?? []) {
      if (!selection.isBound(port)) {
        findings.push({
          kind: 'required',
          owner: entry.id,
          port: portName(port),
          binders: binders.get(port) ?? [],
        });
      }
    }
  }
  const controls = [
    ...plan.entries.flatMap((entry) =>
      (plugins.get(entry.id)?.controlPorts ?? [])
        .filter((c) => !(c.routesOnly && entry.noRoutes))
        .map((c) => ({ ...c, owner: entry.id })),
    ),
    ...selection.hostControls,
  ];
  for (const { owner, port, without, boundBy } of controls) {
    if (selection.isBound(port)) {
      continue;
    }
    const binder = boundBy ?? binders.get(port)?.at(-1) ?? droppedBinders.get(port)?.at(-1);
    const domain = binder === undefined ? undefined : dropped.get(binder);
    if (binder !== undefined && plugins.has(binder)) {
      findings.push({ kind: 'control', owner, port: portName(port), boundBy: binder, without });
    } else if (binder !== undefined && domain !== undefined) {
      findings.push({
        kind: 'dropped-control',
        owner,
        port: portName(port),
        boundBy: binder,
        domain,
        without,
      });
    } else if (binder === undefined && failed.length > 0) {
      findings.push({ kind: 'unknown-control', owner, port: portName(port), without });
    }
  }
  if (findings.length === 0) {
    return;
  }
  const unknownBinder = findings.some(
    (f) => (f.kind === 'required' && f.binders.length === 0) || f.kind === 'unknown-control',
  );
  throw new Error(
    `Service "${selection.service.name}" cannot boot without what it needs:\n` +
      `${findings.map(findingLine).join('\n')}\n` +
      (findings.some(({ kind }) => kind !== 'required')
        ? 'A split service may not skip a control the rest of its install enforces: load the ' +
          'module that binds each port, or bind the port in an overlay.'
        : 'Add the module that binds each port to the plugin list, or bind the port in an overlay.') +
      (unknownBinder && failed.length > 0
        ? `\nThese modules failed to register, so the ports they bind are unknown:\n${failed.join('\n')}`
        : ''),
  );
}
