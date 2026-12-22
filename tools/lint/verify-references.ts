#!/usr/bin/env node
import { execSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '../..');

const CONSUMER_SCRIPTS = new Set(['link:oss', 'unlink:oss', 'oss:worktree', 'sync:agents']);

const PNPM_BUILTINS = new Set(['install', 'exec', 'run', 'dlx', 'add', 'remove', 'why', 'setup']);

const CHECKED_PATH_ROOTS = ['packages/', 'tools/', '.rulesync/', 'docs/', 'apps/', '.github/'];

const OSS_DEV_SERVER = 'apps/mcp-server-dev/src/main.ts';

const SHARED_MCP_TOOLS = 'packages/mcp/src/tools.ts';

const GENERATOR_CONFIG = 'packages/core/generators/src/config.ts';

const FENCE_ALLOWED_LANGUAGES = new Set(['mermaid']);

const CITING_CONFIG_FILES = ['.dependency-cruiser.cjs'];

const DESCRIBES_ANOTHER_REPO = new Set(['docs/guides/downstream-consumer.md']);

const LINT_CONFIGS = ['.oxlintrc.json', 'packages/core/oxlint/oxlintrc.json'];

const LINT_CITING_ROOTS = ['tools/', 'packages/core/generators/', 'docs/', '.rulesync/'];

const LINT_CITATION_EXEMPT = ['tools/__tests__/', 'docs/adr/'];

const LINT_CITATION =
  /\(lint: `?([a-z][\w/-]*)`?\)|\b((?:oss-module-shape|oss-boundaries|openora-tests|openora-comments)\/[a-z][\w-]*)/g;

const UNBUILT_LINT_RULES = new Map([
  ['packages/core/generators/src/templates/module/service.hbs', 'money-in-transaction'],
  ['packages/core/generators/src/templates/module/router.hbs', 'require-admin-guard'],
]);

type Violation = { file: string; line: number; message: string };
const violations: Violation[] = [];

const report = (file: string, index: number, message: string) =>
  violations.push({ file, line: index + 1, message });

const trackedFiles = execSync('git ls-files -z', { cwd: repoRoot, maxBuffer: 64 * 1024 * 1024 })
  .toString()
  .split('\0')
  .filter(Boolean);

const markdownFiles = trackedFiles.filter(
  (file) => file.endsWith('.md') && !file.endsWith('.md.tpl'),
);

const packageScripts = new Set(
  Object.keys(JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')).scripts ?? {}),
);

const binaries = new Set(
  existsSync(join(repoRoot, 'node_modules/.bin'))
    ? readdirSync(join(repoRoot, 'node_modules/.bin'))
    : [],
);

const rosterAgents = new Set(
  readdirSync(join(repoRoot, '.rulesync/subagents')).map((file) => file.replace(/\.md$/, '')),
);

const headingSlug = (heading: string) =>
  heading
    .trim()
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .replace(/\s+/g, '-');

const anchorsOf = (absolutePath: string) =>
  new Set(
    readFileSync(absolutePath, 'utf8')
      .split('\n')
      .filter((line) => line.startsWith('#'))
      .map((line) => headingSlug(line.replace(/^#+\s*/, ''))),
  );

const MARKDOWN_LINK = /\[[^\]]*\]\(([^)\s]+)\)/g;
const BACKTICK_PATH = /`([\w./-]+\/[\w./-]*)`/g;
const PNPM_SCRIPT = /`?pnpm ([a-z][\w:-]*)/g;
const ROSTER_MENTION = /`([a-z-]+)`\s*(?:\(|subagent|agent)/g;

const checkLinks = (file: string, lines: string[]) => {
  const fileDir = dirname(join(repoRoot, file));

  lines.forEach((line, index) => {
    for (const [, target] of line.matchAll(MARKDOWN_LINK)) {
      if (/^(https?:|mailto:|#|\/)/.test(target)) {
        continue;
      }

      const [path, anchor] = target.split('#');
      const absolutePath = resolve(fileDir, path);

      if (!existsSync(absolutePath)) {
        report(file, index, `link target does not exist: ${target}`);
        continue;
      }

      if (anchor && absolutePath.endsWith('.md') && !anchorsOf(absolutePath).has(anchor)) {
        report(file, index, `link anchor not found in ${path}: #${anchor}`);
      }
    }
  });
};

