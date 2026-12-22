import type { DomainEventPayload, Uuid } from '@openora/core/contracts';
import type { EventRecordMappers, EventRecordOverrides } from './event-record.types.js';
import { identitySubject } from './identity-subject.js';

const actedOnAccountRecord = (
  p: DomainEventPayload<
    | 'identity.session.revoked'
    | 'identity.sessions.revoked_all'
    | 'identity.2fa.reset'
    | 'identity.trusted_device.revoked'
  >,
): EventRecordOverrides => {
  const rawActorId = p.actorId;
  const isSystem = rawActorId === undefined;
  const isForced = !isSystem && rawActorId !== p.userId;
  const playerId = p.playerId;
  return {
    actorType: isSystem ? 'system' : isForced || !playerId ? 'admin' : 'player',
    actorId: isSystem ? null : isForced ? rawActorId : (playerId ?? p.userId),
    ...identitySubject(p),
  };
};

const accountActiveRecord = (
  p: DomainEventPayload<'identity.user.deactivated' | 'identity.user.reactivated'>,
  isActive: boolean,
): EventRecordOverrides => ({
  actorType: 'admin',
  actorId: p.actorId,
  resourceType: 'user',
  resourceId: p.userId,
  before: { isActive: !isActive },
  after: { isActive },
});

const selfServiceRecord = (p: { playerId?: Uuid | null; userId: Uuid }): EventRecordOverrides => ({
  actorType: p.playerId ? 'player' : 'admin',
  actorId: p.playerId ? p.playerId : p.userId,
  ...identitySubject(p),
});

export const IDENTITY_EVENT_RECORDS = {
  'identity.user.unlocked': (p) => ({
    actorType: 'admin',
    actorId: p.actorId,
    resourceType: 'user',
    resourceId: p.userId,
    before: {
      failedLoginAttempts: p.previousFailedAttempts ?? null,
      lockoutUntil: p.previousLockoutUntil ?? null,
    },
    after: { failedLoginAttempts: 0, lockoutUntil: null },
  }),
  'identity.password.admin_reset_requested': (p) => ({
    actorType: 'admin',
    actorId: p.actorId,
    resourceType: 'user',
    resourceId: p.userId,
    after: { email: p.email },
  }),
  'identity.user.unauthorized_access': (p) => {
    const resource = p.resource;
    const action = p.action;
    const isPlayer = p.role === 'player';
    return {
      actorType: isPlayer ? 'player' : 'admin',
      actorId: isPlayer ? p.playerId : p.userId,
      resourceType: resource,
      resourceId: action ? `${resource}:${action}` : null,
      result: 'failure',
    };
  },
  'identity.user.login_blocked': (p) => ({
    ...identitySubject(p),
    result: 'failure',
  }),
  'identity.user.phone_login': (p) => ({
    actorType: 'player',
    actorId: p.playerId,
    ...identitySubject(p),
  }),
  'identity.phone_otp.requested': (p) => ({
    resourceType: 'user',
    resourceId: p.userId,
  }),
  'identity.phone_otp.cancelled': (p) => ({
    resourceType: 'user',
    resourceId: p.userId,
    result: 'failure',
    after: { reason: p.reason },
  }),
  'identity.user.lockout.triggered': (p) => ({
    resourceType: 'user',
    resourceId: p.userId,
    result: 'failure',
    after: {
      tier: p.tier ?? null,
      lockoutUntil: p.lockoutUntil,
    },
  }),
  'identity.session.revoked': (p) => ({
    ...actedOnAccountRecord(p),
    resourceType: 'session',
    resourceId: p.sessionId,
  }),
  'identity.sessions.revoked_all': actedOnAccountRecord,
  'identity.user.deactivated': (p) => accountActiveRecord(p, false),
  'identity.user.reactivated': (p) => accountActiveRecord(p, true),
  'identity.user.registered': (p) => ({ actorId: p.playerId, actorType: 'player' }),
  'identity.user.registration.failed': () => ({ resourceType: 'registration' }),
  'identity.2fa.reset': actedOnAccountRecord,
  'identity.trusted_device.revoked': actedOnAccountRecord,
  'identity.email.changed': (p) => ({
    ...selfServiceRecord(p),
    before: { email: p.previousEmail },
    after: {
      email: p.newEmail,
      ...(p.changedAt ? { changedAt: p.changedAt } : {}),
    },
  }),
  'identity.phone.verified': (p) => ({
    ...selfServiceRecord(p),
    before: { phoneVerified: p.previousPhoneVerified },
    after: { phoneVerified: true },
  }),
  'identity.security.login_withdrawal_alerts.updated': (p) => ({
    ...selfServiceRecord(p),
    before: { loginWithdrawalAlertsEnabled: p.previousEnabled },
    after: { loginWithdrawalAlertsEnabled: p.enabled },
  }),
  'identity.security.auto_logout.updated': (p) => ({
    ...selfServiceRecord(p),
    before: { autoLogoutDuration: p.previousDuration },
    after: { autoLogoutDuration: p.duration },
  }),
  'identity.security.require_two_factor.updated': (p) => ({
    ...selfServiceRecord(p),
    before: { requireTwoFactorOnLogin: p.previousEnabled },
    after: { requireTwoFactorOnLogin: p.enabled },
  }),
  'identity.security.withdrawal_pin.set': (p) => ({
    ...selfServiceRecord(p),
    before: { withdrawalPinSet: p.wasAlreadySet },
    after: { withdrawalPinSet: true },
  }),
  'identity.security.withdrawal_pin.removed': (p) => ({
    ...selfServiceRecord(p),
    before: { withdrawalPinSet: true },
    after: { withdrawalPinSet: false },
  }),
  'identity.security.withdrawal_pin.locked': (p) => ({
    ...selfServiceRecord(p),
    after: { withdrawalPinLockedUntil: p.lockedUntil },
  }),
  'identity.security.anti_phishing_code.set': (p) => ({
    ...selfServiceRecord(p),
    before: { antiPhishingCodeSet: p.wasAlreadySet },
    after: { antiPhishingCodeSet: true },
  }),
  'identity.social_account.linked': (p) => ({
    ...identitySubject(p),
    actorId: p.playerId ?? p.userId,
    actorType: 'player',
    after: { linkedProvider: p.provider },
  }),
  'identity.user.login': selfServiceRecord,
  'identity.user.logout': selfServiceRecord,
  'identity.2fa.enabled': selfServiceRecord,
  'identity.2fa.disabled': selfServiceRecord,
  'identity.2fa.verified': selfServiceRecord,
  'identity.2fa.failed': selfServiceRecord,
  'identity.2fa.backup_codes_regenerated': selfServiceRecord,
  'identity.2fa.lockout.triggered': selfServiceRecord,
  'identity.2fa.enrollment_blocked': selfServiceRecord,
  'identity.session.fingerprint_mismatch': selfServiceRecord,
  'identity.trusted_device.added': selfServiceRecord,
  'identity.password.reset': selfServiceRecord,
  'identity.password.changed': selfServiceRecord,
  'identity.email.verified': selfServiceRecord,
  'identity.profile.updated': selfServiceRecord,
} satisfies EventRecordMappers<'identity'>;
