import { type RouterContract } from '@orpc/contract';
import { populateRouterContractOpenAPIPaths } from '@orpc/openapi';
import { healthContract } from './health.js';

export type AnyContract = RouterContract;

export function composeContract<T extends Record<string, AnyContract>>(slices: T) {
  return populateRouterContractOpenAPIPaths({ health: healthContract, ...slices });
}

export {
  healthContract,
  READINESS_CHECK_NAMES,
  livenessSchema,
  readinessCheckSchema,
  readinessSchema,
  type Liveness,
  type Readiness,
} from './health.js';
