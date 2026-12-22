import { implementerInternal } from '@orpc/server';
import type { AnyContractRouter } from '@orpc/contract';
import { domainErrorMiddleware } from './orpc-error-map.js';
import type { OssContext } from './router-utils.js';

export function implementContract<T extends AnyContractRouter>(contract: T) {
  return implementerInternal<T, OssContext & Record<never, never>, OssContext>(contract, {}, [
    domainErrorMiddleware,
  ]);
}
