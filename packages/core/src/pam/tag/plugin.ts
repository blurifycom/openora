import {
  once,
  optionalPort,
  EVENT_BUS,
  DRIZZLE,
  ADMIN_GUARD,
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
  createCell,
  queue,
} from '@openora/core/contracts';
import { createPlayerSegmentReaderService } from './adapters/player-segment-reader.service.js';
import { countSegments } from './service/assignment/list-player-tags.js';
import { type TagDeps, type TagRuleDeps } from './service/shared/deps.js';
import {
  createTagEvaluationDeps,
  type TagEvaluationDeps,
} from './service/evaluation/tag-evaluation-deps.js';
import { playerTagsPort, registerTagActions } from './wiring/assignment.js';
import { registerTagEvaluation } from './wiring/evaluation.js';
import { createTagRouter } from './router/index.js';
import { segmentCountsTool } from './contract/agent-tools.js';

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
    const tagService = once(
      (c: TypedContainer<CoreTokenCatalog>): TagDeps => ({
        drizzle: c.get(DRIZZLE),
        event: c.get(EVENT_BUS),
        playEligibility: c.has(LEDGER_PLAY_ELIGIBILITY)
          ? c.get(LEDGER_PLAY_ELIGIBILITY)
          : c.get(PLAY_ELIGIBILITY),
        audit: c.get(AUDIT_WRITER),
      }),
    );

    const ruleService = once(
      (c: TypedContainer<CoreTokenCatalog>): TagRuleDeps => ({
        drizzle: c.get(DRIZZLE),
        events: c.get(EVENT_BUS),
      }),
    );

    const tagEvaluationService = once((c: TypedContainer<CoreTokenCatalog>) =>
      createTagEvaluationDeps({
        tag: tagService(c),
        rule: ruleService(c),
        walletReader: c.get(WALLET_READER),
        identityReader: c.get(IDENTITY_READER),
        adminUserDirectory: c.get(ADMIN_USER_DIRECTORY),
        jobQueue: c.get(JOB_QUEUE),
        withdrawalScreener: optionalPort(c, WITHDRAWAL_SCREENER),
      }),
    );

    ctx.provide(PLAYER_TAGS, (c) => playerTagsPort(tagService(c)));
    ctx.provide(PLAYER_SEGMENT_READER, (c) =>
      createPlayerSegmentReaderService({ drizzle: c.get(DRIZZLE) }),
    );
    ctx.mcp.tool(segmentCountsTool, (c) => {
      const segments = { drizzle: c.get(DRIZZLE) };
      return (input) => countSegments(segments, input);
    });

    const builtEvaluation = createCell<TagEvaluationDeps | null>(null);
    registerTagEvaluation(ctx, builtEvaluation.get);

    ctx.routers.add('tag', (c, options) => {
      const tagSvc = tagService(c);
      const ruleSvcForRouter = ruleService(c);
      builtEvaluation.set(tagEvaluationService(c));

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

    registerTagActions(ctx, tagService);
  },
} as const satisfies Plugin<CoreTokenCatalog>;
