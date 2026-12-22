import type { ClientMeta } from '@openora/core/contracts';
import { serializeRow } from '@openora/core/server';
import type { McpToken } from '../../schema/index.js';
import { mcpTokenStatus } from '../../shared/mcp-token.js';

const DATE_FIELDS = ['createdAt', 'expiresAt', 'revokedAt', 'lastUsedAt'] as const;

export function toMcpTokenDto(row: McpToken, now: Date) {
  const { tokenHash: _tokenHash, ...token } = row;
  return { ...serializeRow(token, { dateFields: DATE_FIELDS }), status: mcpTokenStatus(row, now) };
}

export function auditClientMeta(meta: Partial<ClientMeta>) {
  return { ip: meta.ip ?? null, userAgent: meta.userAgent ?? null };
}
