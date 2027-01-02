#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { preflight } from './preflight.mjs';

export class SetupError extends Error {}

const CONFIG = '.rulesync/roles.json';
const LOCAL = '.rulesync/roles.local.json';
const LOCAL_KEYS = ['provider', 'allowedProviders', 'providers', 'prices', 'verifier', 'billing'];
const TIERS = ['cheap', 'mid', 'deep'];
const LATEST_ALIASES = {
  opus: /^claude-opus-\d+(?:-\d+)*(?:\[1m\])?$/,
  'openrouter/~anthropic/claude-opus-latest':
    /^openrouter\/anthropic\/claude-opus-\d+(?:[.-]\d+)*$/,
};
const BUILDERS = ['implementer', 'escalation'];
const RUNTIMES = ['claude', 'codex', 'opencode'];
const BASE_BRANCH = /^(?:main|master|dev|develop|stage|staging)$/;
const TIMEOUT_SECONDS = 900;
const LEAD_TIMEOUT_SECONDS = 4 * 60 * 60;
const OUTCOME_EXIT_CODES = { 'pr-opened': 0, 'plan-approval': 3, blocked: 4, failed: 2 };
const OUTCOME_LINE = /^OUTCOME: (plan-approval|blocked|pr-opened)(?: (\S+))?[ \t]*$/gm;
const TICKET = /^[^\s-]\S*$/;
const READ_ONLY_TOOLS =
  'Read,Grep,Glob,Bash(git diff:*),Bash(git log:*),Bash(git show:*),Bash(git status:*)';

export const gitOutput = (cwd, args) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
const tryGit = (cwd, ...args) => {
  try {
    return gitOutput(cwd, args);
  } catch {
    return undefined;
  }
};

const repoRoot = (cwd) => {
  const root = tryGit(cwd, 'rev-parse', '--show-toplevel')?.trim();
  if (!root) {
    throw new SetupError(`not a git repository: ${cwd}`);
  }
  return root;
};

export const mainCheckout = (root) =>
  dirname(resolvePath(root, gitOutput(root, ['rev-parse', '--git-common-dir']).trim()));

const parse = (text, source) => {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new SetupError(`${source} is not valid JSON: ${error.message}`);
  }
};

