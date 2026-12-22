import * as z from 'zod';
import { UuidSchema } from './common.js';
import { chatEvents, chatMentionEvents } from './events/chat.js';
import { cmsEvents } from './events/cms.js';
import {
  rgLimitsProjectionEvents,
  complianceGeoEvents,
  kycAmlEvents,
} from './events/compliance.js';
import { gamingRoundEvents, gamingCatalogEvents } from './events/gaming.js';
import { iamEvents } from './events/iam.js';
import { identityEvents, identitySessionEvents } from './events/identity.js';
import { playerEvents } from './events/player.js';
import { promoEvents } from './events/promo.js';
import { rgEvents } from './events/rg.js';
import { socialEvents } from './events/social.js';
import { sportsbookEvents } from './events/sportsbook.js';
import { tagEvents } from './events/tag.js';
import { walletTransactionEvents, walletTurnoverEvents } from './events/wallet.js';

export { KycStatusUpdatedSchema } from './events/compliance.js';
export {
  TWO_FACTOR_METHODS,
  TwoFactorMethodSchema,
  type TwoFactorMethod,
  AUTHENTICATION_METHODS,
  AuthenticationMethodSchema,
  type AuthenticationMethod,
} from './events/identity.js';
export { PROJECTION_REPAIR_REQUEST_MAX_USERS } from './events/shared.js';
export { WITHDRAWAL_REQUEUE_REASONS, type WithdrawalRequeueReason } from './events/wallet.js';

export const domainEventSchemas = {
  ...identityEvents,
  ...rgLimitsProjectionEvents,
  ...identitySessionEvents,
  ...walletTransactionEvents,
  ...gamingRoundEvents,
  ...sportsbookEvents,
  ...gamingCatalogEvents,
  ...walletTurnoverEvents,
  ...promoEvents,
  ...chatEvents,
  ...complianceGeoEvents,
  ...rgEvents,
  ...kycAmlEvents,
  'notifications.created': z.object({ notificationId: UuidSchema, userId: UuidSchema }),
  ...cmsEvents,
  ...iamEvents,
  ...tagEvents,
  ...chatMentionEvents,
  ...playerEvents,
  ...socialEvents,
  'support_chat.customer.linked': z.object({ userId: UuidSchema, playerId: UuidSchema }),
} as const;

export type DomainEventName = keyof typeof domainEventSchemas;

export const INFORMATIONAL_EVENT_TOPICS = [
  'compliance.geo.access_blocked',
  'compliance.geo.access_redirected',
  'gaming.category.membership_evaluation.failed',
  'identity.2fa.enrollment_blocked',
  'identity.2fa.failed',
  'identity.authentication.succeeded',
  'identity.phone_otp.cancelled',
  'identity.phone_otp.requested',
  'identity.session.fingerprint_mismatch',
  'identity.user.login.failed',
  'identity.user.login_blocked',
  'identity.user.registration.failed',
  'identity.user.unauthorized_access',
  'player.login_blocked',
  'rg.exclusion.login_blocked',
] as const satisfies readonly DomainEventName[];
export type DomainEventPayload<K extends DomainEventName> = z.infer<(typeof domainEventSchemas)[K]>;

export const domainEventVersions: Partial<Record<DomainEventName, number>> = {
  'compliance.kyc.updated': 6,
  'compliance.kyc.submitted': 2,
  'compliance.kyc.reverify_required': 2,
  'compliance.kyc.high_risk_signal_detected': 2,
  'identity.session.revoked': 2,
  'identity.sessions.revoked_all': 2,
  'identity.2fa.enabled': 2,
  'identity.2fa.disabled': 3,
  'identity.2fa.backup_codes_regenerated': 2,
  'wallet.deposit.completed': 2,
  'wallet.withdrawal.completed': 2,
  'wallet.withdrawal.requested': 3,
  'wallet.withdrawal.approved': 2,
  'wallet.withdrawal.rejected': 2,
  'wallet.withdrawal.failed': 4,
  'wallet.manual_adjustment.created': 2,
  'wallet.balance.changed': 2,
  'rg.limit.set': 5,
  'rg.limit.change_requested': 2,
  'rg.limit.change_confirmed': 2,
  'rg.limit.change_cancelled': 2,
  'rg.limit.change_expired': 2,
  'rg.cooling_off.activated': 2,
  'rg.self_exclusion.activated': 4,
  'gaming.category.games_reordered': 3,
  'compliance.game-geo-rule.upserted': 2,
  'compliance.game-geo-rule.deleted': 2,
  'player.status.changed': 2,
  'tag.withdrawal.screened': 2,
};

export function getEventVersion(event: string): number {
  return domainEventVersions[event as DomainEventName] ?? 1;
}

export const DOMAIN_EVENT_CATALOG = Object.keys(domainEventSchemas) as DomainEventName[];

export function eventCatalog(): ReadonlyArray<{ topic: DomainEventName; version: number }> {
  return DOMAIN_EVENT_CATALOG.map((topic) => ({
    topic,
    version: getEventVersion(topic),
  }));
}
