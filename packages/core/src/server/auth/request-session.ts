import * as z from 'zod';
import {
  createToken,
  type PlayerActivityTracker,
  type SessionIdlePolicy,
  type Token,
  type TwoFactorSetupPolicy,
} from '@openora/core/contracts';
import { createLogger } from '../kernel/logger.js';
import {
  AuthContextSchema,
  SessionEndedReasonSchema,
  type AuthContext,
  type SessionEndedReason,
} from '../kernel/router-utils.js';
import type { SessionResolver } from './session-resolver.js';
import { isStaffRole } from './permissions.js';

export type SessionOutcome = {
  auth?: AuthContext;
  sessionEndedReason?: SessionEndedReason;
  unavailable?: true;
};

export type RequestSessionResolver = {
  resolve(headers: Headers): Promise<SessionOutcome>;
};

export const LOCAL_SESSION_RESOLVER: Token<RequestSessionResolver> =
  createToken('LOCAL_SESSION_RESOLVER');

export const REMOTE_SESSION_RESOLVER: Token<RequestSessionResolver> =
  createToken('REMOTE_SESSION_RESOLVER');

export type SessionChainPorts = {
  sessions: Pick<SessionResolver, 'resolveSession'>;
  idlePolicy: SessionIdlePolicy | undefined;
  twoFactorPolicy: TwoFactorSetupPolicy | undefined;
  activity: Pick<PlayerActivityTracker, 'touchLastSeen'> | undefined;
  recordsActivity?: boolean;
};

async function touchIdleSession(
  idlePolicy: SessionIdlePolicy,
  {
    userId,
    sessionId,
    recordsActivity,
  }: { userId: string; sessionId: string; recordsActivity: boolean },
): Promise<'active' | 'expired' | 'idle'> {
  try {
    return await idlePolicy.touch(userId, sessionId, { persist: recordsActivity });
  } catch (err) {
    createLogger('session-idle').error({ err }, 'touch failed');
    return 'expired';
  }
}

async function isTwoFactorSetupRequired(
  policy: TwoFactorSetupPolicy | undefined,
  userId: string,
): Promise<boolean | 'unknown'> {
  if (!policy) {
    return false;
  }
  try {
    return await policy.isSetupRequired(userId);
  } catch (err) {
    createLogger('two-factor-setup').error({ err }, 'setup check failed');
    return 'unknown';
  }
}

export async function resolveSessionChain(
  ports: () => SessionChainPorts,
  headers: Headers,
): Promise<SessionOutcome> {
  const { sessions, idlePolicy, twoFactorPolicy, activity, recordsActivity = true } = ports();
  const resolved = await sessions.resolveSession(headers);
  if (!resolved) {
    return {};
  }
  const { userId, sessionId, role } = resolved;

  if (sessionId && idlePolicy) {
    const state = await touchIdleSession(idlePolicy, { userId, sessionId, recordsActivity });
    if (state !== 'active') {
      return state === 'idle' ? { sessionEndedReason: 'idle_timeout' } : {};
    }
  }

  const twoFactorSetupRequired = await isTwoFactorSetupRequired(twoFactorPolicy, userId);
  if (twoFactorSetupRequired === 'unknown') {
    return {};
  }

  if (activity && recordsActivity) {
    await activity
      .touchLastSeen(userId)
      .catch((err: unknown) =>
        createLogger('player-activity').error({ err }, 'touchLastSeen failed'),
      );
  }

  return {
    auth: {
      userId,
      ...(sessionId ? { sessionId } : {}),
      ...(twoFactorSetupRequired ? { twoFactorSetupRequired } : {}),
      ...(isStaffRole(role) ? { staff: true } : {}),
    },
  };
}

export const SESSION_RESOLVER_ROUTE = '/identity/session';

const CREDENTIAL_MAX_LENGTH = 16_384;

export const SessionResolverWire = {
  input: z.object({
    cookie: z.string().max(CREDENTIAL_MAX_LENGTH).optional(),
    authorization: z.string().max(CREDENTIAL_MAX_LENGTH).optional(),
  }),
  output: z.object({
    auth: AuthContextSchema.nullable(),
    sessionEndedReason: SessionEndedReasonSchema.optional(),
  }),
} as const;
