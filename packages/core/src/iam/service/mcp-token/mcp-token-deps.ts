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

export type McpTokenDeps = {
  drizzle: DrizzleService;
  audit: AuditWritePort;
  events: EventBus;
  rateLimiter: RateLimiterAdapter<RateLimitKey>;
  reauthentication: FreshReauthentication;
  config: McpTransportConfig;
  now: () => Date;
};

export function createMcpTokenDeps({
  drizzle,
  audit,
  events,
  rateLimiter,
  reauthentication,
  config,
  now,
}: McpTokenServiceDeps): McpTokenDeps {
  return {
    drizzle,
    audit,
    events,
    rateLimiter,
    reauthentication,
    config,
    now: now ?? (() => new Date()),
  };
}
