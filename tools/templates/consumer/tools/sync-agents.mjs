#!/usr/bin/env node
// Render the template-owned agent files from `@openora/create`'s consumer template.
//
// Source of truth: node_modules/@openora/create/template at the pinned @openora/* version
// (with `pnpm link:oss`, ../openora/packages/create-openora's own tools/templates/consumer).
// Runs on `pnpm install` via `prepare`, so these files are generated artifacts: they are
// listed in the managed .gitignore block below and never committed. Only this repo's own
// rules and skills - and the `consumerOwned` overrides in .rulesync/sync.json - are tracked.
//
// To change a synced file, edit openora's tools/templates/consumer and take the next bump.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = process.cwd();
const SYNCED_ROOTS = [
  '.rulesync/',
  'docs/standards/',
  'docs/agents/',
  'tools/sync-agents.mjs',
  'tools/oss-session.mjs',
  'tools/oss-worktree.mjs',
  'tools/review-precheck.mjs',
  'tools/sdlc/',
];
// This script bootstraps `prepare`, so it must stay tracked: ignoring it would leave a
// fresh clone with no way to run the install that would have rendered it.
// Tracked on purpose: `prepare` runs the script, and the Claude hooks in .claude/settings.json
// import _shared.mjs, so both must exist in a fresh clone before the first install.
const NEVER_IGNORED = new Set(['tools/sync-agents.mjs', '.rulesync/hooks/_shared.mjs']);
const SKIPPED_BASENAMES = new Set();
const CODEX_CONFIG = '.codex/config.toml';
const CODEX_INSTRUCTIONS_LIMIT = 'project_doc_max_bytes = 131072';
// Dropped before the manifest below existed. The first install after the bump runs the previous,
// tracked copy of this script, which overwrites itself and the .gitignore block but deletes
// nothing, so the next run has no record of these.
const RETIRED = [
  '.rulesync/skills/add-feature/SKILL.md',
  '.rulesync/skills/add-feature/handoff.md',
  '.rulesync/subagents/qa.md',
  '.rulesync/skills/ship/handoff.md',
  '.rulesync/skills/enhance-prompt/SKILL.md',
  '.rulesync/subagents/builder.md',
  '.rulesync/subagents/expert.md',
  '.rulesync/subagents/debugger.md',
  '.rulesync/subagents/deployer.md',
  '.rulesync/subagents/quality-reviewer.md',
  '.rulesync/subagents/security-reviewer.md',
  '.rulesync/subagents/compliance-reviewer.md',
];

const RETIRED_OUTPUTS = RETIRED.map((path) =>
  path
    .replace('.rulesync/skills/', '.claude/skills/')
    .replace('.rulesync/subagents/', '.claude/agents/'),
);

const die = (message) => {
  console.error(`sync:agents - ${message}`);
  process.exit(1);
};

const config = (() => {
  const path = join(ROOT, '.rulesync/sync.json');
  if (!existsSync(path)) {
    die(`${path} is missing - it holds this repo's template variables and consumerOwned list.`);
  }
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    return die(`${path} is not valid JSON: ${err.message}`);
  }
})();
const vars = config.vars ?? {};
const consumerOwned = new Set(config.consumerOwned ?? []);

// The published package ships `template/`; a linked source checkout (pnpm link:oss, CI's
// unbuilt clone) only has the source at tools/templates/consumer - read that directly.
const templateRoot = (() => {
  let pkgDir;
  try {
    pkgDir = dirname(createRequire(join(ROOT, '/')).resolve('@openora/create/package.json'));
  } catch {
    return die('@openora/create is not installed - add it as a devDependency and reinstall.');
  }
  const candidates = [
    join(pkgDir, 'template'),
    join(pkgDir, '..', '..', 'tools', 'templates', 'consumer'),
  ];
  const found = candidates.find((dir) => existsSync(dir));
  if (!found) {
    return die(`consumer template not found at ${candidates.join(' or ')}`);
  }
  return found;
})();

const walk = (dir) =>
  readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });

const undot = (segment) => (segment.startsWith('__dot__') ? `.${segment.slice(7)}` : segment);

