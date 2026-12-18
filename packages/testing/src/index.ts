export { setupTestDb, applyMigrations, type TestDb } from './db.js';
export {
  bootTestApp,
  splitService,
  TESTING_ENTRIES,
  type TestApp,
  type BootTestAppConfig,
} from './app.js';
export { flushAudit } from './audit.js';
export {
  asPlayer,
  asAdmin,
  registrationRequestHeaders,
  type TestClient,
  type AdminCreds,
} from './request.js';
export {
  forceEmailVerified,
  registerPlayer,
  registerAndMaterializePlayer,
  submitRegistration,
  uniqueUsername,
  verificationOtpFor,
  verifyEmailByOtp,
  waitForEmail,
  type RegisterPlayerInput,
} from './register.js';
export { capturedEmailsFor, clearCapturedEmails, type CapturedEmail } from './captured-emails.js';
export { seedMinimal, type SeedMinimalOptions } from './seed.js';
export { seedDemoData } from '@openora/core/seed/local';
export type { SeedAuth, SeedOptions, SeedResult } from '@openora/core/seed/local';
export { bootE2e, closeE2e, type E2e, type BootE2eOptions } from './e2e.js';
export {
  eventually,
  playEligibilityProjected,
  registerEligiblePlayer,
} from './play-eligibility.js';
export { secretFromTotpUri, totpCode } from './totp.js';
export {
  assignIamRoleByKey,
  assignTag,
  deactivateUser,
  newPlayer,
  newStaff,
  readJson,
  registerChatter,
  roleIdByKey,
  screenedWithdrawalStatus,
  verifyKyc,
  type Chatter,
  type NamedAccount,
} from './helpers.js';
export { bootSlots, withEnv, type BootSlot, type BootSlots, type EnvVars } from './boot-slots.js';
