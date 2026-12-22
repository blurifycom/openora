import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const here = dirname(fileURLToPath(import.meta.url));

export const repoRoot = join(here, '..', '..', '..');

export function repoPath(...parts: string[]): string {
  return join(repoRoot, ...parts);
}

export function readFile(p: string): string {
  if (!existsSync(p)) {
    return '';
  }
  return readFileSync(p, 'utf8');
}

function listDirs(p: string): string[] {
  if (!existsSync(p)) {
    return [];
  }
  return readdirSync(p).filter((f) => statSync(join(p, f)).isDirectory());
}

const CORE_SRC = ['packages', 'core', 'src'] as const;

export const CONTRACTS_ZONE = [...CORE_SRC, 'contracts'] as const;

export const ADAPTERS_ZONE = [...CONTRACTS_ZONE, 'adapters'] as const;

const ENGINE_ZONES = new Set(['contracts', 'server', 'react', 'common', 'testing', 'scripts']);

type ModuleDir = { group: string; name: string; dir: string };

export function listAllModules(): ModuleDir[] {
  const out: ModuleDir[] = [];
  const hasPlugin = (dir: string): boolean => existsSync(join(dir, 'plugin.ts'));
  for (const domain of listDirs(repoPath(...CORE_SRC))) {
    if (ENGINE_ZONES.has(domain)) {
      continue;
    }
    const domainDir = repoPath(...CORE_SRC, domain);
    if (hasPlugin(domainDir)) {
      out.push({ group: domain, name: domain, dir: domainDir });
      continue;
    }
    for (const member of listDirs(domainDir)) {
      const memberDir = join(domainDir, member);
      if (hasPlugin(memberDir)) {
        out.push({ group: domain, name: member, dir: memberDir });
      }
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export function findModuleDir(name: string): string | null {
  return listAllModules().find((m) => m.name === name)?.dir ?? null;
}

export function contractFiles(): string[] {
  const files = walkFiles(repoPath(...CONTRACTS_ZONE), '.ts');
  for (const { dir } of listAllModules()) {
    files.push(...walkFiles(join(dir, 'contract'), '.ts'));
  }
  return files.filter((f) => !f.endsWith('.d.ts'));
}

export function parseAgentsMdSection(content: string, heading: string): string {
  const lines = content.split('\n');
  let capture = false;
  const out: string[] = [];
  for (const line of lines) {
    if (line.startsWith('## ') && line.slice(3).trim() === heading) {
      capture = true;
      continue;
    }
    if (capture && line.startsWith('## ')) {
      break;
    }
    if (capture) {
      out.push(line);
    }
  }
  return out.join('\n').trim();
}

export function listModulesFromConfig(): Array<{ id: string; path: string }> {
  const configPath = repoPath('extensions.config.ts');
  if (!existsSync(configPath)) {
    return [];
  }
  const src = readFileSync(configPath, 'utf8');
  const matches = [...src.matchAll(/\{\s*id:\s*'([^']+)',\s*path:\s*'([^']+)'\s*\}/g)];
  return matches.map((m) => ({ id: m[1] ?? '', path: m[2] ?? '' }));
}

export function run(cmd: string, timeout = 120_000): { ok: boolean; output: string } {
  try {
    const output = execSync(cmd, {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: 'pipe',
      timeout,
      maxBuffer: 64 * 1024 * 1024,
    });
    return { ok: true, output };
  } catch (e: unknown) {
    const err = e as { stdout?: Buffer; stderr?: Buffer; message: string };
    return {
      ok: false,
      output: (err.stdout?.toString() ?? '') + (err.stderr?.toString() ?? '') + err.message,
    };
  }
}

export function walkFiles(dir: string, ext: string, acc: string[] = []): string[] {
  if (!existsSync(dir)) {
    return acc;
  }
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist' || entry === '.next' || entry === '.turbo') {
      continue;
    }
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      walkFiles(full, ext, acc);
    } else if (full.endsWith(ext)) {
      acc.push(full);
    }
  }
  return acc;
}

export function extractDeclaration(
  src: string,
  name: string,
): { line: number; code: string } | null {
  const lines = src.split('\n');
  const startRe = new RegExp(`^\\s*export\\s+const\\s+${name}\\b`);
  for (let i = 0; i < lines.length; i++) {
    if (!startRe.test(lines[i] ?? '')) {
      continue;
    }
    let depth = 0;
    let started = false;
    const out: string[] = [];
    for (let j = i; j < lines.length; j++) {
      const l = lines[j] ?? '';
      out.push(l);
      for (const ch of l) {
        if (ch === '(' || ch === '{' || ch === '[') {
          depth++;
          started = true;
        } else if (ch === ')' || ch === '}' || ch === ']') {
          depth--;
        }
      }
      if (started && depth <= 0) {
        break;
      }
      if (!started && l.includes(';')) {
        break;
      }
    }
    return { line: i + 1, code: out.join('\n') };
  }
  return null;
}
