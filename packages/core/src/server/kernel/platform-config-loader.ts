import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  definePlatformConfig,
  defaultPlatformConfig,
  type PlatformConfig,
  type PlatformConfigInput,
} from '@openora/core/contracts';

export function loadPlatformConfig(path?: string): PlatformConfig {
  if (!path) {
    return defaultPlatformConfig;
  }
  const abs = resolve(path);
  if (!existsSync(abs)) {
    return defaultPlatformConfig;
  }

  const raw = readFileSync(abs, 'utf8');
  return definePlatformConfig(parseConfigFile(abs, raw) as PlatformConfigInput);
}

function parseConfigFile(abs: string, raw: string): unknown {
  const ext = abs.split('.').at(-1)?.toLowerCase();
  if (ext === 'json') {
    return JSON.parse(raw);
  }
  if (ext === 'yaml' || ext === 'yml') {
    return parseTrivialYaml(raw);
  }
  throw new Error(
    `[platform-config] unsupported extension ".${ext}" for ${abs}. ` + `Use .json, .yaml, or .yml.`,
  );
}

export function resolvePlatformConfigPath(
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  if (env.PLATFORM_CONFIG_PATH) {
    return env.PLATFORM_CONFIG_PATH;
  }
  for (const candidate of ['platform-config.yaml', 'platform-config.yml', 'platform-config.json']) {
    const abs = resolve(candidate);
    if (existsSync(abs)) {
      return abs;
    }
  }
  return undefined;
}

const MAPPING_KEY_SEPARATOR = /:(?=\s|$)/;

type YamlLine = { indent: number; body: string };

type YamlNode = {
  key?: string;
  value?: string;
  isListItem?: boolean;
  children: YamlNode[];
};

function yamlLines(input: string): YamlLine[] {
  return input.split('\n').flatMap((rawLine) => {
    const line = rawLine.replace(/#.*$/, '').trimEnd();
    if (!line.trim()) {
      return [];
    }
    const body = line.trimStart();
    return [{ indent: line.length - body.length, body }];
  });
}

function listItemOf(body: string, children: YamlNode[]): YamlNode {
  const inner = body.slice(2).trim();
  const colon = inner.search(MAPPING_KEY_SEPARATOR);
  if (colon === -1) {
    return { isListItem: true, value: inner, children };
  }
  const entry: YamlNode = {
    key: inner.slice(0, colon).trim(),
    value: inner.slice(colon + 1).trim() || undefined,
    children: [],
  };
  return { isListItem: true, children: [entry, ...children] };
}

function yamlNodeOf(body: string, children: YamlNode[]): YamlNode | undefined {
  if (body.startsWith('- ')) {
    return listItemOf(body, children);
  }
  const colon = body.indexOf(':');
  if (colon === -1) {
    return undefined;
  }
  const value = body.slice(colon + 1).trim();
  return { key: body.slice(0, colon).trim(), value: value || undefined, children };
}

function yamlNodes(lines: readonly YamlLine[]): YamlNode[] {
  const [head, ...rest] = lines;
  if (!head) {
    return [];
  }
  const sibling = rest.findIndex((line) => line.indent <= head.indent);
  const end = sibling === -1 ? rest.length : sibling;
  const node = yamlNodeOf(head.body, yamlNodes(rest.slice(0, end)));
  return node ? [node, ...yamlNodes(rest.slice(end))] : yamlNodes(rest);
}

function parseScalar(v: string | undefined): unknown {
  if (v === undefined || v === '') {
    return undefined;
  }
  if (v === 'true') {
    return true;
  }
  if (v === 'false') {
    return false;
  }
  if (v === 'null' || v === '~') {
    return null;
  }
  if (/^-?\d+$/.test(v)) {
    return Number.parseInt(v, 10);
  }
  if (/^-?\d+\.\d+$/.test(v)) {
    return Number.parseFloat(v);
  }
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    return v.slice(1, -1);
  }
  return v;
}

function yamlMapping(nodes: readonly YamlNode[]): Record<string, unknown> {
  return Object.fromEntries(
    nodes.flatMap((node) => (node.key === undefined ? [] : [[node.key, yamlValue(node)] as const])),
  );
}

function yamlValue(node: YamlNode): unknown {
  if (node.children.length === 0) {
    return parseScalar(node.value);
  }
  if (node.children.every((c) => c.isListItem)) {
    return node.children.map((c) =>
      c.children.length > 0 ? yamlMapping(c.children) : parseScalar(c.value),
    );
  }
  return yamlMapping(node.children);
}

function parseTrivialYaml(input: string): unknown {
  return yamlValue({ children: yamlNodes(yamlLines(input)) });
}
