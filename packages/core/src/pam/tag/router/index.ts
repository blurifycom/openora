import { implement } from '@orpc/server';
import { mapErrors, requireAdmin, type AdminGuard, type OssContext } from '@openora/core/server';
import { tagContract } from '../contract/index.js';
import { TagNotFoundError } from '../service/shared/shared.errors.js';
import {
  TagAlreadyInUseError,
  TagAssignmentNotFoundError,
  TagRemovalReasonRequiredError,
} from '../service/assignment/assignment.errors.js';
import { TagKeyConflictError, TagInUseError } from '../service/definition/definition.errors.js';
import { createTag, deleteTag, listAssignableTags } from '../service/definition/create-tag.js';
import { listPlayerTags } from '../service/assignment/list-player-tags.js';
import { assignPlayerTag } from '../service/assignment/assign-player-tag.js';
import { removePlayerTag } from '../service/assignment/remove-player-tag.js';
import { type TagDeps, type TagRuleDeps } from '../service/shared/deps.js';
import { TagRuleNotFoundError } from '../service/rule/rule.errors.js';
import { listTagRules, upsertTagRule } from '../service/rule/upsert-tag-rule.js';

export function createTagRouter(tag: TagDeps, rule: TagRuleDeps, adminGuard: AdminGuard) {
  const os = implement(tagContract).$context<OssContext>();

  return os.router({
    createTag: os.createTag
      .use(requireAdmin(adminGuard, 'tag', 'create'))
      .handler(async ({ context, input }) => {
        const caller = context.admin;
        return mapErrors({ CONFLICT: TagKeyConflictError }, () =>
          createTag(tag, input, caller.userId),
        );
      }),

    deleteTag: os.deleteTag
      .use(requireAdmin(adminGuard, 'tag', 'delete'))
      .handler(async ({ context, input }) => {
        const caller = context.admin;
        return mapErrors({ NOT_FOUND: TagNotFoundError, CONFLICT: TagInUseError }, () =>
          deleteTag(tag, input, caller.userId),
        );
      }),

    listPlayerTags: os.listPlayerTags
      .use(requireAdmin(adminGuard, 'tag', 'view'))
      .handler(async ({ input }) => {
        return listPlayerTags(tag, {
          playerId: input.playerId,
          includeRemoved: input.includeRemoved ?? false,
          page: input.page,
          limit: input.limit,
          sortBy: input.sortBy,
          sortOrder: input.sortOrder,
        });
      }),

    assignPlayerTag: os.assignPlayerTag
      .use(requireAdmin(adminGuard, 'tag', 'create'))
      .handler(async ({ context, input }) => {
        const caller = context.admin;
        return mapErrors({ NOT_FOUND: TagNotFoundError, CONFLICT: TagAlreadyInUseError }, () =>
          assignPlayerTag(tag, { ...input, assignActorUserId: caller.userId }, context.clientMeta),
        );
      }),

    removePlayerTag: os.removePlayerTag
      .use(requireAdmin(adminGuard, 'tag', 'delete'))
      .handler(async ({ context, input }) => {
        const caller = context.admin;
        return mapErrors(
          {
            BAD_REQUEST: TagRemovalReasonRequiredError,
            NOT_FOUND: [TagNotFoundError, TagAssignmentNotFoundError],
          },
          () =>
            removePlayerTag(
              tag,
              { ...input, removalActorUserId: caller.userId },
              context.clientMeta,
            ),
        );
      }),

    listAssignableTags: os.listAssignableTags
      .use(requireAdmin(adminGuard, 'tag', 'view'))
      .handler(async ({ input }) => {
        return listAssignableTags(tag, input.playerId);
      }),

    listTagRules: os.listTagRules
      .use(requireAdmin(adminGuard, 'tag-rule', 'view'))
      .handler(async () => {
        return listTagRules(rule);
      }),

    upsertTagRule: os.upsertTagRule
      .use(requireAdmin(adminGuard, 'tag-rule', 'update'))
      .handler(async ({ context, input }) => {
        const { userId, ip, userAgent } = context.admin;
        return mapErrors({ NOT_FOUND: TagRuleNotFoundError }, () =>
          upsertTagRule(rule, input, userId, { ip, userAgent }),
        );
      }),
  });
}