const gitTracked = (paths) => {
  try {
    return execFileSync('git', ['ls-files', '-z', '--', ...paths], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .split('\0')
      .filter(Boolean);
  } catch {
    return [];
  }
};

const substitute = (content) =>
  content.replace(/\{\{(\w+)\}\}/g, (match, key) => vars[key] ?? match);

const render = (file) => {
  const rel = relative(templateRoot, file).split(sep).map(undot).join('/');
  const isTpl = rel.endsWith('.tpl');
  const raw = readFileSync(file, 'utf8');
  return { path: isTpl ? rel.slice(0, -4) : rel, content: isTpl ? substitute(raw) : raw };
};

const hashOf = (content) => createHash('sha256').update(content).digest('hex');

const templated = walk(templateRoot)
  .filter((file) => !SKIPPED_BASENAMES.has(file.split(sep).at(-1)))
  .map(render)
  .filter(({ path }) => SYNCED_ROOTS.some((root) => path.startsWith(root)))
  .filter(({ path }) => !consumerOwned.has(path));

const rolesPath = '.rulesync/roles.json';
const roles = (() => {
  const owned = join(ROOT, rolesPath);
  const content =
    templated.find(({ path }) => path === rolesPath)?.content ??
    (existsSync(owned) ? readFileSync(owned, 'utf8') : undefined);
  return content && JSON.parse(content);
})();
const { renderAgentModels } = await import(
  pathToFileURL(join(templateRoot, 'tools', 'sdlc', 'role.mjs')).href
);
const rendered = templated.map(({ path, content }) => {
  const agent = path.match(/^\.rulesync\/subagents\/([\w-]+)\.md$/)?.[1];
  return { path, content: agent && roles ? renderAgentModels(content, agent, roles) : content };
});

// A new template variable must not brick `pnpm install` (which is also how the bump MR that
// would add it gets built) - leave the placeholder in place and say what to add.
const unresolved = rendered.filter(({ content }) => /\{\{\w+\}\}/.test(content));
if (unresolved.length > 0) {
  console.warn(
    'sync:agents - unresolved template variables, add them to .rulesync/sync.json vars:',
  );
  for (const { path, content } of unresolved) {
    console.warn(`  ${path}: ${[...new Set(content.match(/\{\{\w+\}\}/g))].join(' ')}`);
  }
}

// Tracking a path is how this repo says "mine": .gitignore does not apply to it, so writing
// would replace the committed content and leave a permanently dirty file. Skip those and
// name them - opting one into being generated is a deliberate `git rm --cached`.
const trackedPaths = new Set(gitTracked(rendered.map(({ path }) => path)));
const owned = rendered.filter(({ path }) => trackedPaths.has(path) && !NEVER_IGNORED.has(path));

for (const { path, content } of rendered) {
  if (trackedPaths.has(path) && !NEVER_IGNORED.has(path)) {
    continue;
  }
  const target = join(ROOT, path);
  mkdirSync(dirname(target), { recursive: true });
  if (!existsSync(target) || readFileSync(target, 'utf8') !== content) {
    writeFileSync(target, content);
  }
}

const raiseCodexInstructionsLimit = () => {
  if (gitTracked([CODEX_CONFIG]).length > 0) {
    return;
  }
  const target = join(ROOT, CODEX_CONFIG);
  const existing = existsSync(target) ? readFileSync(target, 'utf8') : '';
  const rest = existing.replace(/^project_doc_max_bytes\s*=.*\n?/gm, '');
  const next = `${CODEX_INSTRUCTIONS_LIMIT}\n${rest}`;
  if (next !== existing) {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, next);
  }
};
raiseCodexInstructionsLimit();

// Git must ignore exactly what this script writes, so a template that gains or loses a
// file cannot leave an untracked stray behind. The block is rewritten in place; anything
// outside the markers is left alone.
const BEGIN = '# BEGIN synced-agents (generated by tools/sync-agents.mjs - do not edit)';
const END = '# END synced-agents';
const gitignore = join(ROOT, '.gitignore');
// A tracked path is never ignored by git anyway - listing it would only mislead.
const ignored = rendered.filter(({ path }) => !NEVER_IGNORED.has(path) && !trackedPaths.has(path));
const block = [BEGIN, ...ignored.map(({ path }) => `/${path}`).sort(), END].join('\n');
const current = existsSync(gitignore) ? readFileSync(gitignore, 'utf8') : '';
const start = current.indexOf(BEGIN);
// Search for END after BEGIN: a stray END earlier in the file (hand-edit, bad merge) would
// otherwise splice at a negative offset and duplicate the whole block.
const end = start === -1 ? -1 : current.indexOf(END, start + BEGIN.length);
if (start !== -1 && end === -1) {
  die(`${gitignore} has a ${BEGIN} marker with no matching ${END} - repair or delete the block.`);
}
// A file the template dropped or renamed is still on disk from the last render, untracked and
// no longer ignored: delete what fell out of it. The old block lists what was rendered then,
// but after a branch switch the committed block already names the new set, so the manifest
// (outside git, per checkout) remembers what this checkout actually has on disk.
const manifest = join(ROOT, 'node_modules/.cache/sync-agents.json');
const lastHashes = (() => {
  try {
    const stored = JSON.parse(readFileSync(manifest, 'utf8'));
    return Array.isArray(stored)
      ? Object.fromEntries(stored.map((path) => [path, undefined]))
      : { ...stored };
  } catch {
    return {};
  }
})();
const lastRendered = Object.keys(lastHashes);
const lastBlock =
  start === -1
    ? []
    : current
        .slice(start + BEGIN.length, end)
        .split('\n')
        .filter((line) => line.startsWith('/'))
        .map((line) => line.slice(1));
