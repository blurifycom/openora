import type { Theme } from '@openora/core/contracts';
import { user } from '../../schema/index.js';
import type { IdentityDeps } from './deps.js';

type AuthCall<B> = (opts: {
  body?: B;
  query?: Record<string, string>;
  headers: Headers;
  asResponse: true;
}) => Promise<globalThis.Response>;

type ExtendedAuthApi = {
  signUpEmail: AuthCall<
    Pick<typeof user.$inferInsert, 'email' | 'name' | 'username'> & { password: string }
  >;
  enableTwoFactor: AuthCall<{ password: string }>;
  verifyTOTP: AuthCall<{ code: string; trustDevice?: boolean }>;
  verifyBackupCode: AuthCall<{ code: string; trustDevice?: boolean }>;
  sendTwoFactorOTP: AuthCall<Record<string, never>>;
  verifyTwoFactorOTP: AuthCall<{ code: string; trustDevice?: boolean }>;
  generateBackupCodes: AuthCall<{ password: string }>;
  disableTwoFactor: AuthCall<{ password: string }>;
  requestPasswordResetEmailOTP: AuthCall<{ email: string }>;
  checkVerificationOTP: AuthCall<{ email: string; type: 'forget-password'; otp: string }>;
  resetPasswordEmailOTP: AuthCall<{ email: string; otp: string; password: string }>;
  sendVerificationOTP: AuthCall<{ email: string; type: 'email-verification' }>;
  verifyEmailOTP: AuthCall<{ email: string; otp: string }>;
  changePassword: AuthCall<{
    currentPassword: string;
    newPassword: string;
    revokeOtherSessions?: boolean;
  }>;
  requestEmailChangeEmailOTP: AuthCall<{ newEmail: string }>;
  changeEmailEmailOTP: AuthCall<{ newEmail: string; otp: string }>;
  updateUser: AuthCall<{ name?: string; image?: string | null; theme?: Theme; language?: string }>;
};

export const SUCCESS = { success: true as const };

export function authApi(deps: IdentityDeps) {
  return deps.auth.api as unknown as ExtendedAuthApi;
}
