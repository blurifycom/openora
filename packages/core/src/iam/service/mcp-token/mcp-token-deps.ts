import type {
  AuditWritePort,
  RateLimiterAdapter,
  RateLimitKey,
  FreshReauthentication,
  McpTransportConfig,
  ClientMeta,
} from '@openora/core/contracts';
import { DrizzleService, type EventBus } from '@openora/core/server';

export type McpTokenServiceDeps = {
  drizzle: DrizzleService;
  audit: AuditWritePort;
  events: EventBus;
  rateLimiter: RateLimiterAdapter<RateLimitKey>;
  reauthentication: FreshReauthentication;
  config: McpTransportConfig;
  now?: (() => Date) | undefined;
};

export type IssuerMeta = ClientMeta & { role?: string | undefined };

export type McpTokenDeps = Omit<McpTokenServiceDeps, 'now'> & { now: () => Date };

export function createMcpTokenDeps({ now, ...deps }: McpTokenServiceDeps): McpTokenDeps {
  return { ...deps, now: now ?? (() => new Date()) };
}
