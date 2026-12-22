import {
  IDENTITY_READER,
  McpToolError,
  RG_STANDING_READER,
  runActorAdminId,
  userIdOfPlayer,
} from '@openora/core/contracts';
import { DRIZZLE } from '@openora/core/server';
import {
  kycQueueTool,
  kycStatusTool,
  requestEnhancedKycAction,
  rgFlagsQueueTool,
  rgPlayerStateTool,
} from '../contract/index.js';
import {
  assertEnhancedKycRequestable,
  requestEnhancedKyc,
} from '../service/kyc-staff/request-enhanced-kyc.js';
import { getKycStanding } from '../service/kyc/get-kyc-standing.js';
import { kycQueue } from '../service/queue/kyc-queue.js';
import { rgFlagsQueue } from '../service/queue/rg-flags-queue.js';
import { toRgPlayerState } from '../service/rg-standing/to-rg-player-state.js';
import { enhancedKycRefusalCode } from '../service/shared/shared.errors.js';
import { kycDepsOf } from './kyc.js';
import { complianceLogger, type CompliancePluginContext } from './shared.js';

export function wireAgentTools({ mcp }: CompliancePluginContext): void {
  mcp.tool(kycStatusTool, (c) => {
    const identity = c.get(IDENTITY_READER);
    if (!identity.getUserIdByPlayerId) {
      complianceLogger.warn(
        'the bound IDENTITY_READER has no getUserIdByPlayerId - kyc.status and request_enhanced_kyc will answer internal_error',
      );
    }
    const kyc = kycDepsOf(c);
    return async ({ playerId }) => {
      const userId = await userIdOfPlayer(identity, playerId);
      const standing = userId ? await getKycStanding(kyc, userId) : null;
      if (!standing) {
        throw new McpToolError('player_not_found');
      }
      return { playerId, ...standing };
    };
  });

  mcp.tool(rgPlayerStateTool, (c) => {
    const identity = c.get(IDENTITY_READER);
    return async ({ playerId, windowDays }) => {
      const reader = c.get(RG_STANDING_READER);
      const userId = await userIdOfPlayer(identity, playerId);
      const state = userId ? await reader.getStanding(userId, { windowDays }) : null;
      if (!state) {
        throw new McpToolError('player_not_found');
      }
      return toRgPlayerState(playerId, state);
    };
  });

  mcp.tool(rgFlagsQueueTool, (c) => {
    const drizzle = c.get(DRIZZLE);
    return (input) => rgFlagsQueue({ drizzle }, input);
  });

  mcp.tool(kycQueueTool, (c) => {
    const drizzle = c.get(DRIZZLE);
    return (input) => kycQueue({ drizzle }, input);
  });
}

export function wireAgentActions({ actions }: CompliancePluginContext): void {
  actions.register(requestEnhancedKycAction, (c) => {
    const identity = c.get(IDENTITY_READER);
    const kyc = kycDepsOf(c);
    return {
      precondition: async ({ playerId }) => {
        const userId = await userIdOfPlayer(identity, playerId);
        if (!userId) {
          return { ok: false, code: 'player_not_found' };
        }
        try {
          await assertEnhancedKycRequestable(kyc, userId);
        } catch (err) {
          return { ok: false, code: enhancedKycRefusalCode(err) };
        }
        return { ok: true };
      },
      execute: async ({ playerId, reason }, _proposalId, actor) => {
        const userId = await userIdOfPlayer(identity, playerId);
        if (!userId) {
          throw new McpToolError('player_not_found');
        }
        const { changed } = await requestEnhancedKyc(kyc, {
          userId,
          reason,
          actorId: runActorAdminId(actor),
        }).catch((err: unknown) => {
          throw new McpToolError(enhancedKycRefusalCode(err));
        });
        return { outcome: changed ? 'applied' : 'already_applied' };
      },
    };
  });
}
