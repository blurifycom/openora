import { os } from '@orpc/server';
import type { OssContext } from '../kernel/index.js';
import type { AdminGuard } from './admin-guard.js';
import type { ActionOf, ResourceName } from './permissions.js';

export const requireAdmin = <R extends ResourceName>(
  adminGuard: AdminGuard,
  resource: R,
  action: ActionOf<R>,
) =>
  os
    .$context<OssContext>()
    .middleware(async ({ context, next }) =>
      next({ context: { admin: await adminGuard.assert(context, resource, action) } }),
    );
