import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, parse } from 'node:path';
import { fileURLToPath } from 'node:url';

export const packageDir = join(dirname(fileURLToPath(import.meta.url)), '..');

type CatalogModule = {
  id: string;
  group: string;
  tables: string[];
  routes: string[];
};

export type CatalogAdapter = {
  category: string;
  interface: string;
  methods?: string[];
  token: string;
  status: string;
  boundIn: string[];
};

type CatalogSchema = {
  name: string;
  file: string;
};

type CatalogConfigField = {
  key: string;
  note: string;
};

type CatalogConfig = {
  token: string;
  source: string;
  fields: CatalogConfigField[];
};

type CatalogAgentIam = { resource: string; action: string };

export type CatalogAgentTool = {
  id: string;
  module: string;
  file: string;
  title: string | null;
  description: string | null;
  class: string | null;
  schemaVersion: number | null;
  iam: CatalogAgentIam | null;
};

export type CatalogAgentAction = {
  id: string;
  module: string;
  file: string;
  title: string | null;
  description: string | null;
  schemaVersion: number | null;
  iam: CatalogAgentIam | null;
  reversible: boolean | null;
  benefitsPlayer?: boolean | null;
  benefitsPlayerWhen?: { field: string; values: string[] } | null;
  distinctBy?: string | null;
};

export type Catalog = {
  modules: CatalogModule[];
  adapters: CatalogAdapter[];
  events: string[];
  schemas: CatalogSchema[];
  config: CatalogConfig;
  pluginContract: string[];
  agentTools?: CatalogAgentTool[];
  agentActions?: CatalogAgentAction[];
};

const formatMethods = (a: CatalogAdapter): string =>
  a.methods?.length ? ` { ${a.methods.join(', ')} }` : '';

const formatIam = (iam: CatalogAgentIam | null) =>
  iam ? `${iam.resource}:${iam.action}` : '(non-literal)';

export function formatAgentTool(t: CatalogAgentTool): string[] {
  return [
    `- ${t.id}  [${t.class ?? '?'}, v${t.schemaVersion ?? '?'}, iam ${formatIam(t.iam)}, module ${t.module}]`,
    ...(t.title || t.description
      ? [`    ${[t.title, t.description].filter(Boolean).join(' - ')}`]
      : []),
  ];
}

export function formatAgentAction(a: CatalogAgentAction): string[] {
  const reversibility =
    a.reversible === null ? 'reversible ?' : a.reversible ? 'reversible' : 'irreversible';
  const benefit =
    a.benefitsPlayer === null
      ? ', benefits player ?'
      : a.benefitsPlayer
        ? ', benefits player'
        : a.benefitsPlayerWhen
          ? `, benefits player when ${a.benefitsPlayerWhen.field} is ${a.benefitsPlayerWhen.values.join(' or ')}`
          : '';
  const distinct = a.distinctBy ? `, distinct by ${a.distinctBy}` : '';
  return [
    `- ${a.id}  [${reversibility}${benefit}${distinct}, v${a.schemaVersion ?? '?'}, iam ${formatIam(a.iam)}, module ${a.module}]`,
    ...(a.title || a.description
      ? [`    ${[a.title, a.description].filter(Boolean).join(' - ')}`]
      : []),
  ];
}

export const containsIgnoreCase = (query: string, ...fields: string[]): boolean =>
  fields.some((f) => f.toLowerCase().includes(query.toLowerCase()));

export function bindingPlugins(a: CatalogAdapter): string[] {
  return a.boundIn
    .filter((p) => p.endsWith('/plugin.ts'))
    .map((p) => p.replace(/^packages\/core\/src\//, '').replace(/\/plugin\.ts$/, ''));
}

export function formatAdapter(a: CatalogAdapter): string {
  const plugins = bindingPlugins(a);
  const bound =
    plugins.length > 0
      ? `bound in ${plugins.join(', ')}`
      : a.status === 'wired'
        ? 'bound in the core runtime'
        : 'stub - bind your implementation';
  return `- ${a.category}: ${a.interface}${formatMethods(a)} -> ${a.token}  [${a.status}; ${bound}]`;
}

export const NOT_FOUND_MESSAGE =
  'catalog.json not found - run `pnpm regen` in the platform repo, or set OSS_CATALOG to its path.';

function catalogCandidates(root: string): string[] {
  const candidates: string[] = [];

  const override = process.env['OSS_CATALOG'];
  if (override) {
    candidates.push(override);
  }

  candidates.push(join(root, 'docs', 'catalog.json'));
  candidates.push(join(root, 'node_modules', '@openora', 'mcp', 'docs', 'catalog.json'));

  let dir = root;
  for (;;) {
    candidates.push(join(dir, 'docs', 'catalog.json'));
    const parent = parse(dir).dir;
    if (!parent || parent === dir) {
      break;
    }
    dir = parent;
  }

  candidates.push(join(packageDir, 'docs', 'catalog.json'));

  return candidates;
}

export function loadCatalog(root = process.cwd()): { catalog: Catalog; path: string } | null {
  for (const candidate of catalogCandidates(root)) {
    if (!candidate || !existsSync(candidate)) {
      continue;
    }
    try {
      const catalog = JSON.parse(readFileSync(candidate, 'utf8')) as Catalog;
      return { catalog, path: candidate };
    } catch {
      continue;
    }
  }
  return null;
}

export function withCatalog(fn: (catalog: Catalog) => string, root?: string) {
  return async () => {
    const loaded = loadCatalog(root);
    if (!loaded) {
      return { content: [{ type: 'text' as const, text: NOT_FOUND_MESSAGE }] };
    }
    return { content: [{ type: 'text' as const, text: fn(loaded.catalog) }] };
  };
}
