import { implement } from '@orpc/server';
import { type AdminGuard, mapErrors, type OssContext } from '@openora/core/server';
import { bonusContract } from '../contract/index.js';
import {
  DefaultWeightProfileArchiveError,
  WagerWeightProfileNameTakenError,
  WeightProfileArchivedError,
  WeightProfileInUseError,
  WeightProfileNotFoundError,
  type WeightService,
} from '../service/weight.service.js';

export function createWeightProfileRouter({
  weights,
  adminGuard,
}: {
  weights: WeightService;
  adminGuard: AdminGuard;
}) {
  const os = implement(bonusContract).$context<OssContext>();

  return os.admin.weights.router({
    list: os.admin.weights.list.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'bonus', 'view');
      return weights.list(input);
    }),

    create: os.admin.weights.create.handler(async ({ input, context }) => {
      const { userId } = await adminGuard.assert(context, 'bonus', 'create');
      return mapErrors({ CONFLICT: WagerWeightProfileNameTakenError }, () =>
        weights.create(userId, input),
      );
    }),

    set: os.admin.weights.set.handler(async ({ input, context }) => {
      const { userId } = await adminGuard.assert(context, 'bonus', 'update');
      return mapErrors(
        { NOT_FOUND: WeightProfileNotFoundError, CONFLICT: WeightProfileArchivedError },
        () => weights.set(userId, input),
      );
    }),

    archive: os.admin.weights.archive.handler(async ({ input, context }) => {
      const { userId } = await adminGuard.assert(context, 'bonus', 'update');
      return mapErrors(
        {
          NOT_FOUND: WeightProfileNotFoundError,
          CONFLICT: [DefaultWeightProfileArchiveError, WeightProfileInUseError],
        },
        () => weights.archive(userId, input.id),
      );
    }),

    restore: os.admin.weights.restore.handler(async ({ input, context }) => {
      const { userId } = await adminGuard.assert(context, 'bonus', 'update');
      return mapErrors({ NOT_FOUND: WeightProfileNotFoundError }, () =>
        weights.restore(userId, input.id),
      );
    }),
  });
}
