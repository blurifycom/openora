import * as z from 'zod';
import {
  UuidSchema,
  TimestampSchema,
  IdentitySuccessSchema,
  TrustCurrentDeviceInputSchema,
} from '@openora/core/contracts';
import { oc } from '@orpc/contract';

export const TrustedDeviceItemSchema = z.object({
  id: UuidSchema,
  label: z.string(),
  browser: z.string().nullable(),
  os: z.string().nullable(),
  ipAddress: z.string().nullable(),
  lastUsedAt: TimestampSchema,
  expiresAt: TimestampSchema,
  isCurrent: z.boolean(),
});

export type TrustedDeviceItem = z.infer<typeof TrustedDeviceItemSchema>;

export const AdminSecurityStatusSchema = z.object({
  twoFactorEnabled: z.boolean(),
  backupCodesRemaining: z.number().int().nonnegative().nullable(),
  enrollmentRequired: z.boolean(),
  trustedDeviceDays: z.number().int().nonnegative(),
  trustedDeviceUntil: TimestampSchema.nullable(),
  lockedUntil: TimestampSchema.nullable(),
});

export type AdminSecurityStatus = z.infer<typeof AdminSecurityStatusSchema>;

export const deviceContract = {
  adminSecurity: {
    status: oc
      .route({ method: 'GET', path: '/identity/admin-security/status' })
      .output(AdminSecurityStatusSchema),

    trustedDevices: oc
      .route({ method: 'GET', path: '/identity/admin-security/trusted-devices' })
      .output(z.array(TrustedDeviceItemSchema)),

    trustCurrentDevice: oc
      .route({ method: 'POST', path: '/identity/admin-security/trusted-devices/trust' })
      .input(TrustCurrentDeviceInputSchema)
      .output(IdentitySuccessSchema),

    revokeTrustedDevice: oc
      .route({ method: 'POST', path: '/identity/admin-security/trusted-devices/revoke' })
      .input(z.object({ id: UuidSchema }))
      .output(IdentitySuccessSchema),

    resetUserTwoFactor: oc
      .route({ method: 'POST', path: '/identity/admin-security/2fa/reset' })
      .input(z.object({ userId: UuidSchema, reason: z.string().trim().min(10).max(500) }))
      .output(IdentitySuccessSchema),

    resetPlayerTwoFactor: oc
      .route({ method: 'POST', path: '/identity/admin-security/2fa/reset-player' })
      .input(z.object({ userId: UuidSchema, reason: z.string().trim().min(10).max(500) }))
      .output(IdentitySuccessSchema),

    revokeUserTrustedDevice: oc
      .route({ method: 'POST', path: '/identity/admin-security/trusted-devices/revoke-for-user' })
      .input(z.object({ userId: UuidSchema, id: UuidSchema }))
      .output(IdentitySuccessSchema),
  },
};
