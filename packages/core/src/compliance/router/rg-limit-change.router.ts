import { getUserId, mapErrors } from '@openora/core/server';
import { cancelPendingChange } from '../service/rg-limit-change/cancel-pending-change.js';
import { confirmPendingChange } from '../service/rg-limit-change/confirm-pending-change.js';
import { requestLimitRemoval } from '../service/rg-limit-change/request-limit-removal.js';
import {
  CooldownNotElapsedError,
  LimitChangeExpiredError,
  NoPendingLimitChangeError,
} from '../service/rg-limit-change/rg-limit-change.errors.js';
import { upsertMyLimit } from '../service/rg-limit-change/upsert-my-limit.js';
import {
  LimitOrderingViolationError,
  RgLimitCurrencyUnresolvedError,
  UnpriceableLimitCurrencyError,
} from '../service/rg-limit/rg-limit.errors.js';
import { LimitNotFoundError, LimitOwnershipError } from '../service/shared/shared.errors.js';
import { RG_SELF_PROTECTION, type ComplianceOs, type ComplianceRouterDeps } from './shared.js';

export function rgLimitChangeRouter(os: ComplianceOs, { rgSelfService }: ComplianceRouterDeps) {
  return {
    upsertLimit: os.upsertLimit.handler(({ input, context }) =>
      mapErrors(
        {
          BAD_REQUEST: UnpriceableLimitCurrencyError,
          CONFLICT: [LimitOrderingViolationError, RgLimitCurrencyUnresolvedError],
        },
        () =>
          upsertMyLimit(
            rgSelfService,
            getUserId(context, RG_SELF_PROTECTION),
            input,
            context.clientMeta,
          ),
      ),
    ),

    deleteLimit: os.deleteLimit.handler(({ input, context }) =>
      mapErrors({ NOT_FOUND: LimitNotFoundError, FORBIDDEN: LimitOwnershipError }, () =>
        requestLimitRemoval(rgSelfService, input.id, getUserId(context), context.clientMeta),
      ),
    ),

    confirmPendingLimitChange: os.confirmPendingLimitChange.handler(({ input, context }) =>
      mapErrors(
        {
          BAD_REQUEST: UnpriceableLimitCurrencyError,
          NOT_FOUND: [LimitNotFoundError, NoPendingLimitChangeError],
          FORBIDDEN: LimitOwnershipError,
          CONFLICT: [
            CooldownNotElapsedError,
            LimitChangeExpiredError,
            RgLimitCurrencyUnresolvedError,
          ],
        },
        () => confirmPendingChange(rgSelfService, input.id, getUserId(context), context.clientMeta),
      ),
    ),

    cancelPendingLimitChange: os.cancelPendingLimitChange.handler(({ input, context }) =>
      mapErrors({ NOT_FOUND: LimitNotFoundError, FORBIDDEN: LimitOwnershipError }, () =>
        cancelPendingChange(
          rgSelfService,
          input.id,
          getUserId(context, RG_SELF_PROTECTION),
          context.clientMeta,
        ),
      ),
    ),
  };
}
