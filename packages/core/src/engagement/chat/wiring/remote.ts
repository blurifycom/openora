import * as z from 'zod';
import {
  createInternalClient,
  REMOTE_SESSION_RESOLVER,
  AuthContextSchema,
  type CoreTokenCatalog,
  type InternalClient,
  type ServiceView,
  type PluginContext,
} from '@openora/core/server';
import {
  ADMIN_SECURITY_POLICY,
  ADMIN_PERMISSION_RESOLVER,
  ACCOUNT_READER,
  REALTIME_TRANSPORT,
  createCell,
} from '@openora/core/contracts';
import { createRemoteAccountReader } from '../service/remote/remote-account-reader.js';
import { createRemoteAdminPermissionResolver } from '../service/remote/remote-admin-permission-resolver.js';
import { createRemoteAdminSecurityPolicy } from '../service/remote/remote-admin-security-policy.js';
import { createRemoteSessionResolver } from '../service/remote/remote-session-resolver.js';
import { chatLogger } from '../service/shared/chat-logger.js';

const IDENTITY_CALL_TIMEOUT_MS = 2_000;

function identityClient(service: ServiceView): InternalClient | null {
  const url = process.env['IDENTITY_SERVICE_URL'];
  if (!url) {
    return null;
  }
  if (service.name === null || service.serves('identity')) {
    throw new Error(
      'IDENTITY_SERVICE_URL is set, but this process serves the identity module itself. ' +
        'Unset it, or run chat in a service that identity is not home to.',
    );
  }
  if (
    process.env['NODE_ENV'] === 'production' &&
    new URL(url).protocol !== 'https:' &&
    process.env['IDENTITY_SERVICE_ALLOW_HTTP'] !== 'true'
  ) {
    throw new Error(
      'IDENTITY_SERVICE_URL is not https in production, so account reads and the session ' +
        'cookies chat forwards would cross the network in clear text. Use https, or set ' +
        'IDENTITY_SERVICE_ALLOW_HTTP=true where a service mesh inside the private network ' +
        'encrypts the hop.',
    );
  }
  return createInternalClient({
    baseUrl: url,
    serviceName: process.env['SERVICE_NAME'] || 'monolith',
    audience: process.env['IDENTITY_SERVICE_NAME'] || 'monolith',
    secrets: process.env['INTERNAL_API_SECRETS'],
    timeoutMs: IDENTITY_CALL_TIMEOUT_MS,
  });
}

const SESSION_PURGE_CHANNEL = 'chat:session-purge';
const SessionPurgeSchema = AuthContextSchema.pick({ userId: true });
type SessionPurge = z.infer<typeof SessionPurgeSchema>;

const SESSION_ENDING_EVENTS = [
  'identity.session.revoked',
  'identity.sessions.revoked_all',
  'identity.user.deactivated',
] as const;

export function registerRemoteIdentity(ctx: PluginContext<CoreTokenCatalog>) {
  const identity = identityClient(ctx.service);
  if (!identity) {
    return false;
  }
  const remoteAccounts = createRemoteAccountReader(identity);
  ctx.provide(ACCOUNT_READER, () => remoteAccounts);
  ctx.provide(ADMIN_SECURITY_POLICY, () => createRemoteAdminSecurityPolicy({ client: identity }));
  ctx.provide(ADMIN_PERMISSION_RESOLVER, () =>
    createRemoteAdminPermissionResolver({ client: identity }),
  );
  const remoteSessions = createRemoteSessionResolver(identity);
  const announcer = createCell<((userId: string) => void | Promise<void>) | undefined>(undefined);
  ctx.provide(REMOTE_SESSION_RESOLVER, (c) => {
    const transport = c.get(REALTIME_TRANSPORT);
    c.onDispose(
      transport.subscribe<unknown>(SESSION_PURGE_CHANNEL, (payload) => {
        const purge = SessionPurgeSchema.safeParse(payload);
        if (purge.success) {
          remoteSessions.purgeUser(purge.data.userId);
        } else {
          chatLogger.warn({ issues: purge.error.issues }, 'ignored a malformed session purge');
        }
      }),
    );
    announcer.set((userId) => transport.publish<SessionPurge>(SESSION_PURGE_CHANNEL, { userId }));
    return remoteSessions;
  });
  for (const topic of SESSION_ENDING_EVENTS) {
    ctx.events.on(topic, async (payload) => {
      const announcePurge = announcer.get();
      if (!announcePurge) {
        throw new Error('chat session purge: resolver not constructed yet');
      }
      await announcePurge(payload.userId);
    });
  }
  return true;
}
