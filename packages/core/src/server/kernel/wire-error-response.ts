import { COMMON_ERROR_STATUSES, ORPCError, type AnyORPCError } from '@orpc/client';

const WIRE_BODY = Symbol.for('openora.wireErrorResponse.body');
const MIN_ERROR_STATUS = 400;
const MAX_ERROR_STATUS = 599;
const UNLISTED_CODE_STATUS = 500;

export type WireErrorBody = Readonly<Record<string, unknown>> | readonly unknown[];
type WireErrorCode = `WIRE_ERROR_RESPONSE_${number}`;

const wireErrorCode = (status: number): WireErrorCode => `WIRE_ERROR_RESPONSE_${status}`;

export const ERROR_STATUSES: Readonly<Record<string, number>> = {
  ...COMMON_ERROR_STATUSES,
  ...Object.fromEntries(
    Array.from({ length: MAX_ERROR_STATUS - MIN_ERROR_STATUS + 1 }, (_, offset) => {
      const status = MIN_ERROR_STATUS + offset;
      return [wireErrorCode(status), status];
    }),
  ),
};

export function errorStatusOf(error: AnyORPCError): number {
  return Object.hasOwn(ERROR_STATUSES, error.code)
    ? ERROR_STATUSES[error.code]
    : UNLISTED_CODE_STATUS;
}

export function wireErrorResponse(
  status: number,
  body: WireErrorBody,
  options: { cause?: unknown } = {},
): ORPCError<WireErrorCode, unknown> {
  if (!Number.isInteger(status) || status < MIN_ERROR_STATUS || status > MAX_ERROR_STATUS) {
    throw new RangeError(`wireErrorResponse status must be 400-599, got ${status}`);
  }
  return Object.assign(
    new ORPCError(wireErrorCode(status), {
      message: `Wire error response ${status}`,
      cause: options.cause,
    }),
    { [WIRE_BODY]: body },
  );
}

export function wireErrorBody(error: unknown): WireErrorBody | null {
  if (!(error instanceof ORPCError) || !Object.hasOwn(error, WIRE_BODY)) {
    return null;
  }
  const body: WireErrorBody = Reflect.get(error, WIRE_BODY);
  return body;
}

const bodyWithStatus = (error: AnyORPCError) => ({
  ...error.toJSON(),
  status: errorStatusOf(error),
});

export function encodeErrorBody(error: AnyORPCError): unknown {
  return wireErrorBody(error) ?? bodyWithStatus(error);
}

export function unlistedCodeAsServerFault(error: unknown): unknown {
  return error instanceof ORPCError && !Object.hasOwn(ERROR_STATUSES, error.code)
    ? wireErrorResponse(UNLISTED_CODE_STATUS, bodyWithStatus(error), { cause: error })
    : error;
}
