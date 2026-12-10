import {
  EVENT_BUS,
  DRIZZLE,
  ADMIN_GUARD,
  createLogger,
  type Plugin,
  type TypedContainer,
  type CoreTokenCatalog,
} from '@openora/core/server';
import {
  PLAYER_SEGMENT_READER,
  PLAYER_TAGS,
  WALLET_READER,
  IDENTITY_READER,
  ADMIN_USER_DIRECTORY,
  JOB_QUEUE,
  LEDGER_PLAY_ELIGIBILITY,
  PLAY_ELIGIBILITY,
  AUDIT_WRITER,
  WITHDRAWAL_SCREENER,
  McpToolError,
  queue,
  runActorAdminId,
  type ActionExecutionOutcome,
  type Player,
  type RunActor,
  type TagKey,
} from '@openora/core/contracts';
import z from 'zod';
import { PlayerSegmentReaderService } from './adapters/player-segment-reader.service.js';
import { SegmentCountsService } from './service/segment-counts.service.js';
import {
  TagService,
  TagNotFoundError,
  PlayerNotFoundError,
  PlayerNotEligibleForTagError,
  type TagAssignmentRefusal,
} from './service/tag.service.js';
import { TagRuleService } from './service/tag-rule.service.js';
import {
  TagEvaluationService,
  WITHDRAWAL_SCREENING_QUEUE,
  WithdrawalScreeningJobSchema,
} from './service/tag-evaluation.service.js';
import { createTagRouter } from './router/index.js';
import {
  addTagAction,
  segmentCountsTool,
  sendToManualReviewAction,
} from './contract/agent-tools.js';

const logger = createLogger('pam-tag');
const WITHDRAWAL_SCREENING_CONCURRENCY = 16;

type ProposedAssignment = {
  playerId: Player['id'];
  tagKey: TagKey;
  reason: string;
  actor: RunActor;
};

function preconditionOutcome(refusal: string | null) {
  return refusal === null ? { ok: true as const } : { ok: false as const, code: refusal };
}

export function manualReviewRefusal(refusal: TagAssignmentRefusal | null) {
  return refusal === 'tag_already_active' ? 'already_in_manual_review' : refusal;
}

async function assignForProposal(
  tags: TagService,
  { playerId, tagKey, reason, actor }: ProposedAssignment,
): Promise<ActionExecutionOutcome> {
  try {
    const outcome = await tags.assignPlayerTagForProposal({
      playerId,
      tagKey,
      assignReason: reason,
      assignActor: 'manual',
      assignActorUserId: runActorAdminId(actor),
    });
    return { outcome: outcome.status === 'created' ? 'applied' : 'already_applied' };
  } catch (err) {
    if (err instanceof PlayerNotFoundError) {
      throw new McpToolError('player_not_found');
    }
    if (err instanceof TagNotFoundError) {
      throw new McpToolError('tag_not_found');
    }
    if (err instanceof PlayerNotEligibleForTagError) {
      throw new McpToolError('player_not_eligible');
    }
    throw err;
  }
}

