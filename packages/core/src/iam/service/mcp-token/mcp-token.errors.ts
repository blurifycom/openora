import { makeNotFoundError, createDomainError, makeConflictError } from '@openora/core/server';
import { McpTokenErrorReasonSchema } from '../../contract/mcp-token.js';

export const McpTokenNotFoundError = makeNotFoundError('McpToken');

export const McpTokenTtlError = createDomainError<[maxDays: number]>(
  'McpTokenTtlError',
  (maxDays) => `An MCP token may live at most ${maxDays} days`,
  { reason: McpTokenErrorReasonSchema.enum.ttl_exceeds_max },
);

export const McpTransportDisabledError = makeConflictError(
  'McpTransportDisabledError',
  'The MCP transport is disabled',
  { reason: McpTokenErrorReasonSchema.enum.mcp_disabled },
);

export const McpTokenOwnerIneligibleError = createDomainError(
  'McpTokenOwnerIneligibleError',
  () => 'This account may not hold an MCP token',
  { reason: McpTokenErrorReasonSchema.enum.owner_ineligible },
);

export const McpTokenLimitError = createDomainError<[maxActive: number]>(
  'McpTokenLimitError',
  (maxActive) => `An admin may hold at most ${maxActive} active MCP tokens`,
  { reason: McpTokenErrorReasonSchema.enum.token_limit },
);

export class McpTokenReauthenticationRequiredError extends Error {
  readonly data = { reason: McpTokenErrorReasonSchema.enum.reauthentication_required };
  constructor() {
    super('Enter a second-factor code to issue an MCP token');
    this.name = 'McpTokenReauthenticationRequiredError';
  }
}

export class McpTokenReauthenticationFailedError extends Error {
  readonly data: { reason: string; attemptsLeft?: number };
  constructor(attemptsLeft?: number) {
    super('The password or second-factor code is incorrect');
    this.name = 'McpTokenReauthenticationFailedError';
    this.data = {
      reason: McpTokenErrorReasonSchema.enum.reauthentication_failed,
      ...(attemptsLeft === undefined ? {} : { attemptsLeft }),
    };
  }
}

export class McpTokenReauthenticationLockedError extends Error {
  readonly data: { reason: string; lockedUntil: string };
  constructor(lockedUntil: Date) {
    super('Too many incorrect second-factor codes. Try again later');
    this.name = 'McpTokenReauthenticationLockedError';
    this.data = {
      reason: McpTokenErrorReasonSchema.enum.reauthentication_locked,
      lockedUntil: lockedUntil.toISOString(),
    };
  }
}

export const McpTokenIssueError = createDomainError(
  'McpTokenIssueError',
  () => 'The MCP token could not be issued',
);
