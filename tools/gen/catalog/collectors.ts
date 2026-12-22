import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { exportedDeclaration, objectKeys } from '../composition.js';
import { repoRoot, walk, read } from './repo.js';
import { moduleSrcDirs } from './modules.js';

type AdapterInfo = {
  category: string;
  interface: string;
  methods: string[];
  token: string;
  status: 'wired' | 'stub';
  boundIn: string[];
};

function interfaceMembers(src: string, name: string): string[] {
  const start = src.search(new RegExp(`export (?:interface ${name}\\b[^{]*|type ${name} = )\\{`));
  if (!name || start < 0) {
    return [];
  }
  const body = src.slice(start, src.indexOf('\n}', start));
  return [
    ...new Set([...body.matchAll(/^ {2}(?:readonly )?(\w+)\??\s*[(<:]/gm)].map((m) => m[1] ?? '')),
  ];
}

export function collectAdapters(): AdapterInfo[] {
  const dir = join(repoRoot, 'packages', 'core', 'src', 'contracts', 'adapters');
  const moduleFiles = [
    ...moduleSrcDirs().flatMap(({ srcDir }) => walk(srcDir, '.ts')),
    ...walk(join(repoRoot, 'packages', 'core', 'src', 'server', 'runtime'), '.ts'),
  ];
  const moduleSrc = moduleFiles.map((f) => ({ f, src: readFileSync(f, 'utf8') }));
  const out: AdapterInfo[] = [];
  if (!existsSync(dir)) {
    return out;
  }
  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith('.ts') || file === 'index.ts') {
      continue;
    }
    const src = readFileSync(join(dir, file), 'utf8');
    const tokenMatch = src.match(
      /export const (\w+)(?::\s*(?:Sealed)?Token<(\w+)[^>]*>)?\s*=\s*(?:createSealedToken|createToken|Symbol)(?:<(\w+))?/,
    );
    const token = tokenMatch?.[1] ?? '';
    if (!token) {
      continue;
    }
    const iface =
      tokenMatch?.[2] ??
      tokenMatch?.[3] ??
      src.match(/export (?:interface|type) (\w*Adapter)\b/)?.[1] ??
      src.match(/export (?:interface|type) (\w+)/)?.[1] ??
      '';
    const boundIn = moduleSrc
      .filter(({ src }) =>
        new RegExp(
          `(provideSealed\\(\\s*${token}\\b|provide\\(\\s*${token}\\b|provide:\\s*${token}\\b|\\.get\\(\\s*${token}\\b|optionalPort\\(\\s*\\w+,\\s*${token}\\b|@Inject\\(\\s*${token}\\s*\\))`,
        ).test(src),
      )
      .map(({ f }) => f.replace(`${repoRoot}/`, ''))
      .sort();
    out.push({
      category: file.replace(/\.ts$/, ''),
      interface: iface,
      methods: interfaceMembers(src, iface),
      token,
      status: boundIn.length > 0 ? 'wired' : 'stub',
      boundIn,
    });
  }
  return out.sort((a, b) => a.category.localeCompare(b.category));
}

function registeredEventNames(): string[] {
  const schemasDir = join(repoRoot, 'packages', 'core', 'src', 'contracts', 'schemas');
  const file = ['events.ts', 'events/index.ts']
    .map((candidate) => join(schemasDir, candidate))
    .find((candidate) => existsSync(candidate));
  const registry = file && exportedDeclaration(file, 'domainEventSchemas');
  return registry ? objectKeys(registry) : [];
}

export function collectEvents(): string[] {
  const set = new Set<string>(registeredEventNames());
  for (const { srcDir } of moduleSrcDirs()) {
    for (const f of walk(srcDir, '.ts')) {
      for (const m of readFileSync(f, 'utf8').matchAll(/\.emit\(\s*'([a-z][\w.:-]+)'/g)) {
        set.add(m[1] ?? '');
      }
    }
  }
  return [...set].sort();
}

export function collectSchemas(): Array<{ name: string; file: string }> {
  const out: Array<{ name: string; file: string }> = [];
  const roots = [join(repoRoot, 'packages', 'core', 'src', 'contracts')];
  for (const { srcDir } of moduleSrcDirs()) {
    const contractDir = join(srcDir, 'contract');
    if (existsSync(contractDir)) {
      roots.push(contractDir);
    }
  }
  for (const root of roots) {
    for (const file of walk(root, '.ts')) {
      if (file.endsWith('.d.ts')) {
        continue;
      }
      const rel = file.replace(`${repoRoot}/`, '');
      for (const m of readFileSync(file, 'utf8').matchAll(/export const (\w+Schema)\b/g)) {
        out.push({ name: m[1] ?? '', file: rel });
      }
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export function collectConfigFields(): Array<{ key: string; note: string }> {
  const src = read(
    join(repoRoot, 'packages', 'core', 'src', 'contracts', 'schemas', 'igaming-config.ts'),
  );
  const body =
    src.match(/export const IgamingConfigSchema = z\s*\.object\(\{([\s\S]*?)\}\)/)?.[1] ?? '';
  const out: Array<{ key: string; note: string }> = [];
  const lines = body.split('\n');
  let note = '';
  for (const line of lines) {
    const c = line.match(/^\s*\/\/\s?(.*)/);
    if (c) {
      note = note ? `${note} ${(c[1] ?? '').trim()}` : (c[1] ?? '').trim();
      continue;
    }
    const key = line.match(/^\s*(\w+):\s/);
    if (key) {
      out.push({ key: key[1] ?? '', note });
      note = '';
    }
  }
  return out;
}

export function collectPluginSurface(): string[] {
  const src = read(
    join(repoRoot, 'packages', 'core', 'src', 'server', 'plugin-host', 'define-plugin.ts'),
  );
  const body =
    src.match(
      /export (?:interface|type) ModuleRegistry(?:<[^>]+>)? (?:= )?\{([\s\S]*?)\n\}/,
    )?.[1] ?? '';
  return [...body.matchAll(/^\s{2}(\w+):/gm)].map((m) => m[1] ?? '').sort();
}