const fileConfig = (root) => {
  const scriptRoot = resolvePath(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const found = [mainCheckout(root), scriptRoot, root]
    .map((dir) => join(dir, CONFIG))
    .find((path) => existsSync(path));
  if (!found) {
    throw new SetupError(`${CONFIG} is missing`);
  }
  return parse(readFileSync(found, 'utf8'), found);
};

const isList = (value) => Array.isArray(value) && value.every((item) => typeof item === 'string');
const isCount = (value) => Number.isInteger(value) && value > 0;

const validate = (config) => {
  const problems = [
    [BASE_BRANCH.test(config.base ?? ''), 'base must be a shared branch name'],
    [['subscription', 'api'].includes(config.billing), 'billing must be subscription or api'],
    [isList(config.moneyPaths), 'moneyPaths must be a list of patterns'],
    [
      BUILDERS.every((name) => [undefined, 'mid'].includes(config.roles?.[name]?.money)),
      'money work is built on the mid tier: implementer.money and escalation.money must be mid',
    ],
    [isList(config.locked), 'locked must be a list of patterns'],
    [isCount(config.limits?.rounds), 'limits.rounds must be a positive integer'],
    [isCount(config.limits?.reviewRounds), 'limits.reviewRounds must be a positive integer'],
    [
      config.limits?.budgetUsd === undefined || config.limits.budgetUsd > 0,
      'limits.budgetUsd must be a positive number',
    ],
    [typeof config.provider === 'string', 'provider must be a string'],
    [Boolean(config.providers?.constructor === Object), 'providers must be an object'],
    [
      Object.values(config.roles ?? {}).every(
        (role) => TIERS.includes(role.tier) && [undefined, ...TIERS].includes(role.money),
      ) && TIERS.includes(config.roles?.verifier?.money),
      'roles must each name a tier, and verifier a money tier',
    ],
  ].flatMap(([ok, message]) => (ok ? [] : [message]));
  if (problems.length > 0) {
    throw new SetupError(`${CONFIG}: ${problems.join('; ')}`);
  }
  return config;
};

export const loadConfig = (cwd, { base, head = 'HEAD' } = {}) => {
  const root = repoRoot(cwd);
  const branch = base ? undefined : fileConfig(root).base;
  if (!base && !BASE_BRANCH.test(branch ?? '')) {
    throw new SetupError(`${CONFIG}: base must be a shared branch name`);
  }
  const baseRef = base ?? `origin/${branch}`;
  const mergeBase = tryGit(root, 'merge-base', baseRef, head)?.trim();
  if (!mergeBase) {
    throw new SetupError(`base ref ${baseRef} is missing: git fetch origin`);
  }
  const tracked = tryGit(root, 'show', `${baseRef}:${CONFIG}`);
  const config = tracked ? parse(tracked, `${CONFIG} at ${baseRef}`) : fileConfig(root);
  const own = join(mainCheckout(root), LOCAL);
  const local = !process.env.CI && existsSync(own) ? own : undefined;
  const overrides = local ? parse(readFileSync(local, 'utf8'), local) : {};
  for (const key of LOCAL_KEYS.filter((name) => name in overrides)) {
    config[key] = overrides[key];
  }
  if (process.env.SDLC_PROVIDER) {
    config.provider = process.env.SDLC_PROVIDER;
  }
  config.billing = process.env.SDLC_BILLING ?? config.billing;
  return { config: validate(config), root, baseRef, mergeBase };
};

const providerOf = (config, id) => {
  const provider = config.providers[id];
  if (!provider) {
    throw new SetupError(
      `unknown provider "${id}": ${Object.keys(config.providers).join(', ')} are defined`,
    );
  }
  if (!(config.allowedProviders ?? [config.provider]).includes(id)) {
    throw new SetupError(`provider "${id}" is not in allowedProviders`);
  }
  if (!RUNTIMES.includes(provider.runtime)) {
    throw new SetupError(`provider "${id}" has unknown runtime "${provider.runtime}"`);
  }
  return provider;
};

const modelOf = (provider, id, tier) => {
  const model = provider.models?.[tier];
  if (!model) {
    throw new SetupError(`provider "${id}" has no "${tier}" model`);
  }
  return model;
};

const ranAs = (configured, ran) => {
  const family = Object.hasOwn(LATEST_ALIASES, configured) ? LATEST_ALIASES[configured] : undefined;
  return family ? typeof ran === 'string' && family.test(ran) : ran === configured;
};

const mayBeSameModel = (one, other) => one === other || ranAs(one, other) || ranAs(other, one);

const moneyTier = (name, role) => role.money ?? (BUILDERS.includes(name) ? 'mid' : role.tier);

const verifierTier = (config, money) => {
  const role = config.roles.verifier;
  if (money) {
    return role.money;
  }
  return (config.billing === 'api' && role.api) || role.tier;
};

const aboveImplementer = (config, provider, id, { tier, money }) => {
  const role = config.roles.implementer;
  const implementer = modelOf(provider, id, money ? moneyTier('implementer', role) : role.tier);
  const climb = TIERS.slice(TIERS.indexOf(tier)).find(
    (next) => provider.models?.[next] && !mayBeSameModel(provider.models[next], implementer),
  );
  if (!climb) {
    throw new SetupError(`provider "${id}" has no verifier model other than the implementer's`);
  }
  return climb;
};

const leadPrompt = (runtime, ticket) =>
  [
    `${runtime === 'claude' ? '/deliver' : 'deliver'} ${ticket}`,
    'This run is unattended. End your reply with exactly one of these lines:',
    'OUTCOME: plan-approval',
    'OUTCOME: blocked',
    'OUTCOME: pr-opened <url>',
  ].join('\n');

const codexArgv = ({ model, effort, provider, sandbox }) => [
  'codex',
  'exec',
  '-m',
  model,
  ...(provider.codexProvider ? ['-c', `model_provider=${provider.codexProvider}`] : []),
  ...(effort ? ['-c', `model_reasoning_effort=${effort}`] : []),
  '--sandbox',
  sandbox,
];

const leadArgv = ({ runtime, model, effort, provider, ticket, extra }) => {
  const prompt = leadPrompt(runtime, ticket);
  if (runtime === 'claude') {
    return [
      'claude',
      '-p',
      prompt,
      '--model',
      model,
      ...(effort ? ['--effort', effort] : []),
      '--output-format',
      'json',
      ...extra,
    ];
  }
  if (runtime === 'opencode') {
    return ['opencode', 'run', '-m', model, ...extra, prompt];
  }
  return [
    ...codexArgv({ model, effort, provider, sandbox: 'workspace-write' }),
    '-c',
    'sandbox_workspace_write.network_access=true',
    ...extra,
    prompt,
  ];
};

const argvFor = ({ runtime, model, effort, provider, isVerifier }) => {
  if (runtime === 'claude') {
    return [
      'claude',
      '-p',
      '--model',
      model,
      ...(isVerifier ? ['--allowedTools', READ_ONLY_TOOLS] : []),
    ];
  }
  if (runtime === 'opencode') {
    return ['opencode', 'run', '-m', model];
  }
  return codexArgv({
    model,
    effort,
    provider,
    sandbox: isVerifier ? 'read-only' : 'workspace-write',
  });
};

export const resolveRole = (
  config,
  name,
  { provider: asked, money, cheap, probe, ticket, extra = [] } = {},
) => {
  const role = config.roles[name];
  if (!role) {
    throw new SetupError(`unknown role "${name}": ${Object.keys(config.roles).join(', ')}`);
  }
  const own = asked ?? config.provider;
  providerOf(config, own);
  const isVerifier = name === 'verifier';
  const other = isVerifier ? config.verifier?.otherProvider : undefined;
  const useOther =
    Boolean(other) &&
    other !== own &&
    (config.allowedProviders ?? [config.provider]).includes(other) &&
    (!probe || probe(providerOf(config, other).runtime) === undefined);
  const id = useOther ? other : own;
  const provider = providerOf(config, id);
  let tier = money ? moneyTier(name, role) : cheap ? 'cheap' : role.tier;
  if (isVerifier) {
    tier = verifierTier(config, money);
    tier = useOther ? tier : aboveImplementer(config, provider, id, { tier, money });
  }
  const model = modelOf(provider, id, tier);
  const argv =
    name === 'lead' && ticket
      ? leadArgv({
          runtime: provider.runtime,
          model,
          effort: role.effort,
          provider,
          ticket,
          extra,
        })
      : argvFor({
          runtime: provider.runtime,
          model,
          effort: role.effort,
          provider,
          isVerifier,
        });
  return {
    role: name,
    provider: id,
    runtime: provider.runtime,
    model,
    effort: role.effort,
    env: provider.env ?? {},
    argv,
    timeoutSec: name === 'lead' ? LEAD_TIMEOUT_SECONDS : TIMEOUT_SECONDS,
    ...(isVerifier ? { sameProvider: !useOther } : {}),
  };
};

export const moneyVerifier = (config) => {
  const models = [undefined, () => 'unavailable'].map(
    (probe) => resolveRole(config, 'verifier', { money: true, probe }).model,
  );
  return {
    accepts: (ran) => models.some((configured) => ranAs(configured, ran)),
    label: [...new Set(models)]
      .map((model) =>
        Object.hasOwn(LATEST_ALIASES, model) ? `the full id behind the alias ${model}` : model,
      )
      .join(' or '),
  };
};

const AGENT_ROLES = {
  planner: 'planner',
  tester: 'qa',
  docs: 'documenter',
  operator: 'reporter',
  implementer: 'implementer',
  reporter: 'reporter',
};

const tierModel = (config, runtime, role) => {
  const ids = [config.provider, ...Object.keys(config.providers)];
  const id = ids.find((key) => config.providers[key]?.runtime === runtime);
  return id && config.providers[id].models[config.roles[role].tier];
};

export const renderAgentModels = (content, name, config) => {
  const role = AGENT_ROLES[name];
  if (!role) {
    return content;
  }
  return [
    ['claudecode', 'claude'],
    ['codexcli', 'codex'],
  ].reduce((text, [block, runtime]) => {
    const model = tierModel(config, runtime, role);
    const line = new RegExp(`^(${block}:\\n(?:  .*\\n)*?  model: )\\S+$`, 'm');
    return model ? text.replace(line, `$1${model}`) : text;
  }, content);
};

const finalText = (runtime, stdout) => {
  if (runtime !== 'claude') {
    return stdout;
  }
  try {
    return JSON.parse(stdout).result ?? stdout;
  } catch {
    return stdout;
  }
};

const runLead = (picked) => {
  const problem = preflight(picked.runtime);
  if (problem) {
    throw new SetupError(problem);
  }
  const [command, ...args] = picked.argv;
  const child = spawnSync(command, args, {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, ...picked.env },
    timeout: picked.timeoutSec * 1000,
  });
  if (child.error) {
    throw new SetupError(`${command} did not finish: ${child.error.message}`);
  }
  const result = finalText(picked.runtime, child.stdout);
  const found = child.status === 0 ? [...result.matchAll(OUTCOME_LINE)].at(-1) : undefined;
  const claimed = found?.[1] ?? 'failed';
  const outcome = claimed === 'pr-opened' && !found[2]?.startsWith('https://') ? 'failed' : claimed;
  process.stdout.write(`${JSON.stringify({ outcome, url: found?.[2], result })}\n`);
  process.exitCode = OUTCOME_EXIT_CODES[outcome];
};