export default {
  id: 'tag',
  dependsOn: ['identity', 'audit'],
  requiresPorts: [WALLET_READER],
  controlPorts: [
    {
      port: WITHDRAWAL_SCREENER,
      without: 'a withdrawal is screened on the review amount threshold only',
      routesOnly: true,
    },
  ],
  register(ctx) {
    let svc: TagService | null = null;
    const tagService = (c: TypedContainer<CoreTokenCatalog>) =>
      (svc ??= new TagService(
        c.get(DRIZZLE),
        c.get(EVENT_BUS),
        c.has(LEDGER_PLAY_ELIGIBILITY) ? c.get(LEDGER_PLAY_ELIGIBILITY) : c.get(PLAY_ELIGIBILITY),
        c.get(AUDIT_WRITER),
      ));

    let ruleSvc: TagRuleService | null = null;
    const ruleService = (c: TypedContainer<CoreTokenCatalog>) =>
      (ruleSvc ??= new TagRuleService(c.get(DRIZZLE), c.get(EVENT_BUS)));

    let evalSvc: TagEvaluationService | null = null;
    const tagEvaluationService = (c: TypedContainer<CoreTokenCatalog>) =>
      (evalSvc ??= new TagEvaluationService({
        tag: tagService(c),
        rule: ruleService(c),
        walletReader: c.get(WALLET_READER),
        identityReader: c.get(IDENTITY_READER),
        adminUserDirectory: c.get(ADMIN_USER_DIRECTORY),
        jobQueue: c.get(JOB_QUEUE),
        withdrawalScreener: c.has(WITHDRAWAL_SCREENER) ? c.get(WITHDRAWAL_SCREENER) : undefined,
      }));

    ctx.provide(PLAYER_TAGS, tagService);
    ctx.provide(PLAYER_SEGMENT_READER, (c) => new PlayerSegmentReaderService(c.get(DRIZZLE)));
    ctx.mcp.tool(segmentCountsTool, (c) => {
      const segments = new SegmentCountsService(c.get(DRIZZLE));
      return (input) => segments.counts(input);
    });

    const requireEvaluation = (): TagEvaluationService => {
      if (!evalSvc) {
        throw new Error('tag evaluation service not constructed');
      }
      return evalSvc;
    };

    ctx.events.on('wallet.deposit.completed', (p) => requireEvaluation().onDepositCompleted(p));
    ctx.events.on('wallet.withdrawal.completed', (p) =>
      requireEvaluation().onWithdrawalCompleted(p),
    );
    ctx.events.on('wallet.withdrawal.requested', (p) =>
      requireEvaluation().onWithdrawalRequested(p),
    );
    ctx.events.on('identity.user.login', (p) => requireEvaluation().onUserLogin(p));
    ctx.events.on('identity.user.phone_login', (p) => requireEvaluation().onUserPhoneLogin(p));
    ctx.events.on('compliance.kyc.submitted', (p) => requireEvaluation().onKycSubmitted(p));
    ctx.events.on('compliance.kyc.updated', (p) => requireEvaluation().onKycStatusUpdated(p));
    ctx.events.on('compliance.kyc.reverify_required', (p) =>
      requireEvaluation().onKycReverifyRequired(p),
    );
    ctx.events.on('compliance.kyc.high_risk_signal_detected', (p) =>
      requireEvaluation().onKycHighRiskSignalDetected(p),
    );
    ctx.events.on('compliance.aml.high_risk_detected', (p) =>
      requireEvaluation().onAmlHighRiskDetected(p),
    );
    ctx.events.on('compliance.kyc.underage_detected', (p) =>
      requireEvaluation().onKycUnderageDetected(p),
    );
    ctx.events.on('compliance.kyc.dob_mismatch_detected', (p) =>
      requireEvaluation().onKycDobMismatchDetected(p),
    );
    ctx.events.on('rg.self_exclusion.activated', (p) =>
      requireEvaluation().onSelfExclusionActivated(p),
    );
    ctx.events.on('rg.self_exclusion.lifted', (p) => requireEvaluation().onSelfExclusionLifted(p));
    ctx.events.on('player.level.changed', (p) => requireEvaluation().onPlayerLevelChanged(p));

    ctx.jobs.worker({
      queue: WITHDRAWAL_SCREENING_QUEUE,
      schema: WithdrawalScreeningJobSchema,
      options: { concurrency: WITHDRAWAL_SCREENING_CONCURRENCY },
      handler: ({ payload }) => requireEvaluation().screenRequestedWithdrawal(payload),
      onDeadLetter: (job, err) => {
        logger.error(
          { err, transactionId: job.payload.transactionId, attempt: job.attempt },
          'withdrawal screening exhausted retries; withdrawal left for a person',
        );
      },
    });

    ctx.jobs.worker({
      queue: queue('tag.daily-evaluation'),
      schema: z.object({}),
      handler: async () => {
        await evalSvc?.runDailyEvaluation();
      },
    });

    ctx.routers.add('tag', (c, options) => {
      const tagSvc = tagService(c);
      const ruleSvcForRouter = ruleService(c);
      tagEvaluationService(c);

      if (options?.mounted !== false) {
        void c
          .get(JOB_QUEUE)
          .schedule(
            queue('tag.daily-evaluation'),
            'tag.daily-evaluation.daily',
            {},
            { cron: '0 2 * * *' },
          );
      }

      return createTagRouter(tagSvc, ruleSvcForRouter, c.get(ADMIN_GUARD));
    });

    ctx.actions.register(addTagAction, (c) => {
      const tags = tagService(c);
      return {
        precondition: async ({ playerId, tagKey }) =>
          preconditionOutcome(await tags.assignmentRefusal(playerId, tagKey)),
        execute: ({ playerId, tagKey, reason }, _proposalId, actor) =>
          assignForProposal(tags, { playerId, tagKey, reason, actor }),
      };
    });

    ctx.actions.register(sendToManualReviewAction, (c) => {
      const tags = tagService(c);
      return {
        precondition: async ({ playerId }) =>
          preconditionOutcome(
            manualReviewRefusal(await tags.assignmentRefusal(playerId, 'withdrawal_review')),
          ),
        execute: ({ playerId, reason }, _proposalId, actor) =>
          assignForProposal(tags, { playerId, tagKey: 'withdrawal_review', reason, actor }),
      };
    });
  },
} as const satisfies Plugin<CoreTokenCatalog>;
