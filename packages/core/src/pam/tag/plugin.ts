import {
  optionalPort,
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
import { countSegments } from './service/assignment/list-player-tags.js';
import { TagNotFoundError } from './service/shared/shared.errors.js';
import {
  PlayerNotFoundError,
  PlayerNotEligibleForTagError,
} from './service/assignment/assignment.errors.js';
import {
  type TagAssignmentRefusal,
  assignPlayerTagForProposal,
  assignmentRefusal,
} from './service/assignment/assignment-refusal.js';
import { type TagDeps, type TagRuleDeps } from './service/shared/deps.js';
import {
  WITHDRAWAL_SCREENING_QUEUE,
  WithdrawalScreeningJobSchema,
  onWithdrawalCompleted,
  onWithdrawalRequested,
  screenRequestedWithdrawal,
} from './service/evaluation/on-withdrawal-requested.js';
import {
  createTagEvaluationDeps,
  type TagEvaluationDeps,
} from './service/evaluation/tag-evaluation-deps.js';
import { onDepositCompleted } from './service/evaluation/on-deposit-completed.js';
import { onUserLogin, onUserPhoneLogin } from './service/evaluation/on-user-login.js';
import {
  onKycSubmitted,
  onKycStatusUpdated,
  onKycReverifyRequired,
} from './service/evaluation/on-kyc-status-updated.js';
import {
  onKycHighRiskSignalDetected,
  onAmlHighRiskDetected,
  onKycUnderageDetected,
  onKycDobMismatchDetected,
  onSelfExclusionActivated,
  onSelfExclusionLifted,
  onPlayerLevelChanged,
} from './service/evaluation/on-aml-high-risk-detected.js';
import { runDailyEvaluation } from './service/evaluation/run-daily-evaluation.js';
import { playerTagsPort } from './wiring/assignment.js';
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
  tags: TagDeps,
  { playerId, tagKey, reason, actor }: ProposedAssignment,
): Promise<ActionExecutionOutcome> {
  try {
    const outcome = await assignPlayerTagForProposal(tags, {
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
    let svc: TagDeps | null = null;
    const tagService = (c: TypedContainer<CoreTokenCatalog>) =>
      (svc ??= {
        drizzle: c.get(DRIZZLE),
        event: c.get(EVENT_BUS),
        playEligibility: c.has(LEDGER_PLAY_ELIGIBILITY)
          ? c.get(LEDGER_PLAY_ELIGIBILITY)
          : c.get(PLAY_ELIGIBILITY),
        audit: c.get(AUDIT_WRITER),
      });

    let ruleSvc: TagRuleDeps | null = null;
    const ruleService = (c: TypedContainer<CoreTokenCatalog>) =>
      (ruleSvc ??= { drizzle: c.get(DRIZZLE), events: c.get(EVENT_BUS) });

    let evalSvc: TagEvaluationDeps | null = null;
    const tagEvaluationService = (c: TypedContainer<CoreTokenCatalog>) =>
      (evalSvc ??= createTagEvaluationDeps({
        tag: tagService(c),
        rule: ruleService(c),
        walletReader: c.get(WALLET_READER),
        identityReader: c.get(IDENTITY_READER),
        adminUserDirectory: c.get(ADMIN_USER_DIRECTORY),
        jobQueue: c.get(JOB_QUEUE),
        withdrawalScreener: optionalPort(c, WITHDRAWAL_SCREENER),
      }));

    ctx.provide(PLAYER_TAGS, (c) => playerTagsPort(tagService(c)));
    ctx.provide(PLAYER_SEGMENT_READER, (c) => new PlayerSegmentReaderService(c.get(DRIZZLE)));
    ctx.mcp.tool(segmentCountsTool, (c) => {
      const segments = { drizzle: c.get(DRIZZLE) };
      return (input) => countSegments(segments, input);
    });

    const requireEvaluation = (): TagEvaluationDeps => {
      if (!evalSvc) {
        throw new Error('tag evaluation service not constructed');
      }
      return evalSvc;
    };

    ctx.events.on('wallet.deposit.completed', (p) => onDepositCompleted(requireEvaluation(), p));
    ctx.events.on('wallet.withdrawal.completed', (p) =>
      onWithdrawalCompleted(requireEvaluation(), p),
    );
    ctx.events.on('wallet.withdrawal.requested', (p) =>
      onWithdrawalRequested(requireEvaluation(), p),
    );
    ctx.events.on('identity.user.login', (p) => onUserLogin(requireEvaluation(), p));
    ctx.events.on('identity.user.phone_login', (p) => onUserPhoneLogin(requireEvaluation(), p));
    ctx.events.on('compliance.kyc.submitted', (p) => onKycSubmitted(requireEvaluation(), p));
    ctx.events.on('compliance.kyc.updated', (p) => onKycStatusUpdated(requireEvaluation(), p));
    ctx.events.on('compliance.kyc.reverify_required', (p) =>
      onKycReverifyRequired(requireEvaluation(), p),
    );
    ctx.events.on('compliance.kyc.high_risk_signal_detected', (p) =>
      onKycHighRiskSignalDetected(requireEvaluation(), p),
    );
    ctx.events.on('compliance.aml.high_risk_detected', (p) =>
      onAmlHighRiskDetected(requireEvaluation(), p),
    );
    ctx.events.on('compliance.kyc.underage_detected', (p) =>
      onKycUnderageDetected(requireEvaluation(), p),
    );
    ctx.events.on('compliance.kyc.dob_mismatch_detected', (p) =>
      onKycDobMismatchDetected(requireEvaluation(), p),
    );
    ctx.events.on('rg.self_exclusion.activated', (p) =>
      onSelfExclusionActivated(requireEvaluation(), p),
    );
    ctx.events.on('rg.self_exclusion.lifted', (p) => onSelfExclusionLifted(requireEvaluation(), p));
    ctx.events.on('player.level.changed', (p) => onPlayerLevelChanged(requireEvaluation(), p));

    ctx.jobs.worker({
      queue: WITHDRAWAL_SCREENING_QUEUE,
      schema: WithdrawalScreeningJobSchema,
      options: { concurrency: WITHDRAWAL_SCREENING_CONCURRENCY },
      handler: ({ payload }) => screenRequestedWithdrawal(requireEvaluation(), payload),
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
        if (evalSvc) {
          await runDailyEvaluation(evalSvc);
        }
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
          preconditionOutcome(await assignmentRefusal(tags, playerId, tagKey)),
        execute: ({ playerId, tagKey, reason }, _proposalId, actor) =>
          assignForProposal(tags, { playerId, tagKey, reason, actor }),
      };
    });

    ctx.actions.register(sendToManualReviewAction, (c) => {
      const tags = tagService(c);
      return {
        precondition: async ({ playerId }) =>
          preconditionOutcome(
            manualReviewRefusal(await assignmentRefusal(tags, playerId, 'withdrawal_review')),
          ),
        execute: ({ playerId, reason }, _proposalId, actor) =>
          assignForProposal(tags, { playerId, tagKey: 'withdrawal_review', reason, actor }),
      };
    });
  },
} as const satisfies Plugin<CoreTokenCatalog>;
