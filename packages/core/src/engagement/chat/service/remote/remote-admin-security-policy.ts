import { ORPCError } from '@orpc/server';
import {
  type AdminSecurityPolicy,
  type AdminSessionContext,
  AdminSecurityWire,
  ADMIN_SECURITY_ROUTE,
} from '@openora/core/contracts';
import { type InternalClient, upstreamDownAs503 } from '@openora/core/server';

type RemoteAdminSecurityPolicyDeps = {
  client: InternalClient;
};

function assertEnrolled(
  deps: RemoteAdminSecurityPolicyDeps,
  context: AdminSessionContext,
): Promise<void> {
  return ask(deps, 'enrolled', context);
}

function assertSessionIntact(
  deps: RemoteAdminSecurityPolicyDeps,
  context: AdminSessionContext,
): Promise<void> {
  return ask(deps, 'session_intact', context);
}

type AdminSecurityCheck = 'enrolled' | 'session_intact';

async function readRefusal(
  deps: RemoteAdminSecurityPolicyDeps,
  check: AdminSecurityCheck,
  { userId, sessionId, ip, userAgent }: AdminSessionContext,
) {
  try {
    return AdminSecurityWire.output.parse(
      await deps.client.request('POST', ADMIN_SECURITY_ROUTE, {
        check,
        userId,
        sessionId,
        ip,
        userAgent,
      }),
    ).refusal;
  } catch (err) {
    throw upstreamDownAs503(err);
  }
}

async function ask(
  deps: RemoteAdminSecurityPolicyDeps,
  check: AdminSecurityCheck,
  context: AdminSessionContext,
): Promise<void> {
  const refusal = await readRefusal(deps, check, context);
  if (refusal) {
    throw new ORPCError(refusal.code, {
      message: refusal.message,
      ...(refusal.reason ? { data: { reason: refusal.reason } } : {}),
    });
  }
}

export function createRemoteAdminSecurityPolicy(deps: RemoteAdminSecurityPolicyDeps) {
  return {
    assertEnrolled: (context: AdminSessionContext) => assertEnrolled(deps, context),
    assertSessionIntact: (context: AdminSessionContext) => assertSessionIntact(deps, context),
  } satisfies AdminSecurityPolicy;
}

export type RemoteAdminSecurityPolicy = ReturnType<typeof createRemoteAdminSecurityPolicy>;