// The block and the manifest are plain text anyone can edit: a symlinked directory on the way
// would point the delete outside the checkout, so every parent must resolve to itself.
const realRoot = realpathSync(ROOT);
const parentIsReal = (path) => {
  try {
    return realpathSync(dirname(join(ROOT, path))) === join(realRoot, dirname(path));
  } catch {
    return false;
  }
};
const stale = [...new Set([...lastBlock, ...lastRendered, ...RETIRED, ...RETIRED_OUTPUTS])]
  .filter(
    (path) =>
      RETIRED_OUTPUTS.includes(path) ||
      (SYNCED_ROOTS.some((root) => path.startsWith(root)) && !path.includes('..')),
  )
  .filter((path) => !ignored.some((file) => file.path === path) && !consumerOwned.has(path))
  .filter(parentIsReal);
// Never one this repo has since started tracking. (No paths: ls-files would list them all.)
const staleTracked = new Set(stale.length > 0 ? gitTracked(stale) : []);
const isEdited = (path) => {
  const target = join(ROOT, path);
  return (
    !RETIRED_OUTPUTS.includes(path) &&
    existsSync(target) &&
    lastHashes[path] !== hashOf(readFileSync(target, 'utf8'))
  );
};
const removable = stale.filter((path) => !staleTracked.has(path));
const kept = removable.filter(isEdited);
const keptOutputs = new Set(
  kept.map((path) => RETIRED_OUTPUTS[RETIRED.indexOf(path)]).filter(Boolean),
);
for (const path of removable.filter((path) => !kept.includes(path) && !keptOutputs.has(path))) {
  const target = join(ROOT, path);
  if (existsSync(target)) {
    unlinkSync(target);
    for (
      let dir = dirname(target);
      dir !== ROOT && readdirSync(dir).length === 0;
      dir = dirname(dir)
    ) {
      rmdirSync(dir);
    }
  }
}
if (kept.length > 0) {
  console.warn(
    `sync:agents - retired by the template but not identical to the last render, delete by hand: ${kept.join(', ')}`,
  );
}
const updated =
  start === -1
    ? `${current.trimEnd()}\n\n${block}\n`.trimStart()
    : current.slice(0, start) + block + current.slice(end + END.length);
if (updated !== current) {
  writeFileSync(gitignore, updated);
}
mkdirSync(dirname(manifest), { recursive: true });
writeFileSync(
  manifest,
  JSON.stringify(
    Object.fromEntries([
      ...kept.map((path) => [path, lastHashes[path]]),
      ...ignored.map(({ path, content }) => [path, hashOf(content)]),
    ]),
  ),
);

console.log(`sync:agents - ${rendered.length - owned.length} template-owned file(s) rendered.`);
if (owned.length > 0) {
  console.warn(
    `  ${owned.length} kept as-is because this repo tracks them: ${owned.map(({ path }) => path).join(', ')}\n` +
      `  To let the template own one, untrack it: git rm --cached <path>`,
  );
}

// Both files are tracked by every consumer, so a template bump cannot wire these hooks in.
const missingWiring = [
  [
    '.claude/settings.json',
    'guard-mr.mjs',
    'the verify gate',
    'a PreToolUse "Bash" hook running guard-mr.mjs',
  ],
  [
    '.claude/settings.json',
    'guard-review.mjs',
    'the review gate',
    'a PreToolUse "Bash" hook running guard-review.mjs',
  ],
  [
    '.claude/settings.json',
    'guard-stack.mjs',
    'the stacked-PR gate',
    'a PreToolUse "Bash" hook running guard-stack.mjs',
  ],
  [
    '.claude/settings.json',
    'guard-comments.mjs',
    'the comment gate',
    'a PreToolUse "Bash" hook running guard-comments.mjs',
  ],
  [
    '.claude/settings.json',
    'guard-sed.mjs',
    'the macOS sed gate',
    'a PreToolUse "Bash" hook running guard-sed.mjs',
  ],
  [
    '.claude/settings.json',
    'guard-branch.mjs\\""',
    'the branch-name gate',
    'a PreToolUse "Bash" hook running guard-branch.mjs',
  ],
  [
    '.claude/settings.json',
    'guard-branch.mjs\\" --post',
    'the worktree env copy',
    'a PostToolUse "Bash" hook running guard-branch.mjs --post',
  ],
  [
    'package.json',
    'oss-session.mjs',
    'the oss:session script',
    '"oss:session": "node tools/oss-session.mjs"',
  ],
  [
    'package.json',
    'guard-mr.mjs --stamp',
    'the verify gate',
    'wrap "verify" so extra arguments reach turbo and only a full run stamps: `sh -c \'turbo run <tasks> "$@" && { [ $# -gt 0 ] || node .rulesync/hooks/guard-mr.mjs --stamp; }\' verify` (POSIX sh: on Windows run it from Git Bash or WSL)',
  ],
].filter(([path, marker]) => {
  const target = join(ROOT, path);
  return existsSync(target) && !readFileSync(target, 'utf8').includes(marker);
});
for (const [path, , gate, fix] of missingWiring) {
  console.warn(`sync:agents - ${path} is missing ${gate}: ${fix} (see the template's copy).`);
}
