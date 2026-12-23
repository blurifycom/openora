import { categorySlug } from './api.ts';

export const PLAYER_ROUTES = {
  'wallet-balance': '/wallet/balance',
  'wallet-balances': '/wallet/balances',
  'wallet-transactions': '/wallet/transactions',
  profile: '/profile',
  'lobby-layout': '/lobby/layout',
  'lobby-categories': '/lobby/categories',
  'lobby-category': `/lobby/categories/${categorySlug}`,
  'lobby-featured': '/lobby/featured',
  'lobby-search': '/lobby/search?q=game%201',
  games: '/gaming/games',
  'game-categories': '/gaming/categories',
  'game-providers': '/gaming/providers',
  'favorite-ids': '/gaming/favorites/ids',
  rounds: '/gaming/rounds',
  'promo-balance': '/promo/balance',
  'promo-grants': '/promo/grants',
  'promo-ranks': '/promo/ranks',
  'promo-races': '/promo/races',
  'promo-streaks': '/promo/streaks',
  'promo-rakeback': '/promo/rakeback',
  notifications: '/notifications',
  'unread-count': '/notifications/unread-count',
  'player-search': '/players/search?q=stress1',
} as const;

export const ADMIN_ROUTES = {
  'admin-players': '/players',
  'admin-player-stats': '/players/stats/summary',
  'admin-player-list-search': '/players?search=stress1',
  'admin-stats': '/backoffice/stats',
  'admin-transactions': '/backoffice/transactions',
  'admin-game-analytics': '/backoffice/analytics/games',
  'admin-player-analytics': '/backoffice/analytics/players',
  'admin-audit-logs': '/audit/logs',
} as const;
