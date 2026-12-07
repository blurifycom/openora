import { corePlugins, defineExtensions, defineServices } from '@openora/core/server';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const LOCAL = resolve(dirname(fileURLToPath(import.meta.url)), 'extensions');

const fromApp = createRequire(import.meta.url).resolve;

export const extensions = defineExtensions([...corePlugins()]);

export const services = defineServices(extensions, {
  services: ['api', 'chat'],
  placement: {
    audit: 'api',
    identity: 'api',
    iam: 'api',
    mail: 'api',
    notifications: 'api',
    'exchange-rate': 'api',
    wallet: 'api',
    gaming: 'api',
    lobby: 'api',
    chat: 'chat',
    'chat-commands': 'chat',
    social: 'chat',
    profile: 'api',
    tag: 'api',
    'player-management': 'api',
    compliance: 'api',
    'admin-console': 'api',
    analytics: 'api',
    'player-note': 'api',
    cms: 'api',
  },
  remote: ['chat'],
});

void LOCAL;
void fromApp;
