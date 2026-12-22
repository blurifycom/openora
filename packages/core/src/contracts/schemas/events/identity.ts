import * as z from 'zod';
import { TimestampSchema, UuidSchema } from '../common.js';
import { PlayEligibilitySnapshotSchema } from '../ledger.js';
import { CountryCodeSchema } from '../igaming-config.js';
import {
  AutoLogoutDurationSchema,
  RegistrationFailureReasonSchema,
  SocialProviderSchema,
  UsernameSchema,
} from '../identity.js';
import { authContextBase, projectionRepairRequest } from './shared.js';

export const TWO_FACTOR_METHODS = ['totp', 'otp', 'backup_code', 'webauthn'] as const;

export const TwoFactorMethodSchema = z.enum(TWO_FACTOR_METHODS);

export type TwoFactorMethod = z.infer<typeof TwoFactorMethodSchema>;

export const AUTHENTICATION_METHODS = [
  'password',
  'email_verification',
  'phone',
  'totp',
  'otp',
  'backup_code',
  'google',
  'twitter',
] as const;

export const AuthenticationMethodSchema = z.enum(AUTHENTICATION_METHODS);

export type AuthenticationMethod = z.infer<typeof AuthenticationMethodSchema>;

export const identityEvents = {
  'identity.user.registered': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    countryCode: CountryCodeSchema.nullable().optional(),
    termsVersion: z.string().optional(),
    acceptedTerms: z.literal(true).optional(),
    acceptedAge: z.literal(true).optional(),
    provider: SocialProviderSchema.optional(),
  }),
  'identity.user.registration.failed': authContextBase.extend({
    email: z.email(),
    username: UsernameSchema.optional(),
    reason: RegistrationFailureReasonSchema,
  }),
  'identity.user.login': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    provider: SocialProviderSchema.optional(),
  }),
  'identity.authentication.succeeded': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    method: AuthenticationMethodSchema,
  }),
  'identity.user.login.failed': authContextBase.extend({
    email: z.email().optional(),
    username: UsernameSchema.optional(),
    reason: z.string().nullable().optional(),
    attemptsRemaining: z.number().int().optional(),
    countryCode: CountryCodeSchema.nullable().optional(),
  }),
  'identity.social_account.linked': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    provider: SocialProviderSchema,
  }),
  'identity.user.logout': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
  }),
  'identity.user.phone_login': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    method: z.literal('phone'),
  }),
  'identity.phone_otp.requested': authContextBase.extend({ userId: UuidSchema }),
  'identity.phone_otp.cancelled': authContextBase.extend({
    userId: UuidSchema,
    reason: z.enum(['max_attempts', 'new_otp_requested']),
  }),
  'identity.user.lockout.triggered': authContextBase.extend({
    userId: UuidSchema,
    email: z.email(),
    tier: z.number().int().positive().optional(),
    lockoutUntil: TimestampSchema,
  }),
  'identity.user.unlocked': authContextBase.extend({
    userId: UuidSchema,
    email: z.email(),
    actorId: UuidSchema,
    previousFailedAttempts: z.number().int().optional(),
    previousLockoutUntil: TimestampSchema.nullable().optional(),
  }),
  'identity.2fa.enabled': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    method: TwoFactorMethodSchema,
  }),
  'identity.2fa.disabled': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    method: TwoFactorMethodSchema,
    stepUpMethod: TwoFactorMethodSchema,
  }),
  'identity.2fa.verified': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    method: TwoFactorMethodSchema,
    trustedDevice: z.boolean(),
  }),
  'identity.2fa.failed': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    method: TwoFactorMethodSchema,
    attemptsRemaining: z.number().int().nonnegative(),
  }),
  'identity.2fa.backup_codes_regenerated': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    stepUpMethod: TwoFactorMethodSchema,
  }),
  'identity.2fa.reset': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    actorId: UuidSchema,
    reason: z.string(),
  }),
  'identity.2fa.lockout.triggered': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    lockoutUntil: TimestampSchema,
  }),
  'identity.2fa.enrollment_blocked': authContextBase.extend({
    userId: UuidSchema,
  }),
  'identity.session.fingerprint_mismatch': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    sessionId: UuidSchema,
    mismatch: z.enum(['user_agent', 'ip']),
  }),
  'identity.trusted_device.added': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    deviceId: UuidSchema,
    label: z.string(),
    expiresAt: TimestampSchema,
  }),
  'identity.trusted_device.revoked': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    deviceId: UuidSchema,
    actorId: UuidSchema.optional(),
  }),
  'identity.password.reset': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
  }),
  'identity.password.changed': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
  }),
  'identity.email.verified': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
  }),
  'identity.email.changed': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    previousEmail: z.email(),
    newEmail: z.email(),
    changedAt: TimestampSchema.optional(),
    auditRecorded: z.literal(true).optional(),
  }),
  'identity.phone.verified': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    previousPhoneVerified: z.boolean(),
  }),
  'identity.security.login_withdrawal_alerts.updated': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    previousEnabled: z.boolean(),
    enabled: z.boolean(),
  }),
  'identity.security.auto_logout.updated': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    previousDuration: AutoLogoutDurationSchema,
    duration: AutoLogoutDurationSchema,
  }),
  'identity.security.require_two_factor.updated': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    previousEnabled: z.boolean(),
    enabled: z.boolean(),
  }),
  'identity.security.withdrawal_pin.set': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    wasAlreadySet: z.boolean(),
  }),
  'identity.security.withdrawal_pin.removed': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
  }),
  'identity.security.withdrawal_pin.locked': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    lockedUntil: TimestampSchema,
  }),
  'identity.security.anti_phishing_code.set': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    wasAlreadySet: z.boolean(),
  }),
  'identity.profile.updated': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
  }),
  'identity.play_eligibility.changed': PlayEligibilitySnapshotSchema,
  'identity.play_eligibility.repair_requested': projectionRepairRequest,
} as const;

export const identitySessionEvents = {
  'identity.user.deactivated': authContextBase.extend({ userId: UuidSchema, actorId: UuidSchema }),
  'identity.user.reactivated': authContextBase.extend({ userId: UuidSchema, actorId: UuidSchema }),
  'identity.session.seen': z.object({
    userId: UuidSchema,
    sessionId: UuidSchema,
    seenAt: TimestampSchema,
  }),
  'identity.session.revoked': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    sessionId: UuidSchema,
    actorId: UuidSchema.optional(),
  }),
  'identity.sessions.revoked_all': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    actorId: UuidSchema.optional(),
    exceptSessionId: UuidSchema.optional(),
  }),
  'identity.user.login_blocked': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    reason: z.literal('inactive'),
  }),
  'identity.user.unauthorized_access': authContextBase.extend({
    userId: UuidSchema,
    playerId: UuidSchema.nullable(),
    resource: z.string(),
    action: z.string(),
    role: z.string().optional(),
  }),
  'identity.password.admin_reset_requested': authContextBase.extend({
    userId: UuidSchema,
    email: z.email(),
    actorId: UuidSchema,
  }),
} as const;
