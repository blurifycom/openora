import { corePlugins, defineExtensions, defineServices } from '@openora/core/server';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Your plugin registry. `corePlugins()` returns every built-in platform plugin,
// resolved from the installed @openora/core. Add your own overlays after it - a
// later registration of a DI token wins, so an adapter override must come after
// the module it replaces. Opt a core module out with a filter that also drops the modules
// depending on it, eg `corePlugins().filter((p) => !['chat', 'chat-commands', 'social'].includes(p.id))`.
// Chat runs as its own service in
// compose.prod.yml, from this same registry: createApp drops the chat modules from the API
// when CHAT_SERVICE_URL is set. `services` below gives every module one home service; a
// module missing from it, or placed twice, fails to compile. See docs/guides/split-deployment.md.
//
// Every `path` must be absolute: the plugin host imports it from inside
// @openora/core, where a relative path or a bare package name resolves from
// core's location instead of this file's.

// Local overlays live alongside this file, under src/extensions/<name>/.
const LOCAL = resolve(dirname(fileURLToPath(import.meta.url)), 'extensions');

// Add-on packages installed from a registry resolve from this app.
const fromApp = createRequire(import.meta.url).resolve;

export const extensions = defineExtensions([
  ...corePlugins(),

  // Your overlays. Generate with `pnpm gen plugin` / `pnpm gen adapter`.
  // Example (loaded after `wallet` so its PAYMENT_ADAPTER binding wins):
  // { id: 'my-payment', path: `${LOCAL}/my-payment/plugin.ts` },

  // An add-on package, after the modules it depends on:
  // { id: 'igaming-poker', path: fromApp('@acme/igaming-poker/plugin') },
]);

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
    'chat-remote': 'api',
    'money-remote': 'api',
    profile: 'api',
    tag: 'api',
    'player-management': 'api',
    compliance: 'api',
    'admin-console': 'api',
    analytics: 'api',
    'player-note': 'api',
    cms: 'api',
  },
});

void LOCAL;
void fromApp;
