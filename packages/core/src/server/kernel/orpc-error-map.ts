import { ORPCError, os } from '@orpc/server';
import { domainErrorCode, type OrpcErrorCode } from './domain-error.js';

type ErrorClass = new (...args: never[]) => Error;

function toOrpcError(code: OrpcErrorCode, err: unknown) {
  const data =
    err instanceof Error && 'data' in err ? (err as Error & { data?: unknown }).data : undefined;
  return new ORPCError(code, { message: (err as Error).message, data });
}

export async function mapErrors<T>(
  map: Partial<Record<OrpcErrorCode, ErrorClass | ErrorClass[]>>,
  fn: () => Promise<T>,
): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    for (const [code, classes] of Object.entries(map) as [
      OrpcErrorCode,
      ErrorClass | ErrorClass[],
    ][]) {
      const list = Array.isArray(classes) ? classes : [classes];
      if (list.some((C) => err instanceof C)) {
        throw toOrpcError(code, err);
      }
    }
    throw err;
  }
}

export const domainErrorMiddleware = os.middleware(async ({ next }) => {
  try {
    return await next();
  } catch (err) {
    const code = domainErrorCode(err);
    throw code ? toOrpcError(code, err) : err;
  }
});
