export type { AuthOptions, Auth, DispatchOtpMail } from './auth.js';
export { createAuth, runInAuthTransaction } from './auth.js';
export { maskEmail } from './mask-email.js';
export {
  createAdminGuard,
  ADMIN_GUARD,
  type AdminGuard,
  type AdminGuardDeps,
} from './admin-guard.js';
export type { AdminCaller } from './admin-guard.js';
export { actorFields } from './actor-fields.js';
export { requireAdmin } from './require-admin.js';
export { createSessionResolver, type SessionResolver, AUTH_SESSION } from './session-resolver.js';
export {
  LOCAL_SESSION_RESOLVER,
  REMOTE_SESSION_RESOLVER,
  SESSION_RESOLVER_ROUTE,
  SessionResolverWire,
  resolveSessionChain,
} from './request-session.js';
export type {
  RequestSessionResolver,
  SessionChainPorts,
  SessionOutcome,
} from './request-session.js';
export { signSessionCookie, type SessionCookieConfig } from './sign-session-cookie.js';
export {
  ac,
  roles,
  statement,
  isRoleName,
  isStaffRole,
  userRole,
  holdsGrant,
} from './permissions.js';
export type { RoleName, ResourceName, ActionOf } from './permissions.js';
export {
  PERMISSION_LEVELS,
  SUPPORTED_LEVELS,
  readActions,
  readActionsOf,
  actionsOf,
  levelRank,
  isLevelSufficient,
  levelToActions,
  actionsToLevel,
} from './permission-levels.js';
export type { PermissionLevel } from './permission-levels.js';
export {
  SOCIAL_CALLBACK_PATH,
  completeSocialSignIn,
  enabledSocialProviders,
  isTrustedSocialRedirect,
  normalizeSocialRedirect,
  toSocialSignInError,
  resolveSocialAuthConfig,
  startSocialSignIn,
} from './social.js';
export type {
  SocialAuthConfig,
  SocialAuthOptions,
  SocialProviderCredentials,
  SocialServerContext,
  SocialSessionVerdict,
  SocialSignInHooks,
} from './social.js';
