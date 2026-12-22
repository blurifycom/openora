import { type AdminGuard } from '@openora/core/server';
import { mapErrors } from '@openora/core/server';
import {
  SportsbookFindingNotFoundError,
  SportsbookFindingResolvedError,
} from '../service/finding/finding.errors.js';
import { listSportsbookFindings } from '../service/finding/list-sportsbook-findings.js';
import { resolveSportsbookFinding } from '../service/finding/resolve-sportsbook-finding.js';
import { type SportsbookOs, type SportsbookRouterDeps } from './shared.js';

export function findingRouter(
  os: SportsbookOs,
  { findings }: SportsbookRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    listFindings: os.listFindings.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'sportsbook', 'view');
      return listSportsbookFindings(findings, input);
    }),

    resolveFinding: os.resolveFinding.handler(async ({ input, context }) => {
      const actor = await adminGuard.assert(context, 'sportsbook', 'configure');
      await adminGuard.assert(context, 'transaction', 'refund');
      return mapErrors(
        { NOT_FOUND: SportsbookFindingNotFoundError, CONFLICT: SportsbookFindingResolvedError },
        () => resolveSportsbookFinding(findings, input.id, input.note, actor),
      );
    }),
  };
}
