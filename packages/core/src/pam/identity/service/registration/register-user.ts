import { ORPCError } from '@orpc/server';
import { eq } from 'drizzle-orm';
import {
  MINUTE_MS,
  type RegistrationFailureReason,
  type RegisterInput,
  type ClientMeta,
  type User,
} from '@openora/core/contracts';
import { type NodeHeaders, extractClientMeta, assertRateLimit } from '@openora/core/server';
import { nodeHeadersToHeaders } from '../../../shared/headers-mapper.js';
import { assertUsernameAllowed } from '../../../shared/username.js';
import { user } from '../../schema/index.js';
import { authApi } from '../shared/auth-api.js';
import type { IdentityDeps } from '../shared/deps.js';
import { BetterAuthErrorBodySchema, ensureOk } from '../shared/ensure-ok.js';
import { identityLogger } from '../shared/identity-logger.js';
import type { BetterAuthUser } from '../shared/to-user.js';
import { findUserIdByUsername } from './find-user-id-by-username.js';
import { finishRegistration } from './finish-registration.js';
import { UsernameConflictError } from './registration.errors.js';
import type { Registrant, StoredRegistrationConsent } from './registration.types.js';
import { storeRegistrationConsent } from './store-registration-consent.js';

async function isUserInsertFailure(res: globalThis.Response) {
  const body = BetterAuthErrorBodySchema.safeParse(
    await res
      .clone()
      .json()
      .catch(() => null),
  );
  return body.success && body.data.code === 'FAILED_TO_CREATE_USER';
}

export const REGISTER_RATE_LIMIT = { limit: 5, windowMs: 15 * MINUTE_MS };

function emitRegistrationFailed(
  deps: IdentityDeps,
  reason: RegistrationFailureReason,
  input: RegisterInput,
  { ip, userAgent }: ClientMeta,
) {
  deps.events.emit('identity.user.registration.failed', {
    email: input.email,
    username: input.username,
    reason,
    ip,
    userAgent,
  });
}

export async function registerUser(
  deps: IdentityDeps,
  input: RegisterInput,
  reqHeaders: NodeHeaders,
) {
  const { ip, userAgent } = extractClientMeta(reqHeaders);
  const meta = { ip, userAgent };
  const { registration, provisioning, countryCode } = await assertRegistrationAllowed(
    deps,
    input,
    meta,
  );
  const headers = nodeHeadersToHeaders(reqHeaders);
  const authResponse = await authApi(deps).signUpEmail({
    body: {
      email: input.email,
      password: input.password,
      name: input.username,
      username: input.username,
    },
    headers,
    asResponse: true,
  });
  if (!authResponse.ok) {
    const answer = await answerFailedSignUp(deps, { input, meta, authResponse });
    if (answer) {
      return answer;
    }
  }
  const body = (await authResponse.json()) as { user: BetterAuthUser };
  if ((await findUserIdByEmail(deps, input.email)) !== body.user.id) {
    emitRegistrationFailed(deps, 'email_already_registered', input, meta);
    return { status: 'check-email' as const };
  }
  await deps.drizzle.db
    .update(user)
    .set({ passwordMeetsPolicy: true })
    .where(eq(user.id, body.user.id));
  const registrant: Registrant = {
    userId: body.user.id,
    termsVersion: registration.termsVersion,
    consentAt: new Date(),
    meta,
    acquisition: input.acquisition,
    timezone: input.timezone,
    countryCode,
  };
  let consent: StoredRegistrationConsent;
  try {
    consent = await storeRegistrationConsent(deps, provisioning, registrant);
  } catch (err) {
    emitRegistrationFailed(deps, 'error', input, meta);
    throw err;
  }
  await finishRegistration(deps, registrant, consent);
  await sendVerificationCode(deps, { email: input.email, userId: body.user.id, headers });
  return { status: 'check-email' as const };
}

async function assertRegistrationAllowed(
  deps: IdentityDeps,
  input: RegisterInput,
  meta: ClientMeta,
) {
  const registration = deps.platformConfig?.registration;
  const provisioning = deps.playerProvisioning;
  if (!registration || !provisioning) {
    emitRegistrationFailed(deps, 'registration_disabled', input, meta);
    throw new ORPCError('FORBIDDEN', { message: 'Registration is unavailable' });
  }
  try {
    await assertRateLimit(
      deps.limiter,
      `register:${input.email.toLowerCase()}`,
      REGISTER_RATE_LIMIT,
    );
    await assertRateLimit(deps.limiter, `register-ip:${meta.ip ?? 'unknown'}`, REGISTER_RATE_LIMIT);
  } catch (err) {
    emitRegistrationFailed(deps, 'rate_limited', input, meta);
    throw err;
  }
  const geo = deps.geoCheck ? await deps.geoCheck.checkAccess(meta.ip) : null;
  if (geo && !geo.allowed) {
    emitRegistrationFailed(deps, 'geo_blocked', input, meta);
    throw new ORPCError('FORBIDDEN', { message: 'Registration is unavailable' });
  }
  try {
    assertUsernameAllowed(input.username, deps.platformConfig?.reservedUsernames);
  } catch (err) {
    emitRegistrationFailed(deps, 'username_blocked', input, meta);
    throw err;
  }
  return { registration, provisioning, countryCode: geo?.countryCode ?? null };
}

async function answerFailedSignUp(
  deps: IdentityDeps,
  {
    input,
    meta,
    authResponse,
  }: { input: RegisterInput; meta: ClientMeta; authResponse: globalThis.Response },
) {
  const existingUserId = (await isUserInsertFailure(authResponse))
    ? await findUserIdByEmail(deps, input.email)
    : null;
  if (existingUserId) {
    identityLogger.warn(
      { existingUserId, status: authResponse.status },
      'sign-up lost a concurrent same-email race - answered as a known address',
    );
    emitRegistrationFailed(deps, 'email_already_registered', input, meta);
    return { status: 'check-email' as const };
  }
  if (await findUserIdByUsername(deps, input.username)) {
    emitRegistrationFailed(deps, 'username_taken', input, meta);
    throw new UsernameConflictError();
  }
  emitRegistrationFailed(deps, 'error', input, meta);
  await ensureOk(authResponse, { genericMessage: 'Registration is unavailable' });
  return null;
}

async function sendVerificationCode(
  deps: IdentityDeps,
  { email, userId, headers }: { email: string; userId: User['id']; headers: Headers },
) {
  const otpResponse = await authApi(deps).sendVerificationOTP({
    body: { email, type: 'email-verification' },
    headers,
    asResponse: true,
  });
  if (!otpResponse.ok) {
    identityLogger.error(
      { userId, status: otpResponse.status },
      'verification code could not be sent - player must request a new one',
    );
  }
}

async function findUserIdByEmail(deps: IdentityDeps, email: string) {
  const [row] = await deps.drizzle.db
    .select({ id: user.id })
    .from(user)
    .where(eq(user.email, email.toLowerCase()))
    .limit(1);
  return row?.id ?? null;
}
