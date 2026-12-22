import { requireAdmin, type AdminGuard } from '@openora/core/server';
import { listSportsbookFindings } from '../service/finding/list-sportsbook-findings.js';
import { resolveSportsbookFinding } from '../service/finding/resolve-sportsbook-finding.js';
import { type SportsbookOs, type SportsbookRouterDeps } from './shared.js';

export function findingRouter(
  os: SportsbookOs,
  { findings }: SportsbookRouterDeps,
  adminGuard: AdminGuard,
) {
  const canView = requireAdmin(adminGuard, 'sportsbook', 'view');
  const canConfigure = requireAdmin(adminGuard, 'sportsbook', 'configure');

  return {
    listFindings: os.listFindings
      .use(canView)
      .handler(({ input }) => listSportsbookFindings(findings, input)),

    resolveFinding: os.resolveFinding.use(canConfigure).handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'transaction', 'refund');
      return resolveSportsbookFinding(findings, input.id, input.note, context.admin);
    }),
  };
}
