import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const indexBy = (items, keyOf) => new Map((items ?? []).map((item) => [keyOf(item), item]));

function removed(kind, baseKeys, headKeys) {
  const present = new Set(headKeys);
  return baseKeys.filter((key) => !present.has(key)).map((subject) => ({ kind, subject }));
}

function removedItems(kind, baseItems, headItems, keyOf) {
  return removed(kind, (baseItems ?? []).map(keyOf), (headItems ?? []).map(keyOf));
}

function tableFindings(base, head) {
  const headModules = indexBy(head.modules, (module) => module.id);
  return (base.modules ?? []).flatMap((module) => {
    const headTables = headModules.get(module.id)?.tables ?? [];
    return removed(
      'table-removed',
      (module.tables ?? []).map((table) => `${module.id}.${table}`),
      headTables.map((table) => `${module.id}.${table}`),
    );
  });
}

function routeFindings(base, head) {
  const routesOf = (catalog) => (catalog.modules ?? []).flatMap((module) => module.routes ?? []);
  return removed('route-removed', routesOf(base), routesOf(head));
}

function adapterMethodFindings(base, head) {
  const headAdapters = indexBy(head.adapters, (adapter) => adapter.token);
  return (base.adapters ?? []).flatMap((adapter) => {
    const headMethods = headAdapters.get(adapter.token)?.methods ?? [];
    return removed(
      'adapter-method-removed',
      (adapter.methods ?? []).map((method) => `${adapter.token}.${method}`),
      headMethods.map((method) => `${adapter.token}.${method}`),
    );
  });
}

function fieldFindings(schema, baseFields, headFields) {
  const headByName = indexBy(headFields, (field) => field.name);
  return baseFields.flatMap((field) => {
    const subject = `${schema}.${field.name}`;
    const headField = headByName.get(field.name);
    if (!headField) {
      return [{ kind: 'schema-field-removed', subject }];
    }
    const findings = [];
    if (headField.type !== field.type) {
      findings.push({
        kind: 'schema-field-type-changed',
        subject,
        detail: `${field.type} to ${headField.type}`,
      });
    }
    if (field.optional && !headField.optional) {
      findings.push({ kind: 'schema-field-required', subject, detail: 'optional to required' });
    }
    return findings;
  });
}

function schemaFindings(base, head) {
  const headSchemas = indexBy(head.schemas, (schema) => schema.name);
  return (base.schemas ?? [])
    .filter(
      (schema) =>
        Array.isArray(schema.fields) && Array.isArray(headSchemas.get(schema.name)?.fields),
    )
    .flatMap((schema) =>
      fieldFindings(schema.name, schema.fields, headSchemas.get(schema.name).fields),
    );
}

export function diffCatalogs(base, head) {
  return [
    ...removedItems('module-removed', base.modules, head.modules, (module) => module.id),
    ...routeFindings(base, head),
    ...tableFindings(base, head),
    ...removedItems('event-removed', base.events, head.events, (event) => event),
    ...removedItems('adapter-removed', base.adapters, head.adapters, (adapter) => adapter.token),
    ...adapterMethodFindings(base, head),
    ...removedItems(
      'config-field-removed',
      base.config?.fields,
      head.config?.fields,
      (field) => field.key,
    ),
    ...removedItems('action-removed', base.agentActions, head.agentActions, (action) => action.id),
    ...schemaFindings(base, head),
  ];
}

export function formatFindings(findings) {
  if (findings.length === 0) {
    return 'catalog-compat: no removed or narrowed surface.\n';
  }
  const lines = findings.map(
    ({ kind, subject, detail }) => `- ${kind}: ${subject}${detail ? ` (${detail})` : ''}`,
  );
  return [`catalog-compat: ${findings.length} finding(s)`, ...lines, ''].join('\n');
}

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

function readLabels(path) {
  const parsed = readJson(path);
  if (!Array.isArray(parsed)) {
    throw new Error('--labels must hold a JSON array');
  }
  return parsed.map((label) => (typeof label === 'string' ? label : label?.name)).filter(Boolean);
}

function parseOptions(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    if (!['--base', '--head', '--labels'].includes(flag) || argv[index + 1] === undefined) {
      throw new Error(
        'usage: catalog-compat.mjs --base <catalog json> --head <catalog json> [--labels <json file>]',
      );
    }
    options[flag.slice(2)] = argv[index + 1];
  }
  if (!options.base || !options.head) {
    throw new Error('--base and --head are required');
  }
  return options;
}

function main(argv) {
  let findings;
  let labels;
  try {
    const options = parseOptions(argv);
    findings = diffCatalogs(readJson(options.base), readJson(options.head));
    labels = options.labels ? readLabels(options.labels) : [];
  } catch (error) {
    process.stderr.write(`catalog-compat: ${error.message}\n`);
    return 2;
  }
  process.stdout.write(formatFindings(findings));
  if (findings.length === 0 || labels.includes('semver:major')) {
    return 0;
  }
  process.stderr.write(
    'catalog-compat: the public surface shrinks or narrows. Label the PR semver:major and add a "## Breaking change" section.\n',
  );
  return 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
