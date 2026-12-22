import { chatAndSocialNotificationEvents } from './chat-and-social-notification-events.js';
import type { NotificationMapEntry } from './map-event.js';
import { promoNotificationEvents } from './promo-notification-events.js';
import { walletNotificationEvents } from './wallet-notification-events.js';

export const notificationEventMap: NotificationMapEntry[] = [
  ...walletNotificationEvents,
  ...promoNotificationEvents,
  ...chatAndSocialNotificationEvents,
];