const main = () => {
  const separator = process.argv.indexOf('--', 2);
  const end = separator === -1 ? process.argv.length : separator;
  const extra = process.argv.slice(end + 1);
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2, end),
    allowPositionals: true,
    options: {
      provider: { type: 'string' },
      base: { type: 'string' },
      money: { type: 'boolean', default: false },
      cheap: { type: 'boolean', default: false },
      run: { type: 'boolean', default: false },
    },
  });
  const { config } = loadConfig(process.cwd(), { base: values.base });
  const [name, ticket, ...stray] = positionals;
  if (stray.length || (ticket && !TICKET.test(ticket))) {
    throw new SetupError(
      'the lead takes one ticket key or work-order path without spaces; runtime arguments go after --',
    );
  }
  const picked = resolveRole(config, name, { ...values, ticket, extra, probe: preflight });
  if (!values.run) {
    process.stdout.write(`${JSON.stringify(picked)}\n`);
    return;
  }
  if (name === 'lead') {
    if (!ticket) {
      throw new SetupError('lead --run needs a ticket key or a work-order path');
    }
    runLead(picked);
    return;
  }
  const [command, ...args] = picked.argv;
  const child = spawnSync(command, args, {
    stdio: 'inherit',
    env: { ...process.env, ...picked.env },
    timeout: picked.timeoutSec * 1000,
  });
  if (child.error) {
    throw new SetupError(`${command} did not finish: ${child.error.message}`);
  }
  process.exitCode = child.status ?? 2;
};

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`role: ${error.message}\n`);
    process.exitCode = 2;
  }
}
