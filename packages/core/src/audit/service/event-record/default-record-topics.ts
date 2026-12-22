import type { SUBSCRIBED_TOPICS } from '../../contract/event-record/subscribed-topics.js';

export const DEFAULT_RECORD_TOPICS = [
  'chat.user.mentioned',
  'cms.page.published',
  'identity.user.login.failed',
] as const satisfies readonly (typeof SUBSCRIBED_TOPICS)[number][];
