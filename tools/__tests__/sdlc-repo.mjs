import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after } from 'node:test';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../../', import.meta.url));

const stub = (dir, name, body) => {
  writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(dir, name), 0o755);
};

const GITLEAKS_STUB = `if [ -n "$GITLEAKS_LOG" ]; then
  echo "ARGV $*" >> "$GITLEAKS_LOG"
  echo "ATTR $GIT_ATTR_SOURCE" >> "$GITLEAKS_LOG"
  previous=
  for arg in "$@"; do
    if [ "$previous" = --config ]; then cat "$arg" >> "$GITLEAKS_LOG"; fi
    previous=$arg
  done
fi
if [ -n "$LEAK_UNTRACKED" ] && [ "$1" = dir ]; then
  echo '[{"File":"notes.txt","StartLine":1,"RuleID":"generic-api-key"}]'
  exit 1
fi
exit 0`;

export const fixture = ({ copy = [], files = {}, scripts = {} } = {}) => {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'sdlc-')));
  after(() => rmSync(temp, { recursive: true, force: true }));
  const repo = join(temp, 'repo');
  const bin = join(temp, 'bin');
  mkdirSync(repo);
  mkdirSync(bin);
  stub(bin, 'gitleaks', GITLEAKS_STUB);
  stub(bin, 'pnpm', 'if [ "$1" = "$FAIL_STEP" ]; then echo boom; exit 1; fi\nexit 0');
  for (const tool of ['node', 'git']) {
    const path = execFileSync('which', [tool], { encoding: 'utf8' }).trim();
    symlinkSync(tool === 'node' ? process.execPath : path, join(bin, tool));
  }
  const put = (path, content) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), content);
  };
  const git = (...args) =>
    execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const commit = (message) => {
    git('add', '-A');
    git('commit', '-q', '-m', message);
    return git('rev-parse', 'HEAD').trim();
  };
  const env = (extra = {}) => ({
    ...process.env,
    PATH: `${bin}:/usr/bin:/bin`,
    CI: '',
    SDLC_PROVIDER: '',
    SDLC_BILLING: undefined,
    SDLC_ALLOW_LOCKED: '',
    AGENT_MAY_MERGE: '',
    CLAUDE_PROJECT_DIR: '',
    ...extra,
  });

  git('init', '-q', '-b', 'dev');
  git('config', 'user.email', 'dev@example.test');
  git('config', 'user.name', 'dev');
  git('config', 'commit.gpgsign', 'false');
  for (const [from, to = from] of copy) {
    cpSync(join(root, from), join(repo, to), { recursive: true });
  }
  put('package.json', JSON.stringify({ scripts }));
  put('.gitignore', '.claude/*\n!.claude/settings.json\n');
  for (const [path, content] of Object.entries(files)) {
    put(path, content);
  }
  commit('chore: base');
  git('update-ref', 'refs/remotes/origin/dev', 'HEAD');
  git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/dev');
  git('switch', '-q', '-c', 'topic');

  const run = (script, args, extra) =>
    spawnSync(process.execPath, [script, ...args], {
      cwd: repo,
      encoding: 'utf8',
      env: env(extra),
    });
  const check = (args = [], extra = {}) => {
    const child = run('tools/sdlc/check.mjs', ['--base', 'dev', ...args], extra);
    const report = child.stdout.startsWith('{') ? JSON.parse(child.stdout) : {};
    const failed = (report.checks ?? []).filter((entry) => !entry.pass).map((entry) => entry.name);
    const lines = (name) => report.checks.find((entry) => entry.name === name)?.lines ?? [];
    return { status: child.status, report, failed, lines };
  };
  const reset = () => {
    git('switch', '-q', 'topic');
    git('reset', '-q', '--hard', 'dev');
    git('clean', '-qfd');
    rmSync(join(repo, '.claude', 'reviews'), { recursive: true, force: true });
  };
  return {
    temp,
    repo,
    bin,
    put,
    git,
    commit,
    env,
    run,
    check,
    reset,
    read: (path) => readFileSync(join(repo, path), 'utf8'),
  };
};
