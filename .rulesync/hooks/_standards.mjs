import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, isAbsolute, join, matchesGlob, relative, sep } from 'node:path';

const CONVENTIONS = '.rulesync/rules/conventions.md';
const RULES_DIR = '.rulesync/rules';
const MODULE_ROOT = 'packages/core/src/';

export const PATH_ROUTES = [
  { test: /\.(?:test|spec)\.[cm]?[jt]sx?$|\/__tests__\/|^packages\/testing\//, change: 'test' },
  {
    test: /\/schema\/|\/contract\/|^packages\/core\/src\/contracts\/schemas\//,
    change: 'schema, type',
  },
  {
    test: /\/drizzle\/|\/seed\/|\/migrate\.ts$|^tools\/db\/|^packages\/core\/src\/server\/db\//,
    change: 'Drizzle',
  },
  { test: /\/service\//, change: 'service method' },
  { test: /\/plugin\.ts$|\/adapters\//, change: 'DI wiring' },
  { test: /\/(?:agent-tools|actions)\//, change: 'agent tool' },
  { test: /errors?\.ts$/, change: 'error class' },
  { test: /^packages\/core\/src\/wallet\//, change: 'money movement' },
  { test: /^packages\/core\/src\/wallet\//, change: 'wallet module surface' },
  { test: /\/gamification\//, change: 'rank ladder' },
  { test: /custody|deposit-address|sweep/, change: 'custody rules' },
  { test: /^packages\/core\/src\/compliance\//, change: 'KYC' },
  { test: /^packages\/core\/src\/audit\//, change: 'audit production' },
  { test: /\/jobs?\/|\/events?\.ts$|\/realtime\//, change: 'async seam' },
  {
    test: /^packages\/core\/src\/server\/(?:runtime|plugin-host)\/|-remote\//,
    change: 'service placement',
  },
  { test: /^packages\/core\/src\/react\//, change: 'hook or typed client' },
  { test: /^docs\/.*\.md$|README\.md$/, change: 'prose doc' },
  { test: /^tools\/lint\/|oxlint/, change: 'failing gate' },
];

const read = (root, path) =>
  existsSync(join(root, path)) ? readFileSync(join(root, path), 'utf8') : '';

const cells = (line) =>
  line
    .split('|')
    .slice(1, -1)
    .map((cell) => cell.trim());

export function routingTable(root) {
  return read(root, CONVENTIONS)
    .split('\n')
    .filter((line) => line.startsWith('|') && !/^\|\s*-/.test(line))
    .map(cells)
    .filter(([change, standard]) => change && standard && change !== 'Change')
    .map(([change, standard]) => ({ change, standard: standard.replace(/`/g, '') }));
}

export function toRepoPath(root, path) {
  const relativePath = isAbsolute(path) ? relative(root, path) : path;
  return relativePath.split(sep).join('/').replace(/^\.\//, '');
}

export function owningStandards(root, path) {
  const repoPath = toRepoPath(root, path);
  const table = routingTable(root);
  const standards = PATH_ROUTES.filter((route) => route.test.test(repoPath)).flatMap((route) =>
    table.filter((row) => row.change.includes(route.change)).map((row) => row.standard),
  );
  return [...new Set(standards)];
}

const frontmatterOf = (text) => {
  const lines = text.split('\n');
  if (lines[0] !== '---') {
    return [];
  }
  const end = lines.indexOf('---', 1);
  return lines.slice(1, end === -1 ? lines.length : end);
};

const globsOf = (frontmatter) => {
  const start = frontmatter.findIndex((line) => /^globs:\s*$/.test(line));
  if (start === -1) {
    return [];
  }
  const globs = [];
  for (const line of frontmatter.slice(start + 1)) {
    const item = /^\s+-\s+['"]?([^'"]+)['"]?\s*$/.exec(line);
    if (!item) {
      break;
    }
    globs.push(item[1]);
  }
  return globs;
};

export function scopedRules(root, path) {
  const repoPath = toRepoPath(root, path);
  const dir = join(root, RULES_DIR);
  if (!existsSync(dir)) {
    return [];
  }
  return readdirSync(dir)
    .filter((file) => file.endsWith('.md'))
    .flatMap((file) => {
      const frontmatter = frontmatterOf(read(root, `${RULES_DIR}/${file}`));
      if (frontmatter.some((line) => /^root:\s*true\s*$/.test(line))) {
        return [];
      }
      const globs = globsOf(frontmatter).filter((glob) => matchesGlob(repoPath, glob));
      return globs.length > 0 ? [{ rule: `${RULES_DIR}/${file}`, globs }] : [];
    });
}

export function moduleDir(root, path) {
  const repoPath = toRepoPath(root, path);
  if (!repoPath.startsWith(MODULE_ROOT)) {
    return null;
  }
  let dir = dirname(repoPath);
  while (dir.length >= MODULE_ROOT.length) {
    if (existsSync(join(root, dir, 'plugin.ts'))) {
      return dir;
    }
    dir = dirname(dir);
  }
  return null;
}
