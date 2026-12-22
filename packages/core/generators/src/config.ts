import { join } from 'node:path';
import { existsSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import type { PlopTypes } from '@turbo/gen';
import {
  assertExtensionList,
  extensionsConfigFile,
  extensionsDir,
  registerExtension,
} from './register-extension.js';
import { toKebab } from './module-edits.js';
import { moduleGenerator, routeGenerator, useCaseGenerator } from './module-generators.js';
import { type Answers, coreSrc, kebabRe, ossOnly, root, s, tpl } from './shared.js';

function overlayActions(id: string, template: string, dependsOn?: string): PlopTypes.ActionType[] {
  assertExtensionList(readFileSync(extensionsConfigFile(root()), 'utf8'));
  return [
    {
      type: 'add',
      path: join(extensionsDir(root()), id, 'plugin.ts'),
      templateFile: tpl(template),
    },
    () => registerExtension(root(), id, `./extensions/${id}/plugin.ts`, dependsOn),
  ];
}

function appendEventSchema(topic: string): string {
  const file = join(coreSrc(), 'contracts', 'schemas', 'events.ts');
  if (!existsSync(file)) {
    return 'no events.ts (skipped)';
  }
  let src = readFileSync(file, 'utf8');
  if (src.includes(`'${topic}':`)) {
    return `event '${topic}' already in the catalog`;
  }
  const entry = `  '${topic}': z.object({}),`;
  src = src.replace(/(export const domainEventSchemas = \{)/, `$1\n${entry}`);
  writeFileSync(file, src);
  return `added '${topic}' to domainEventSchemas`;
}

export default function generator(plop: PlopTypes.NodePlopAPI): void {
  moduleGenerator(plop);
  routeGenerator(plop);
  useCaseGenerator(plop);

  plop.setGenerator('plugin', {
    description: 'New overlay plugin (routes / providers / event handlers / jobs)',
    prompts: [
      {
        type: 'input',
        name: 'name',
        message: 'Plugin name (kebab-case):',
        validate: (v: string) => (kebabRe.test(v) ? true : 'use kebab-case'),
      },
    ],
    actions: (data?: Answers): PlopTypes.ActionType[] =>
      overlayActions(toKebab(s(data ?? {}, 'name')), 'plugin.hbs'),
  });

  plop.setGenerator('adapter', {
    description: 'Overlay that swaps a vendor adapter (rebinds a DI token)',
    prompts: [
      {
        type: 'input',
        name: 'name',
        message: 'Adapter name (kebab-case, eg stripe-payment):',
        validate: (v: string) => (kebabRe.test(v) ? true : 'use kebab-case'),
      },
      {
        type: 'list',
        name: 'token',
        message: 'Which adapter token does this override?',
        choices: [
          'PAYMENT_ADAPTER',
          'KYC_ADAPTER',
          'EMAIL_SENDER',
          'GEO_IP_ADAPTER',
          'GAME_ADAPTER',
          'AGGREGATOR_ADAPTER',
          'RNG_ADAPTER',
        ],
      },
      {
        type: 'input',
        name: 'dependsOn',
        message: 'Load after which plugin (owns the default binding)?',
        default: 'wallet',
      },
    ],
    actions: (data?: Answers): PlopTypes.ActionType[] =>
      overlayActions(toKebab(s(data ?? {}, 'name')), 'adapter.hbs', s(data ?? {}, 'dependsOn')),
  });

  plop.setGenerator('config', {
    description: 'Operator config schema block (merge into PlatformConfigSchema)',
    prompts: [
      {
        type: 'input',
        name: 'name',
        message: 'Config name (kebab-case):',
        validate: (v: string) => (kebabRe.test(v) ? true : 'use kebab-case'),
      },
    ],
    actions: (): PlopTypes.ActionType[] => {
      ossOnly('config');
      return [
        {
          type: 'add',
          path: 'packages/core/src/contracts/schemas/config/{{kebabCase name}}.ts',
          templateFile: tpl('config.hbs'),
        },
      ];
    },
  });

  plop.setGenerator('event', {
    description: 'Add a domain event payload to the core contracts catalog',
    prompts: [
      {
        type: 'input',
        name: 'topic',
        message: "Event topic (eg 'wallet.payout.completed'):",
        validate: (v: string) => (/^[a-z][\w.-]+$/.test(v) ? true : 'use <module>.<thing>.<verb>'),
      },
    ],
    actions: (data?: Answers): PlopTypes.ActionType[] => {
      ossOnly('event');
      const a = data ?? {};
      return [() => appendEventSchema(s(a, 'topic'))];
    },
  });

  plop.setGenerator('job-worker', {
    description: 'Background-job worker overlay (consumes the JOB_QUEUE seam)',
    prompts: [
      {
        type: 'input',
        name: 'name',
        message: 'Queue / worker name (kebab-case):',
        validate: (v: string) => (kebabRe.test(v) ? true : 'use kebab-case'),
      },
    ],
    actions: (data?: Answers): PlopTypes.ActionType[] =>
      overlayActions(`${toKebab(s(data ?? {}, 'name'))}-worker`, 'job-worker.hbs'),
  });

  plop.setGenerator('adr', {
    description: 'New architecture decision record',
    prompts: [
      {
        type: 'input',
        name: 'title',
        message: 'ADR title:',
        validate: (v: string) => (v ? true : 'required'),
      },
    ],
    actions: (data?: Answers): PlopTypes.ActionType[] => {
      const a = data ?? {};
      const adrDir = join(root(), 'docs', 'adr');
      const existing = existsSync(adrDir)
        ? readdirSync(adrDir).filter((f) => /^\d{4}-/.test(f))
        : [];
      a['number'] = String(existing.length + 1).padStart(4, '0');
      a['date'] = new Date().toISOString().slice(0, 10);
      return [
        {
          type: 'add',
          path: 'docs/adr/{{number}}-{{kebabCase title}}.md',
          templateFile: tpl('adr.hbs'),
        },
      ];
    },
  });

  plop.setGenerator('service', {
    description: 'Thin single-purpose service host that boots one service of defineServices',
    prompts: [
      {
        type: 'input',
        name: 'name',
        message: 'Service name (kebab-case):',
        validate: (v: string) => (kebabRe.test(v) ? true : 'use kebab-case'),
      },
    ],
    actions: (data?: Answers): PlopTypes.ActionType[] => {
      ossOnly('service');
      const a = data ?? {};
      return [
        () => {
          execFileSync('pnpm', ['exec', 'tsx', 'tools/create/create-service.ts', s(a, 'name')], {
            cwd: root(),
            stdio: 'inherit',
          });
          return `created apps/${toKebab(s(a, 'name'))}/ (service: services.select('${toKebab(s(a, 'name'))}'))`;
        },
      ];
    },
  });

  plop.setGenerator('app', {
    description: 'Scaffold a downstream consumer repo (api, @openora/* from npm)',
    prompts: [
      {
        type: 'input',
        name: 'dir',
        message: 'Target directory (eg ../my-casino):',
        validate: (v: string) => (v ? true : 'required'),
      },
      { type: 'input', name: 'appName', message: 'Project name:', default: '' },
    ],
    actions: (data?: Answers): PlopTypes.ActionType[] => {
      ossOnly('app');
      const a = data ?? {};
      return [
        () => {
          const args = ['create:app', s(a, 'dir')];
          if (s(a, 'appName')) {
            args.push('--name', s(a, 'appName'));
          }
          execFileSync('pnpm', args, { cwd: root(), stdio: 'inherit' });
          return `scaffolded consumer repo at ${s(a, 'dir')}`;
        },
      ];
    },
  });
}
