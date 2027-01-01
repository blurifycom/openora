import { ORPCError } from '@orpc/client';
import { describe, expect, it } from 'vitest';
import {
  encodeErrorBody,
  errorStatusOf,
  wireErrorBody,
  wireErrorResponse,
} from '../wire-error-response.js';

describe('errorStatusOf', () => {
  it.each([
    ['BAD_REQUEST', 400],
    ['UNAUTHORIZED', 401],
    ['FORBIDDEN', 403],
    ['NOT_FOUND', 404],
    ['CONFLICT', 409],
    ['TOO_MANY_REQUESTS', 429],
    ['INTERNAL_SERVER_ERROR', 500],
    ['SERVICE_UNAVAILABLE', 503],
    ['AN_OVERLAY_CODE', 400],
    ['toString', 400],
  ])('answers %s with %i', (code, status) => {
    expect(errorStatusOf(new ORPCError(code))).toBe(status);
  });

  it.each([400, 418, 502, 599])('keeps the status %i of a wire error response', (status) => {
    expect(errorStatusOf(wireErrorResponse(status, {}))).toBe(status);
  });
});

describe('wireErrorResponse', () => {
  it.each([200, 399, 600, 400.5, Number.NaN])('refuses the status %d', (status) => {
    expect(() => wireErrorResponse(status, {})).toThrow(RangeError);
  });
});

describe('encodeErrorBody', () => {
  it('keeps the status in the body of an ordinary error', () => {
    const error = new ORPCError('CONFLICT', { message: 'taken', data: { reason: 'username' } });
    expect(encodeErrorBody(error)).toMatchObject({
      code: 'CONFLICT',
      status: 409,
      message: 'taken',
      data: { reason: 'username' },
    });
  });

  it('sends the vendor body untouched', () => {
    const body = { errorCode: 7 };
    expect(encodeErrorBody(wireErrorResponse(422, body))).toBe(body);
  });

  it('ignores a body smuggled through a plain error', () => {
    expect(wireErrorBody(new ORPCError('CONFLICT', { data: { body: 1 } }))).toBeNull();
  });
});
