#!/usr/bin/env node
// PreToolUse guard: no merge/pull request until `pnpm verify` passed on the commit being sent.
// A full `pnpm verify` run (no extra arguments) ends with `node .rulesync/hooks/guard-mr.mjs
// --stamp`; a `--stamp` outside the verify script is refused. Opening an MR/PR (CLI, push option,
// REST or GraphQL) is denied unless the commit it sends was stamped: the named source branch
// (`--source-branch`, `--head`), else HEAD of a clean tree. A promotion from a shared branch was
// verified by that branch's pipeline and passes. Every create in a chain is checked, and one that
// names two different source branches is denied. Git errors fail open, like every other guard.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deny, extractCommand, readPayload } from './_shared.mjs';

const SHARED = /^(?:origin\/)?(?:main|master|dev|develop|stage|staging|prod|production)$/;
// `-R <repo>` goes before or after `pr`/`mr`; `new` is an alias of `create`.
const REPO = String.raw`(?:\s+(?:-R\s*|--repo(?:=|\s+))\S+)?`;
const CLI_CREATE = new RegExp(
  String.raw`\b(?:(gh)${REPO}\s+(?:pr${REPO}\s+(?:create|new)|stack\s+(?:submit|push))|(glab)${REPO}\s+mr${REPO}\s+(?:create|new))\b([^;&|\n]*)`,
  'g',
);
const PUSH_OPTION_CREATE = /merge_request\.create/;
// GraphQL mutations live in a quoted query, so they are matched on the raw command of an API call.
const GRAPHQL_CREATE = /\b(?:createPullRequest|mergeRequestCreate)\b/;
const API_CALL = /\b(?:gh|glab)\s+api\b/;
const REVIEW_COLLECTION = /\/(?:pulls|merge_requests)(?=["'\s?]|$)/;
// `gh api` and `glab api` default to POST once a field or body is passed.
const WRITES = /\s(?:(?:-X\s*|--method[=\s]+)POST\b|(?:-f|-F|--field|--raw-field|--input)\b)/i;
const READS = /\s(?:-X\s*|--method[=\s]+)GET\b/i;
// The source branch flag, glued (`-Hfeat/x`, `-dH x`) or not. glab's `-H` names the head repository.
const SOURCE_FLAG = {
  gh: /\s(?:--head(?:=|\s+)|-[defw]*H(?:=|\s*))['"]?([^\s'"]+)/g,
  glab: /\s(?:--source-branch(?:=|\s+)|-[fwy]*s(?:=|\s*))['"]?([^\s'"]+)/g,
};

const FILE_HEREDOC =
  /^([ \t]*(?:cat|tee)[ \t]+(?:>[ \t]*)?([\w@%+=:,./~-]+)[ \t]+<<-?[ \t]*(['"])(\w+)\3[ \t]*\n)[\s\S]*?\n[ \t]*\4[ \t]*$/gm;
const RUNS_CODE =
  /\$\(|`|[<>]\(|\||\b(?:sh|bash|zsh|dash|ksh|fish|source|eval|exec|xargs|node|deno|bun|perl|ruby|python[\d.]*)\b|(?:^|[\s;&])\.{1,2}\/|(?:^|[;&\n])[ \t]*\.[ \t]/;
const withoutFileHeredocs = (command) => {
  const files = [];
  const blanked = command.replace(FILE_HEREDOC, (_, head, file, quote, word) => {
    files.push(basename(file));
    return `${head}${word}`;
  });
  const rest = command.replace(FILE_HEREDOC, '');
  return files.length && !RUNS_CODE.test(rest) && !files.some((file) => rest.includes(file))
    ? blanked
    : command;
};

// Quoted prose (a title, a search pattern) or a quoted separator is blanked so a command named
// inside it never counts and never cuts a flag list short; a quoted single word (a branch) is kept.
const blankProse = (command) =>
  command.replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, (quoted) =>
    /[\s;&|(){}]/.test(quoted) ? '""' : quoted,
  );

// One create and nothing else, once each whole-token quoted value the shell keeps literal is set
// aside: no quote left, no separator, expansion, glob, escape, redirection or newline, and no
// `-R`/`--repo`. A quoted value that starts with `-` stays, so a quoted flag is never hidden.
const PLAIN_CREATE =
  /^[ \t]*(?:gh[ \t]+pr|glab[ \t]+mr)[ \t]+(?:create|new)(?:[ \t]+[^\s;&|$`'"(){}[\]*?\\<>!~]+)*[ \t]*$/;
const LEADING_CD =
  /^[ \t]*cd[ \t]+(?:'(\/[^'\n]*)'|"(\/[^"$`\\!\n]*)"|((?:\/|~\/)[\w@%+=:,./-]*))[ \t]*&&/;
const NAMES_REPO = /[ \t](?:-\w*R|--repo)/;
const FILE_BODY =
  /(?<=[ \t](?:--description|--body|-d|-b)(?:[ \t]+|=))"\$\(cat[ \t]+(?:\/|~\/)[\w@%+=:,./-]+\)"(?=[ \t]|$)/g;
const OUTPUT_TAIL =
  /(?:[ \t]+2>&1)?(?:[ \t]*\|[ \t]*(?:tail|head)(?:[ \t]+-n)?[ \t]+-?\d+)?[ \t]*$/;
const literals = (command) =>
  command
    .replace(FILE_BODY, '_')
    .replace(OUTPUT_TAIL, '')
    .replace(/(?<=[ \t=])(?:'([^'\n]*)'|"([^"$`\\!\n]*)")(?=[ \t]|$)/g, (quoted, single, double) =>
      (single ?? double).startsWith('-') ? quoted : '_',
    );
// `owner/repo` from a remote URL (ssh or https, with or without .git).
const slug = (value) =>
  value
    .toLowerCase()
    .replace(/\/+$/, '')
    .replace(/\.git$/, '')
    .split(/[/:]/)
    .slice(-2)
    .join('/')
    .toLowerCase();

// A push option or an API call opens the MR/PR from HEAD.
const opensFromHead = (raw, command) =>
  PUSH_OPTION_CREATE.test(command) ||
  (API_CALL.test(command) &&
    (GRAPHQL_CREATE.test(raw) ||
      (REVIEW_COLLECTION.test(raw) && WRITES.test(command) && !READS.test(command))));

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
const STAMPS_KEPT = 200;
const stampFile = (root) =>
  join(resolve(root, git(root, 'rev-parse', '--git-common-dir')), 'verified-heads');
const readStamps = (root) => {
  try {
    return readFileSync(stampFile(root), 'utf8').split('\n').filter(Boolean);
  } catch {
    return [];
  }
};

const checkout = (cwd) => {
  try {
    const root = git(cwd, 'rev-parse', '--show-toplevel');
    return {
      root,
      head: git(root, 'rev-parse', 'HEAD'),
      isClean: git(root, 'status', '--porcelain') === '',
    };
  } catch {
    return undefined;
  }
};

const branchCommit = (root, branch) => {
  for (const ref of [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`]) {
    try {
      return git(root, 'rev-parse', '--verify', '-q', `${ref}^{commit}`);
    } catch {
      // try the next ref
    }
  }
  return '';
};

if (process.argv.includes('--stamp')) {
  if (process.env.npm_lifecycle_event !== 'verify') {
    process.stderr.write('--stamp is recorded by `pnpm verify` only: run `pnpm verify`.\n');
    process.exit(1);
  }
  const state = checkout(process.cwd());
  if (state?.isClean) {
    const kept = readStamps(state.root).filter((head) => head !== state.head);
    const file = stampFile(state.root);
    writeFileSync(
      `${file}.${process.pid}`,
      `${[...kept, state.head].slice(-STAMPS_KEPT).join('\n')}\n`,
    );
    renameSync(`${file}.${process.pid}`, file);
  } else {
    process.stderr.write(
      'verify passed on uncommitted changes: commit, then rerun `pnpm verify` before opening an MR/PR.\n',
    );
  }
  process.exit(0);
}

const payload = readPayload();
const raw = withoutFileHeredocs(extractCommand(payload));
const into = LEADING_CD.exec(raw);
const bare = into?.[3];
const cdPath =
  into?.[1] ??
  into?.[2] ??
  (bare?.startsWith('~') ? process.env.HOME && process.env.HOME + bare.slice(1) : bare);
const target = cdPath && !/(?:^|\/)\.\.?(?:\/|$)/.test(cdPath) ? cdPath : undefined;
const rest = target ? raw.slice(into[0].length) : raw;
// A command handed to a shell (`sh -c '...'`, `eval "..."`) runs its quoted text: read it unquoted.
const command = /\b(?:\w*sh\s+-\w*c|eval)\b/.test(raw)
  ? raw.replace(/['"]/g, ' ')
  : blankProse(raw);
// The source branch of each create in the chain, `undefined` for HEAD; `gh pr create --head
// owner:branch` names the fork too. A create naming two different ones is ambiguous.
const sources = [...command.matchAll(CLI_CREATE)].map((create) => {
  const named = [
    ...new Set(
      [...create[3].matchAll(SOURCE_FLAG[create[1] ?? create[2]])].map((flag) =>
        flag[1].replace(/^[^:]+:/, ''),
      ),
    ),
  ];
  if (named.length > 1) {
    deny(
      `Blocked: this command names more than one source branch (${named.join(', ')}); name one.`,
    );
  }
  return named[0];
});
if (opensFromHead(raw, command)) {
  sources.push(undefined);
}
const pending = sources.filter((source) => !source || !SHARED.test(source));
if (pending.length === 0) {
  process.exit(0);
}
const state = checkout(target ?? payload.cwd ?? process.cwd());
if (!state || !existsSync(join(state.root, '.rulesync', 'hooks', 'guard-mr.mjs'))) {
  // Not a checkout of this repository: it has no stamp, so its own rules apply to a plain create.
  // The guarded repository is the one this hook file lives in.
  let foreign = false;
  try {
    const origin = slug(
      git(dirname(fileURLToPath(import.meta.url)), 'remote', 'get-url', 'origin'),
    );
    // As gh reads them: `git remote -v` applies `insteadOf` rewrites and lists push URLs too.
    const urls = git(state.root, 'remote', '-v')
      .split('\n')
      // A URL with whitespace in it is read differently by gh (last token): it proves nothing.
      .map((line) => /^\S+\t(\S+) \((?:fetch|push)\)$/.exec(line)?.[1] ?? '');
    // gh parses a remote as a URL (decodes `%XX`, drops `?`/`#`, resolves dot segments), so a URL
    // whose text could resolve elsewhere than it reads proves nothing.
    foreign = urls.every(
      (url) => url && !/[?#%]|\/\.\.?(?:\/|$)/.test(url) && slug(url) !== origin,
    );
  } catch {
    // no git here, no origin to compare, or no remote: nothing proves where it lands
  }
  const flat = literals(rest);
  if (!foreign || !PLAIN_CREATE.test(flat) || NAMES_REPO.test(flat)) {
    deny(
      `Blocked: ${state?.root ?? 'this directory'} is not a checkout of the repository this hook guards, so only one plain \`gh pr create\`/\`glab mr create\` runs there: at most a leading \`cd <absolute path> &&\`, a body as \`--body-file <file>\` or \`--description "$(cat <absolute path>)"\`, an optional trailing \`2>&1 | tail -n <n>\`, no other shell syntax, no \`-R\`, and no remote pointing at the guarded repository. ${foreign ? 'This command has other shell syntax or -R.' : 'No remote here proves it is another repository: there is none, one cannot be read, or one points at the guarded repository (then open it from that checkout, where the verify stamp is checked).'}`,
    );
  }
  process.exit(0);
}
const stamps = new Set(readStamps(state.root));
for (const source of pending) {
  const sent = source ? branchCommit(state.root, source) : state.head;
  // Only the checked-out commit can carry uncommitted edits.
  if (!sent || (sent === state.head && !state.isClean) || !stamps.has(sent)) {
    deny(
      `Blocked: ${sent ? `commit ${sent.slice(0, 9)}` : `branch ${source}`} has no verify stamp. Run \`pnpm verify\` (no extra arguments) on a clean checkout of it, in any worktree of this repository, then retry the same command.`,
    );
  }
}
process.exit(0);
