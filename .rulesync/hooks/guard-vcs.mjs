#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { deny, extractCommand, readPayload } from './_shared.mjs';

const SHARED = /^(?:origin\/)?(?:main|master|dev|develop|stage|staging|prod|production)$/;
const REPO = String.raw`(?:\s+(?:-R\s*|--repo(?:=|\s+))\S+)?`;
const PREFIX = String.raw`^(?:(?:env\s+)?\w+=\S*\s+)*(?:(?:command|env|time|nohup)\s+)?(?:\S*/)?`;

const blankProse = (command) =>
  command.replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, (quoted) =>
    /[\s;&|(){}]/.test(quoted) ? '""' : quoted,
  );

const git = (cwd, ...args) => {
  try {
    return execFileSync('git', ['-C', cwd, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
};

const branchCommit = (dir, branch) =>
  git(dir, 'rev-parse', '--verify', '-q', `refs/heads/${branch}^{commit}`) ||
  git(dir, 'rev-parse', '--verify', '-q', `refs/remotes/origin/${branch}^{commit}`);

const stampFile = (root) => join(root, 'node_modules', '.cache', 'verify-head');

const checkout = (cwd) => {
  const root = git(cwd, 'rev-parse', '--show-toplevel');
  const head = root ? git(root, 'rev-parse', 'HEAD') : '';
  if (!head) {
    return undefined;
  }
  return { root, head, isClean: git(root, 'status', '--porcelain') === '' };
};

const recordVerifiedHead = () => {
  if (process.env.npm_lifecycle_event !== 'verify') {
    process.stderr.write('--stamp is recorded by `pnpm verify` only: run `pnpm verify`.\n');
    process.exit(1);
  }
  const state = checkout(process.cwd());
  if (state?.isClean) {
    mkdirSync(dirname(stampFile(state.root)), { recursive: true });
    writeFileSync(stampFile(state.root), state.head);
  } else {
    process.stderr.write(
      'verify passed on uncommitted changes: commit, then rerun `pnpm verify` before opening an MR/PR.\n',
    );
  }
  process.exit(0);
};

const CLI_CREATE = new RegExp(
  String.raw`\b(?:(gh)${REPO}\s+(?:pr${REPO}\s+(?:create|new)|stack\s+(?:submit|push))|(glab)${REPO}\s+mr${REPO}\s+(?:create|new))\b([^;&|\n]*)`,
  'g',
);
const PUSH_OPTION_CREATE = /merge_request\.create/;
const GRAPHQL_CREATE = /\b(?:createPullRequest|mergeRequestCreate)\b/;
const API_CALL = /\b(?:gh|glab)\s+api\b/;
const REVIEW_COLLECTION = /\/(?:pulls|merge_requests)(?=["'\s?]|$)/;
const CREATE_WRITES =
  /\s(?:(?:-X\s*|--method[=\s]+)POST\b|(?:-f|-F|--field|--raw-field|--input)\b)/i;
const READS = /\s(?:-X\s*|--method[=\s]+)GET\b/i;
const QUOTED_SOURCE_FLAG = {
  gh: /\s(?:--head(?:=|\s+)|-[defw]*H(?:=|\s*))['"]?([^\s'"]+)/g,
  glab: /\s(?:--source-branch(?:=|\s+)|-[fwy]*s(?:=|\s*))['"]?([^\s'"]+)/g,
};

const opensFromHead = (raw, command) =>
  PUSH_OPTION_CREATE.test(command) ||
  (API_CALL.test(command) &&
    (GRAPHQL_CREATE.test(raw) ||
      (REVIEW_COLLECTION.test(raw) && CREATE_WRITES.test(command) && !READS.test(command))));

const requireVerifiedSource = (raw, cwd) => {
  const command = blankProse(raw);
  const sources = [...command.matchAll(CLI_CREATE)].map((create) => {
    const named = [
      ...new Set(
        [...create[3].matchAll(QUOTED_SOURCE_FLAG[create[1] ?? create[2]])].map((flag) =>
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
    return;
  }
  const state = checkout(cwd);
  if (!state) {
    return;
  }
  const stamp = existsSync(stampFile(state.root))
    ? readFileSync(stampFile(state.root), 'utf8').trim()
    : '';
  for (const source of pending) {
    const sent = source ? branchCommit(state.root, source) : state.head;
    if (!sent || (sent === state.head && !state.isClean) || stamp !== sent) {
      deny(
        'Blocked: run `pnpm verify` (no extra arguments) on a clean checkout of the commit this merge/pull request sends. It records the verified commit; this check compares it with that commit.',
      );
    }
  }
};

const wiresReviewGate = (root) =>
  [
    ['.rulesync', 'hooks.json'],
    ['.claude', 'settings.json'],
  ].some((file) => {
    try {
      return /guard-(?:vcs|review)\.mjs/.test(readFileSync(join(root, ...file), 'utf8'));
    } catch {
      return false;
    }
  });
const GIT_PUSH = new RegExp(`${PREFIX}git((?:\\s+(?:-[cC]\\s+\\S+|--\\S+))*)\\s+push\\b(.*)$`);
const OPENS_REVIEW = new RegExp(
  `${PREFIX}(?:(gh)${REPO}\\s+(?:pr${REPO}\\s+(?:create|new)|stack\\s+(?:submit|push))|(glab)${REPO}\\s+mr${REPO}\\s+(?:create|new))\\b(.*)$`,
);
const FORGE_CLI = new RegExp(`${PREFIX}(gh|glab)\\s+(.*)$`);
const MERGE_API = /\/merge(?=$|[?\s"'])/;
const MERGE_WRITES =
  /\s(?:(?:-X\s*|--method[=\s]+)(?:PUT|POST)\b|(?:-f|-F|--field|--raw-field|--input)\b)/i;
const GRAPHQL_MERGE =
  /\b(?:mergePullRequest|mergeRequestAccept|enqueuePullRequest|enablePullRequestAutoMerge)\b/;
const SOURCE_FLAG = {
  gh: /\s(?:--head(?:=|\s+)|-[defw]*H(?:=|\s*))(\S+)/g,
  glab: /\s(?:--source-branch(?:=|\s+)|-[fwy]*s(?:=|\s*))(\S+)/g,
};
const MOVES_HEAD = new RegExp(
  `${PREFIX}(?:git(?:\\s+(?:-[cC]\\s+\\S+|--\\S+))*\\s+(?:commit|merge|rebase|reset|checkout|switch|cherry-pick|revert|pull|am|stash|update-ref|symbolic-ref\\s+(?:-m\\s+\\S+\\s+)?HEAD\\s+\\S+|bisect\\s+(?:start|good|bad|new|old|skip|reset|run|replay)|branch\\s+(?:-[mM]|--move))|gh${REPO}\\s+pr${REPO}\\s+checkout|glab${REPO}\\s+mr${REPO}\\s+checkout)\\b`,
);
const NEW_BRANCH = /\s(?:checkout\s+-[bB]|switch\s+-[cC])\s+(\S+)\s*$/;
const DIR_FLAG = /\s-C\s+(\S+)/;
const VALUED = /^(?:-o|--push-option|--repo|--receive-pack|--exec)$/;

const isHandMerge = (segment) => {
  const cli = FORGE_CLI.exec(segment);
  if (!cli) {
    return false;
  }
  const words = cli[2].split(/\s+/);
  const command = words.findIndex((word) => /^(?:pr|stack|mr)$/.test(word));
  const subcommand = words
    .slice(command + 1)
    .find((word, i, rest) => !word.startsWith('-') && !/^(?:-R|--repo)$/.test(rest[i - 1]));
  return (
    (command >= 0 && /^(?:merge|accept)$/.test(subcommand ?? '')) ||
    (words.includes('api') && MERGE_API.test(cli[2]) && MERGE_WRITES.test(` ${cli[2]}`))
  );
};

const movesNothing = (segment) => {
  const created = NEW_BRANCH.exec(segment);
  return created
    ? !SHARED.test(created[1].replace(/['"\\]/g, ''))
    : /\sstash\s+(?:list|show)\b/.test(segment);
};

const unquote = (path) =>
  path.replace(/^['"]|['"]$/g, '').replace(/^~(?=\/)/, process.env.HOME ?? '~');
const within = (cwd, path) => {
  const dir = unquote(path);
  return isAbsolute(dir) ? dir : resolve(cwd, dir);
};

const segments = (command) =>
  blankProse(command)
    .split(/&&|\|\||(?<![>&])&(?![>&])|[;|\n(){}]/)
    .map((part) => part.replace(/(?:^|\s)#.*$/, '').trim())
    .filter(Boolean);

const pushWords = (pushArgs) => {
  const args = pushArgs.trim().split(/\s+/).filter(Boolean);
  const positional = args.filter((arg, i) => !arg.startsWith('-') && !VALUED.test(args[i - 1]));
  const hasRepo = args.some((arg) => /^--repo(?:=|$)/.test(arg));
  return { args, refs: hasRepo ? positional : positional.slice(1) };
};

const sendsNothingNew = (pushArgs) => {
  const { args, refs } = pushWords(pushArgs);
  return (
    args.some((arg) => arg === '--delete' || arg === '-d') ||
    (refs.length > 0 && refs.every((ref) => ref.startsWith(':'))) ||
    (args.includes('--tags') && refs.length === 0)
  );
};

const reviewTarget = (segment, cwd) => {
  if (/^cd\s/.test(segment)) {
    return null;
  }
  const push = GIT_PUSH.exec(segment);
  if (push) {
    const dir = DIR_FLAG.exec(push[1]);
    return {
      dir: dir ? within(cwd, dir[1]) : cwd,
      opensReview: false,
      pushArgs: push[2],
      pushOptions: push[1],
      sendsNothingNew: sendsNothingNew(push[2]),
    };
  }
  const opens = OPENS_REVIEW.exec(segment);
  if (!opens) {
    return null;
  }
  const sources = [
    ...new Set(
      [...opens[3].matchAll(SOURCE_FLAG[opens[1] ?? opens[2]])].map((flag) =>
        unquote(flag[1]).replace(/^[^:]+:/, ''),
      ),
    ),
  ];
  if (sources.length > 1) {
    deny(
      `Blocked: this command names more than one source branch (${sources.join(', ')}); name one.`,
    );
  }
  const [source] = sources;
  if (source && SHARED.test(source)) {
    return null;
  }
  return { dir: cwd, opensReview: true, isDraft: opensAsDraft(opens[3]), source };
};

const BOOLEAN_FLAG =
  /^(?:--(?:draft|fill|fill-first|fill-verbose|web|dry-run|no-maintainer-edit|remove-source-branch|squash-before-merge|allow-collaboration|copy-issue-labels|yes|wip|no-editor)|-[dfwy]+)$/;

const opensAsDraft = (args) =>
  args
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .reduce(
      ({ draft, skip }, arg) => {
        if (skip) {
          return { draft, skip: false };
        }
        const valued = arg.startsWith('-') && !arg.includes('=') && !BOOLEAN_FLAG.test(arg);
        if (arg === '--draft' || arg === '--draft=true' || /^-[fwy]*d[fwy]*$/.test(arg)) {
          return { draft: true, skip: false };
        }
        if (arg.startsWith('--draft=')) {
          return { draft: false, skip: false };
        }
        return { draft, skip: valued };
      },
      { draft: false, skip: false },
    ).draft;

const sentCommit = (dir, source) =>
  source ? branchCommit(dir, source) : git(dir, 'rev-parse', 'HEAD');

const CONFIGURES_PUSH = /GIT_CONFIG|--config-env|\bgit\s+(?:-\S+\s+)*config\b/;

const configuredRefspecs = (dir, pushOptions, raw) =>
  CONFIGURES_PUSH.test(raw) ||
  /(?:^|\s)-c\s+\S*(?:push|remote\.)/i.test(pushOptions) ||
  git(dir, 'config', '--get-regexp', String.raw`^remote\..*\.push$`) !== '' ||
  git(dir, 'config', '--get', 'push.default') === 'matching';

const pushedCommits = (dir, pushArgs, pushOptions, raw) => {
  const sources = pushWords(pushArgs)
    .refs.map(
      (spec) =>
        spec
          .replace(/['"\\]/g, '')
          .replace(/^\+/, '')
          .split(':')[0],
    )
    .filter(Boolean);
  if (sources.length === 0) {
    const { args } = pushWords(pushArgs);
    if (
      args.some((arg) => /^--(?:all|mirror|branches)$/.test(arg)) ||
      configuredRefspecs(dir, pushOptions, raw)
    ) {
      deny(
        'Blocked: `git push` without a refspec would send more than HEAD (--all, --mirror, or a configured push refspec or push.default=matching); name the branch to push.',
      );
    }
    return [git(dir, 'rev-parse', 'HEAD')];
  }
  return sources.map((source) => {
    if (source.includes('*')) {
      deny(
        `Blocked: \`git push\` names the wildcard source ${source}; push each branch by name so its review can be checked.`,
      );
    }
    if (/^(?:HEAD|@)$/.test(source)) {
      return git(dir, 'rev-parse', 'HEAD');
    }
    const commit = [source, `refs/heads/${source}`, `refs/remotes/origin/${source}`]
      .map((name) => git(dir, 'rev-parse', '--verify', '-q', `${name}^{commit}`))
      .find(Boolean);
    if (!commit) {
      deny(
        `Blocked: \`${source}\` is not a commit here, so the review of what the push sends cannot be checked; fetch it, then retry.`,
      );
    }
    return commit;
  });
};

const ANY_VERDICT = /^(?:APPROVED|GO|NO-GO)\b/i;
const GO_VERDICT = /^(?:APPROVED|GO\b)/i;

const verdictsIn = (dir, head) => {
  const reviews = join(dir, '.claude', 'reviews');
  if (!existsSync(reviews)) {
    return [];
  }
  return readdirSync(reviews)
    .filter((name) => name.endsWith('.json'))
    .flatMap((name) => {
      try {
        const state = JSON.parse(readFileSync(join(reviews, name), 'utf8'));
        const verdict = String(state.verdict ?? '');
        return String(state.sha ?? '').toLowerCase() === head && ANY_VERDICT.test(verdict)
          ? [verdict]
          : [];
      } catch {
        return [];
      }
    });
};

const verdictsFor = (dirs, head) =>
  dirs.flatMap((dir) => {
    try {
      return verdictsIn(dir, head);
    } catch {
      return [];
    }
  });

const SCRIPTS = ['check.mjs', 'role.mjs', 'preflight.mjs'];

const BASE_BRANCH = /^(?:main|master|dev|develop|stage|staging)$/;
const ROLES = '.rulesync/roles.json';

const readRoles = (dir) => {
  try {
    return readFileSync(join(dir, ROLES), 'utf8');
  } catch {
    return null;
  }
};

const configuredBase = (top, checkouts) => {
  const trackedAtOrigin = git(top, 'show', `origin/HEAD:${ROLES}`) || null;
  const texts = [trackedAtOrigin, ...checkouts.map(readRoles)].filter((text) => text !== null);
  for (const text of texts) {
    try {
      const { base } = JSON.parse(text);
      if (BASE_BRANCH.test(base ?? '')) {
        return { base, hasRoles: true };
      }
    } catch {
      continue;
    }
  }
  return { hasRoles: texts.length > 0 };
};

const trustedCheck = (top, mainCheckout, base) => {
  if (!git(top, 'rev-parse', '--verify', '-q', `origin/${base}^{commit}`)) {
    deny(
      `Blocked: the sdlc check cannot run, base ref origin/${base} is missing: git fetch origin. A setup problem and not a review round.`,
    );
  }
  const sources = SCRIPTS.map((name) => git(top, 'show', `origin/${base}:tools/sdlc/${name}`));
  if (sources.every(Boolean)) {
    const dir = mkdtempSync(join(tmpdir(), 'sdlc-base-'));
    SCRIPTS.forEach((name, index) => writeFileSync(join(dir, name), `${sources[index]}\n`));
    return { script: join(dir, 'check.mjs'), cleanup: dir };
  }
  const rendered = join(mainCheckout, 'tools', 'sdlc', 'check.mjs');
  const isRender = !git(mainCheckout, 'ls-files', 'tools/sdlc/check.mjs');
  return existsSync(rendered) && isRender ? { script: rendered } : undefined;
};

const runCheck = (top, mainCheckout, head, needsGo) => {
  const { base, hasRoles } = configuredBase(top, [mainCheckout, top]);
  if (!hasRoles) {
    return [];
  }
  if (!base) {
    deny(
      `Blocked: the sdlc check cannot run, ${ROLES} names no valid shared-branch "base" at origin/HEAD or in this checkout. A setup problem and not a review round.`,
    );
  }
  const trusted = trustedCheck(top, mainCheckout, base);
  if (!trusted) {
    return [];
  }
  const child = spawnSync(
    process.execPath,
    [
      trusted.script,
      'build',
      '--static',
      needsGo ? '--verdict' : '--reviewed',
      '--allow-locked',
      '--base',
      `origin/${base}`,
      '--head',
      head,
    ],
    { cwd: top, encoding: 'utf8' },
  );
  if (trusted.cleanup) {
    rmSync(trusted.cleanup, { recursive: true, force: true });
  }
  if (child.status === 0) {
    return [];
  }
  let report = {};
  try {
    report = JSON.parse(child.stdout);
  } catch {
    report = { error: child.stderr.trim() };
  }
  const failures = (report.checks ?? [])
    .filter((entry) => !entry.pass)
    .flatMap((entry) => entry.lines.map((line) => `${entry.name}: ${line}`));
  deny(
    child.status === 1
      ? `Blocked: the sdlc check is red.\n${failures.join('\n')}`
      : `Blocked: the sdlc check cannot run, a setup problem and not a review round: ${report.error}`,
  );
};

const pushesShared = (dir, pushArgs, branch) => {
  if (/\s--(?:all|mirror)\b/.test(pushArgs)) {
    return true;
  }
  const { args, refs: specs } = pushWords(pushArgs);
  const refs = specs.map((spec) => spec.replace(/['"\\]/g, ''));
  if (refs.length === 0) {
    if (args.includes('--tags')) {
      return false;
    }
    const destination = git(dir, 'rev-parse', '--abbrev-ref', '@{push}').replace(/^[^/]+\//, '');
    return SHARED.test(destination || branch);
  }
  return refs.some((spec) => {
    const destination = spec.replace(/^\+/, '').split(':').pop();
    return (
      destination.includes('*') ||
      SHARED.test(
        (/^(?:HEAD|@)$/.test(destination) ? branch : destination).replace(
          /^(?:refs\/)?(?:heads\/)?/,
          '',
        ),
      )
    );
  });
};

const requireReview = (
  { dir, isDraft, opensReview, pushArgs, pushOptions, sendsNothingNew, source },
  raw,
) => {
  const branch = git(dir, 'rev-parse', '--abbrev-ref', 'HEAD');
  if (pushArgs !== undefined && branch && pushesShared(dir, pushArgs, branch)) {
    deny(
      'Blocked: nobody pushes to or deletes a shared branch by hand. Push a topic branch and open a merge/pull request; the merge bot merges it. A person can still push from their own terminal.',
    );
  }
  if (sendsNothingNew) {
    return;
  }
  const top = git(dir, 'rev-parse', '--show-toplevel');
  const common = git(dir, 'rev-parse', '--git-common-dir');
  if (!top || !common || (opensReview && !source && SHARED.test(branch))) {
    return;
  }
  if (!wiresReviewGate(top)) {
    return;
  }
  const mainCheckout = dirname(isAbsolute(common) ? common : resolve(dir, common));
  const checkouts = [...new Set([top, mainCheckout])];
  const heads = [
    ...new Set(
      (pushArgs === undefined
        ? [sentCommit(dir, source)]
        : pushedCommits(dir, pushArgs, pushOptions, raw)
      ).filter(Boolean),
    ),
  ];
  if (heads.length === 0) {
    if (source) {
      deny(`Blocked: \`${source}\` is not a local or fetched branch here; fetch it, then retry.`);
    }
    return;
  }
  for (const head of heads) {
    const verdicts = verdictsFor(checkouts, head);
    if (verdicts.length === 0) {
      deny(
        `Blocked: no review of commit ${head.slice(0, 9)}. Run \`deliver\` for a ticket, or the \`review\` skill on this branch, then push. A GO or a NO-GO record is enough to push and open a draft; only \`gh pr ready\` needs GO. A person can still push from their own terminal.`,
      );
    }
    if (opensReview && !isDraft && !verdicts.some((verdict) => GO_VERDICT.test(verdict))) {
      deny(
        `Blocked: commit ${head.slice(0, 9)} has no GO review, so it opens only as a draft: add \`--draft\` and the \`needs-human\` label.`,
      );
    }
    runCheck(top, mainCheckout, head, false);
  }
};

const GRAPHQL_READY = /\bmarkPullRequestReadyForReview\b/;

const prHead = (cwd, args) => {
  try {
    return execFileSync(
      'gh',
      ['pr', 'view', ...args, '--json', 'headRefOid', '--jq', '.headRefOid'],
      {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    )
      .trim()
      .toLowerCase();
  } catch {
    return '';
  }
};

const NAMES_REPO = (args) => args.some((arg) => /^(?:-R|--repo(?:=.*)?|https?:\/\/.*)$/.test(arg));

const requireGoForReady = (args, cwd) => {
  const top = git(cwd, 'rev-parse', '--show-toplevel');
  const common = git(cwd, 'rev-parse', '--git-common-dir');
  if (!top || !common || !wiresReviewGate(top)) {
    if (NAMES_REPO(args)) {
      deny(
        'Blocked: `gh pr ready` names a repository from outside its checkout, so its review cannot be checked. Run it from the PR branch checkout.',
      );
    }
    return;
  }
  const head = prHead(cwd, args);
  if (!/^[0-9a-f]{40}$/.test(head)) {
    deny(
      'Blocked: `gh pr ready` could not read the pull request head with `gh pr view`, so its review cannot be checked. Run it from the PR branch checkout, or name the PR.',
    );
  }
  const mainCheckout = dirname(isAbsolute(common) ? common : resolve(cwd, common));
  if (
    !verdictsFor([...new Set([top, mainCheckout])], head).some((verdict) =>
      GO_VERDICT.test(verdict),
    )
  ) {
    deny(
      `Blocked: \`gh pr ready\` needs a GO review of the PR head ${head.slice(0, 9)}. A NO-GO pull request stays a draft with the \`needs-human\` label until a person reviews it.`,
    );
  }
  runCheck(top, mainCheckout, head, true);
};

const guardReviewAndMerge = (raw, startCwd) => {
  let cwd = startCwd;
  let headMoved = false;
  for (const segment of segments(raw)) {
    const cd = /^cd\s+(\S+)$/.exec(segment);
    if (cd) {
      cwd = within(cwd, cd[1]);
    }
    if (isHandMerge(segment) || (/\b(?:gh|glab)\s/.test(segment) && GRAPHQL_MERGE.test(raw))) {
      deny(
        'Blocked: the merge bot merges, never an agent. Leave the merge/pull request to it; a person who has to merge by hand runs it from their own terminal (`! <command>` in Claude Code).',
      );
    }
    const target = reviewTarget(segment, cwd);
    if (target && headMoved && !target.sendsNothingNew) {
      deny(
        'Blocked: an earlier command in this chain can move HEAD, and this check runs before any of it. Commit first, get the `review` skill to approve that commit, then push or open the merge/pull request as its own command.',
      );
    }
    if (target) {
      requireReview(target, raw);
    }
    headMoved ||= MOVES_HEAD.test(segment) && !movesNothing(segment);
  }
};

const START = String.raw`^[\s(!{]*(?:[\w-]+\s*\(\)\s*[({]*\s*)?(?:(?:do|then|else|if|elif|while|until)\s+)?(?:(?:\w+=\S*|(?:command|env|exec|eval|nice|time|nohup|sudo|npx|pnpm\s+exec|xargs)(?:\s+-\S+)*|g?timeout(?:\s+-\S+)*\s+\S+)\s+["']?)*(?:\S*/)?`;
const POST_CLI = new RegExp(
  START + String.raw`(?:gh\s+(?:pr|issue)\s+comment|glab\s+(?:mr|issue)\s+(?:note|comment))\b`,
);
const GH_PR_REVIEW = new RegExp(START + String.raw`gh\s+pr\s+review\b`);
const REVIEW_WITH_TEXT = /\s(?:-[cbrF]|--comment|--request-changes|--body|--body-file)/;
const POST_API_CALL = new RegExp(START + String.raw`(?:gh|glab)\s+api\b`);
const POST_PATH = /\/(?:comments|(?:draft_)?notes|reviews)(?=[/"'\s?]|$)/;
const REACTION_PATH =
  /\/(?:comments|notes)\/[^/\s"'?]+\/(?:reactions|award_emoji)(?:\/[^/\s"'?]*)?/g;
const DISCUSSIONS = /\/discussions\/?(?=["'\s?]|$)/;
const GRAPHQL = /\s["']?(?:\S*\/)?graphql(?=["'\s]|$)/;
const EXPLICIT_METHODS = /\s(?:-X\s*|--method[=\s]+)["']?([A-Za-z]+)/g;
const REPO_FLAG = /\s(?:-R\s*|--repo(?:=|\s+))\S+/g;
const FIELDS = /\s(?:-[fF]|--(?:raw-)?field\b|--input\b)/;
const POST_MUTATION =
  /\b(?:addComment|addPullRequestReview\w*|submitPullRequestReview|updateIssueComment|updatePullRequestReview\w*|create(?:Diff|ImageDiff)?Note|createDiscussion|updateNote)\b/;
const OPAQUE_QUERY = /query=["']?(?:@|\$(?!\(cat\s*<<)|`)|--input\b/;
const SHELL_SCRIPT = /\b(?:ba|z|da)?sh\s+-\w*c\s+(["'])([\s\S]*?)\1/g;

const READY_REPO = String.raw`(?:\s+(?:-R\s*|--repo(?:=|\s+))\S+)*`;
const NAMED_COMMAND = String.raw`(?:\bg\s*h\b|\$\{?\w+\}?|\x60|\$\()[\s\S]*?\b`;
const MENTIONS_READY = new RegExp(`${NAMED_COMMAND}pr${READY_REPO}\\s+ready\\b`);
const MENTIONS_CREATE = new RegExp(
  `${NAMED_COMMAND}(?:pr${READY_REPO}\\s+(?:create|new)|mr${READY_REPO}\\s+(?:create|new)|stack\\s+(?:submit|push))\\b`,
);
const PLAIN_ARG = String.raw`[\w./:#=@+-]+`;
const PLAIN_READY = new RegExp(
  `^gh((?:\\s+(?:-R\\s*|--repo(?:=|\\s+))${PLAIN_ARG})*)\\s+pr((?:\\s+(?:-R\\s*|--repo(?:=|\\s+))${PLAIN_ARG})*)\\s+ready((?:\\s+${PLAIN_ARG})*)\\s*$`,
);
const PLAIN_ONLY =
  'Blocked: run `gh pr ready <number>` as a plain command of its own, with no wrapper, quotes or variables, so its review can be checked.';

const HEREDOC_BODY = /(\bcat\s*)<<-?\s*(['"]?)(\w+)\2[^\n]*\n[\s\S]*?\n\s*\3(?=\s|\)|$)/g;
const PROSE_VALUE =
  /(\s(?:-[tbm]|--(?:title|body|message|description))(?:=|\s+))("(?:[^"\\]|\\.)*"|'[^']*')/g;
const RUNS_CODE = /`|\$\((?!cat\s*<<)/;
const literalHeredocs = (text) =>
  text.replace(HEREDOC_BODY, (body, cat, quote) =>
    quote || !RUNS_CODE.test(body.slice(cat.length)) ? `${cat}<<EOF` : body,
  );
const withoutProse = (command) =>
  literalHeredocs(command).replace(PROSE_VALUE, (value, flag, quoted) =>
    quoted.startsWith('"') && RUNS_CODE.test(literalHeredocs(quoted)) ? value : `${flag}x`,
  );
const FORGE_WORD = /^(?:\S*\/)?(?:gh|glab)$|^\$\{?\w+\}?$/;
const dynamicSubcommand = (plain) =>
  plain
    .split(/&&|\|\||[;|&\n()]/)
    .map((part) => part.trim().split(/\s+/))
    .some((words) => {
      const at = words.findIndex((word) => FORGE_WORD.test(word));
      if (at === -1) {
        return false;
      }
      const subcommand = [];
      for (let i = at + 1; i < words.length && subcommand.length < 2; i += 1) {
        if (/^(?:-R|--repo)$/.test(words[i])) {
          i += 1;
        } else if (!words[i].startsWith('-') || /[$`]/.test(words[i])) {
          subcommand.push(words[i]);
        }
      }
      const [group, verb = ''] = subcommand;
      return (
        /[$`]/.test(group ?? '') ||
        (/^(?:pr|mr|stack|alias)$/.test(group ?? '') && /[$`]/.test(verb))
      );
    });
const count = (pattern, text) => [...text.matchAll(new RegExp(pattern.source, 'g'))].length;

const guardReady = (raw, cwd) => {
  const joined = raw.replace(/\\\r?\n/g, ' ');
  const plain = withoutProse(joined).replace(/['"\\]/g, '');
  if (/\bgh\s+alias\s+(?:set|import)\b/.test(plain)) {
    deny('Blocked: agent sessions add no gh aliases; an alias hides the command from the guards.');
  }
  const unquoted = joined.replace(/'[^']*'/g, "''");
  if (
    /\b(?:gh|glab)\s/.test(plain) &&
    (GRAPHQL_READY.test(joined.replace(/['"\\]/g, '')) ||
      (/\bgraphql\b/.test(plain) && /\bmutation\b/.test(joined) && /\$\{?\w|`/.test(unquoted)))
  ) {
    deny(
      'Blocked: mark a draft ready with `gh pr ready`, and keep a GraphQL mutation in single quotes so the guards can read it.',
    );
  }
  const command = blankProse(joined);
  if (opensFromHead(raw, command) || opensFromHead(plain, blankProse(plain))) {
    deny('Blocked: open a pull request with `gh pr create --draft`, which checks its review.');
  }
  if (dynamicSubcommand(plain)) {
    deny(
      'Blocked: spell out the gh or glab subcommand; a variable or substitution in it hides the command from the guards.',
    );
  }
  const creates = segments(raw).filter((segment) => OPENS_REVIEW.test(segment)).length;
  if (count(MENTIONS_CREATE, plain) > creates) {
    deny(
      'Blocked: run `gh pr create --draft` as a plain command, with no wrapper or variables, so its review can be checked.',
    );
  }
  if (!MENTIONS_READY.test(plain)) {
    return;
  }
  const ready = PLAIN_READY.exec(joined.trim());
  if (!ready) {
    deny(PLAIN_ONLY);
  }
  const args = `${ready[1]} ${ready[2]} ${ready[3]}`.split(/\s+/).filter(Boolean);
  if (args.includes('--undo')) {
    return;
  }
  requireGoForReady(args, cwd);
};

const methodsOf = (call) => {
  const explicit = [...call.matchAll(EXPLICIT_METHODS)].map((match) => match[1].toUpperCase());
  return explicit.length > 0 ? explicit : [FIELDS.test(call) ? 'POST' : 'GET'];
};

const postsOnReview = (call, command) => {
  const withoutRepo = call.replace(REPO_FLAG, '');
  if (
    POST_CLI.test(withoutRepo) ||
    (GH_PR_REVIEW.test(withoutRepo) && REVIEW_WITH_TEXT.test(withoutRepo))
  ) {
    return true;
  }
  if (!POST_API_CALL.test(call)) {
    return false;
  }
  if (GRAPHQL.test(call)) {
    return POST_MUTATION.test(command) || OPAQUE_QUERY.test(command);
  }
  const methods = methodsOf(call);
  const path = call.replace(REACTION_PATH, '');
  return (
    (methods.some((method) => ['POST', 'PUT', 'PATCH'].includes(method)) && POST_PATH.test(path)) ||
    (methods.includes('POST') && DISCUSSIONS.test(path))
  );
};

const refuseReviewPosts = (raw) => {
  const command = raw.replace(/\\\r?\n/g, ' ').replace(SHELL_SCRIPT, '; $2 ;');
  if (command.split(/\|\||\$\(|[;|&\n`]/).some((call) => postsOnReview(call, command))) {
    deny(
      'Blocked: agent sessions never post on a pull/merge request (comment, reply, review, verdict note). Print the drafts as `file:line` + text for the user to post by hand. Resolving a thread your fix addressed is allowed.',
    );
  }
};

if (process.argv.includes('--stamp')) {
  recordVerifiedHead();
}

try {
  const payload = readPayload();
  const raw = extractCommand(payload);
  const cwd = payload.cwd ?? process.cwd();
  if (/\b(?:gh|glab)\s/.test(raw) && raw.includes('sdlc:allow-locked')) {
    deny('Blocked: only a person adds the sdlc:allow-locked label.');
  }
  requireVerifiedSource(raw, cwd);
  guardReady(raw, cwd);
  guardReviewAndMerge(raw, cwd);
  refuseReviewPosts(raw);
} catch (error) {
  deny(
    `Blocked: guard-vcs failed (${error instanceof Error ? error.message : String(error)}), so it cannot tell whether this command is safe. Fix the hook or the command and retry.`,
  );
}
process.exit(0);
