import { queue } from '@openora/core/contracts';
import { createLogger, type CoreTokenCatalog, type PluginContext } from '@openora/core/server';
import z from 'zod';
import {
  WITHDRAWAL_SCREENING_QUEUE,
  WithdrawalScreeningJobSchema,
  onWithdrawalCompleted,
  onWithdrawalRequested,
  screenRequestedWithdrawal,
} from '../service/evaluation/on-withdrawal-requested.js';
import { onDepositCompleted } from '../service/evaluation/on-deposit-completed.js';
import { onAuthenticatedLogin } from '../service/evaluation/on-authenticated-login.js';
import {
  onKycSubmitted,
  onKycStatusUpdated,
  onKycReverifyRequired,
} from '../service/evaluation/on-kyc-status-updated.js';
import {
  onKycHighRiskSignalDetected,
  onAmlHighRiskDetected,
  onKycUnderageDetected,
  onKycDobMismatchDetected,
  onSelfExclusionActivated,
  onSelfExclusionLifted,
  onPlayerLevelChanged,
} from '../service/evaluation/on-aml-high-risk-detected.js';
import { runDailyEvaluation } from '../service/evaluation/run-daily-evaluation.js';
import type { TagEvaluationDeps } from '../service/evaluation/tag-evaluation-deps.js';

const logger = createLogger('pam-tag');
const WITHDRAWAL_SCREENING_CONCURRENCY = 16;

export function registerTagEvaluation(
  ctx: PluginContext<CoreTokenCatalog>,
  evaluationOf: () => TagEvaluationDeps | null,
) {
  const requireEvaluation = (): TagEvaluationDeps => {
    const evalSvc = evaluationOf();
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
  ctx.events.on('identity.user.login', (p) => onAuthenticatedLogin(requireEvaluation(), p));
  ctx.events.on('identity.user.phone_login', (p) => onAuthenticatedLogin(requireEvaluation(), p));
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
      const evalSvc = evaluationOf();
      if (evalSvc) {
        await runDailyEvaluation(evalSvc);
      }
    },
  });
}