const checkBacktickPaths = (file: string, lines: string[]) => {
  if (DESCRIBES_ANOTHER_REPO.has(file)) {
    return;
  }

  lines.forEach((line, index) => {
    for (const [, path] of line.matchAll(BACKTICK_PATH)) {
      if (/[<{*|]/.test(path)) {
        continue;
      }
      if (!CHECKED_PATH_ROOTS.some((root) => path.startsWith(root))) {
        continue;
      }
      if (!existsSync(join(repoRoot, path))) {
        report(file, index, `path does not exist: ${path}`);
      }
    }
  });
};

const isKnownScript = (script: string) =>
  PNPM_BUILTINS.has(script) ||
  CONSUMER_SCRIPTS.has(script) ||
  packageScripts.has(script) ||
  binaries.has(script);

const checkPnpmScripts = (file: string, lines: string[]) => {
  lines.forEach((line, index) => {
    for (const [, script] of line.matchAll(PNPM_SCRIPT)) {
      if (!isKnownScript(script)) {
        report(file, index, `pnpm script does not exist: pnpm ${script}`);
      }
    }
  });
};

const WORKFLOW_PNPM = /^\s*(?:-\s+)?(?:run:\s*)?pnpm\s+(?!-)([a-z][\w:-]*)/;

const checkWorkflowScripts = (file: string, lines: string[]) => {
  lines.forEach((line, index) => {
    const script = WORKFLOW_PNPM.exec(line)?.[1];
    if (script && !isKnownScript(script)) {
      report(file, index, `pnpm script does not exist: pnpm ${script}`);
    }
  });
};

const readRepoFile = (path: string) =>
  existsSync(join(repoRoot, path)) ? readFileSync(join(repoRoot, path), 'utf8') : null;

const TOOL_REGISTRATION = /registerTool\(\s*'([^']+)'/g;

const ossDevTools = (() => {
  const server = readRepoFile(OSS_DEV_SERVER);
  if (server === null) {
    return null;
  }
  const names = new Set([...server.matchAll(TOOL_REGISTRATION)].map(([, name]) => name));
  const shared = readRepoFile(SHARED_MCP_TOOLS) ?? '';
  for (const block of shared.split(/^export function /m).slice(1)) {
    const register = /^\w+/.exec(block)?.[0];
    if (register && server.includes(`${register}(server`)) {
      for (const [, name] of block.matchAll(TOOL_REGISTRATION)) {
        names.add(name);
      }
    }
  }
  return names;
})();

const PREFIXED_OSS_DEV_TOOL = /mcp__oss-dev__([\w:-]+)/g;
const BACKTICK_NAME = /`([a-z][a-z0-9]*(?:[-:][a-z0-9]+)*)`/g;
const BACKTICK_MCP_TOOL = /`([a-z][a-z0-9]*(?:[-:][a-z0-9]+)*)`\s+(?:\(MCP\)|MCP tool)/g;

const checkOssDevTools = (file: string, lines: string[]) => {
  if (!ossDevTools) {
    return;
  }
  const registered = ossDevTools;
  lines.forEach((line, index) => {
    const named = [
      ...[...line.matchAll(PREFIXED_OSS_DEV_TOOL)].map(([, name]) => name),
      ...[...line.matchAll(BACKTICK_MCP_TOOL)].map(([, name]) => name),
    ];
    if (line.includes('`oss-dev`')) {
      named.push(
        ...[...line.matchAll(BACKTICK_NAME)]
          .map(([, name]) => name)
          .filter((name) => /[-:]/.test(name)),
      );
    }
    for (const name of named.filter((candidate) => candidate !== 'oss-dev')) {
      if (!registered.has(name)) {
        report(file, index, `oss-dev MCP tool is not registered in ${OSS_DEV_SERVER}: ${name}`);
      }
    }
  });
};

