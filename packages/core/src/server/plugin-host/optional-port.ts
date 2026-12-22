import type { TokenCatalog, TokenValue } from '@openora/core/contracts';
import type { TypedContainer } from './define-plugin.js';

export function optionalPort<C extends TokenCatalog, T extends C[keyof C]>(
  c: TypedContainer<C>,
  token: T,
): TokenValue<T> | undefined {
  return c.has(token) ? c.get(token) : undefined;
}
