import type { ExtensionEntry } from '@openora/core/server';

export const extensions = [
  { id: 'social', path: './packages/core/dist/engagement/social/plugin.js' },
  { id: 'audit', path: './packages/core/dist/audit/plugin.js' },
  { id: 'iam', path: './packages/core/dist/iam/plugin.js' },
  { id: 'identity', path: './packages/core/dist/pam/identity/plugin.js' },
  { id: 'mail', path: './packages/core/dist/mail/plugin.js' },
  { id: 'notifications', path: './packages/core/dist/engagement/notifications/plugin.js' },
  { id: 'compliance', path: './packages/core/dist/compliance/plugin.js' },
  { id: 'exchange-rate', path: './packages/core/dist/fx/exchange-rate/plugin.js' },

  { id: 'wallet', path: './packages/core/dist/wallet/plugin.js' },
  { id: 'gaming', path: './packages/core/dist/casino/gaming/plugin.js' },
  { id: 'betting', path: './packages/core/dist/sportsbook/betting/plugin.js' },
  { id: 'lobby', path: './packages/core/dist/casino/lobby/plugin.js' },
  { id: 'chat', path: './packages/core/dist/engagement/chat/plugin.js' },
  { id: 'chat-commands', path: './packages/core/dist/engagement/chat-commands/plugin.js' },
  { id: 'chat-remote', path: './packages/core/dist/engagement/chat-remote/plugin.js' },
  { id: 'money-remote', path: './packages/core/dist/money-remote/plugin.js' },
  { id: 'support-chat', path: './packages/core/dist/engagement/support-chat/plugin.js' },
  { id: 'bonus', path: './packages/core/dist/promo/bonus/plugin.js' },
  { id: 'gamification', path: './packages/core/dist/promo/gamification/plugin.js' },
  { id: 'profile', path: './packages/core/dist/pam/profile/plugin.js' },
  { id: 'tag', path: './packages/core/dist/pam/tag/plugin.js' },

  { id: 'admin-console', path: './packages/core/dist/admin-console/plugin.js' },
  { id: 'analytics', path: './packages/core/dist/analytics/plugin.js' },
  { id: 'player-note', path: './packages/core/dist/pam/player-note/plugin.js' },
  { id: 'cms', path: './packages/core/dist/cms/plugin.js' },

  { id: 'player-management', path: './packages/core/dist/pam/player-management/plugin.js' },
] as const satisfies readonly ExtensionEntry[];