const generators = (() => {
  const config = readRepoFile(GENERATOR_CONFIG);
  return config === null
    ? null
    : new Set([...config.matchAll(/setGenerator\(\s*'([^']+)'/g)].map(([, name]) => name));
})();

const GENERATOR_CLAIM = /pnpm gen ([a-z][\w-]*(?:\|[a-z][\w-]*)*)/g;

const checkGenerators = (file: string, lines: string[]) => {
  if (!generators) {
    return;
  }
  const known = generators;
  lines.forEach((line, index) => {
    for (const [, claim] of line.matchAll(GENERATOR_CLAIM)) {
      for (const name of claim.split('|').filter((generator) => !known.has(generator))) {
        report(file, index, `generator does not exist in ${GENERATOR_CONFIG}: pnpm gen ${name}`);
      }
    }
  });
};

const FENCE = /^\s*(?:```|~~~)\s*([\w-]*)/;

const checkFences = (file: string, lines: string[]) => {
  let open = false;
  lines.forEach((line, index) => {
    const fence = FENCE.exec(line);
    if (!fence) {
      return;
    }
    if (open) {
      open = false;
      return;
    }
    open = true;
    if (!FENCE_ALLOWED_LANGUAGES.has(fence[1])) {
      report(file, index, 'fenced code block in a doc: describe it in prose and point at the code');
    }
  });
};

const HEADING_CITATION = /`?([\w./-]+\.md)`? > (?=[\w`])(.+)$/;

const headingsOf = (absolutePath: string) =>
  readFileSync(absolutePath, 'utf8')
    .split('\n')
    .filter((line) => /^#+\s/.test(line))
    .map((line) =>
      line
        .replace(/^#+\s*/, '')
        .replace(/`/g, '')
        .trim(),
    );

const checkHeadingCitations = (file: string, lines: string[]) => {
  lines.forEach((line, index) => {
    const citation = HEADING_CITATION.exec(line);
    if (!citation) {
      return;
    }
    const [, path, rest] = citation;
    const absolutePath = [join(repoRoot, path), resolve(dirname(join(repoRoot, file)), path)].find(
      (candidate) => existsSync(candidate),
    );
    if (!absolutePath) {
      report(file, index, `cited file does not exist: ${path}`);
      return;
    }
    const cited = rest.replace(/`/g, '');
    if (!headingsOf(absolutePath).some((heading) => cited.startsWith(heading))) {
      report(file, index, `cited heading not found in ${path}: ${cited}`);
    }
  });
};

const checkRosterMentions = (file: string, lines: string[]) => {
  const rosterSection = lines.findIndex((line) => /^#+\s*The roster/i.test(line));
  if (rosterSection === -1) {
    return;
  }

  lines.slice(rosterSection).forEach((line, offset) => {
    for (const [, name] of line.matchAll(ROSTER_MENTION)) {
      if (rosterAgents.has(name)) {
        continue;
      }
      report(file, rosterSection + offset, `roster names an agent with no subagent file: ${name}`);
    }
  });
};

const checkFrontmatter = (file: string, lines: string[]) => {
  if (lines[0] !== '---') {
    report(file, 0, 'missing frontmatter');
    return;
  }

  const end = lines.indexOf('---', 1);
  const frontmatter = lines.slice(1, end === -1 ? lines.length : end);

  for (const key of ['name', 'description']) {
    if (!frontmatter.some((line) => line.startsWith(`${key}:`))) {
      report(file, 0, `frontmatter missing ${key}`);
    }
  }

  const declaredName = frontmatter
    .find((line) => line.startsWith('name:'))
    ?.slice('name:'.length)
    .trim();
  const directoryName = file.split('/').at(-2);

  if (declaredName && declaredName !== directoryName) {
    report(file, 0, `skill name "${declaredName}" does not match directory "${directoryName}"`);
  }
};

const checkAdrNumbering = () => {
  const adrFiles = readdirSync(join(repoRoot, 'docs/adr')).filter((file) => file.endsWith('.md'));
  const byNumber = new Map<string, string[]>();

  for (const file of adrFiles) {
    const number = file.slice(0, 4);
    byNumber.set(number, [...(byNumber.get(number) ?? []), file]);
  }

  for (const [number, files] of byNumber) {
    if (files.length > 1) {
      violations.push({
        file: `docs/adr/${files[0]}`,
        line: 1,
        message: `ADR number ${number} is used by ${files.length} files: ${files.join(', ')}`,
      });
    }
  }
};

type LintConfig = {
  rules?: Record<string, unknown>;
  overrides?: { rules?: Record<string, unknown> }[];
};

const lintRules = new Set(
  LINT_CONFIGS.filter((path) => trackedFiles.includes(path)).flatMap((path) => {
    const config = JSON.parse(readFileSync(join(repoRoot, path), 'utf8')) as LintConfig;
    return [config, ...(config.overrides ?? [])].flatMap(({ rules }) => Object.keys(rules ?? {}));
  }),
);

const lintRuleNames = new Set([...lintRules].map((rule) => rule.split('/').at(-1)));

const isLintRule = (cited: string) =>
  cited.includes('/') ? lintRules.has(cited) : lintRuleNames.has(cited);

const checkLintCitations = (file: string) => {
  const cited = new Set<string>();
  readFileSync(join(repoRoot, file), 'utf8')
    .split('\n')
    .forEach((line, index) => {
      for (const [, tagged, prefixed] of line.matchAll(LINT_CITATION)) {
        const rule = tagged ?? prefixed;
        cited.add(rule);
        if (!isLintRule(rule) && UNBUILT_LINT_RULES.get(file) !== rule) {
          report(file, index, `lint rule does not exist or is not enabled: ${rule}`);
        }
      }
    });
  const unbuilt = UNBUILT_LINT_RULES.get(file);
  if (unbuilt && (isLintRule(unbuilt) || !cited.has(unbuilt))) {
    report(file, 0, `${unbuilt} is resolved; delete it from UNBUILT_LINT_RULES`);
  }
};

for (const file of markdownFiles) {
  const lines = readFileSync(join(repoRoot, file), 'utf8').split('\n');

  checkLinks(file, lines);

  if (file.startsWith('.rulesync/') || file.startsWith('docs/standards/skills/')) {
    checkBacktickPaths(file, lines);
    checkPnpmScripts(file, lines);
  }

  if (file.startsWith('docs/guides/') || file.startsWith('docs/platform/')) {
    checkBacktickPaths(file, lines);
  }

  if (file.startsWith('.rulesync/skills/') && file.endsWith('/SKILL.md')) {
    checkFrontmatter(file, lines);
  }

  if (file === '.rulesync/rules/overview.md') {
    checkRosterMentions(file, lines);
  }

  if (file.startsWith('apps/') || file.startsWith('.github/')) {
    checkBacktickPaths(file, lines);
  }

  if (
    file.startsWith('.rulesync/') ||
    (file.startsWith('docs/') && !file.startsWith('docs/adr/'))
  ) {
    checkFences(file, lines);
    checkOssDevTools(file, lines);
    checkGenerators(file, lines);
  }

  checkHeadingCitations(file, lines);
}

for (const file of [
  ...CITING_CONFIG_FILES.filter((path) => trackedFiles.includes(path)),
  ...trackedFiles.filter((path) => path.startsWith('.github/') && /\.ya?ml$/.test(path)),
]) {
  const lines = readFileSync(join(repoRoot, file), 'utf8').split('\n');
  checkHeadingCitations(file, lines);
  if (file.startsWith('.github/')) {
    checkWorkflowScripts(file, lines);
  }
}

for (const file of trackedFiles) {
  if (
    LINT_CITING_ROOTS.some((path) => file.startsWith(path)) &&
    !LINT_CITATION_EXEMPT.some((path) => file.startsWith(path)) &&
    existsSync(join(repoRoot, file))
  ) {
    checkLintCitations(file);
  }
}

checkAdrNumbering();

if (violations.length > 0) {
  for (const { file, line, message } of violations) {
    console.error(`${file}:${line}: ${message}`);
  }

  console.error(`\n${violations.length} reference violation(s). Fix the pointer or the target.`);
  process.exit(1);
}

console.log(`references in sync (${markdownFiles.length} markdown files checked).`);
