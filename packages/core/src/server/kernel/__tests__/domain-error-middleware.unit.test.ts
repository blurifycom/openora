import { oc } from '@orpc/contract';
import { call, ORPCError } from '@orpc/server';
import * as z from 'zod';
import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  alreadyInUseError,
  createDomainError,
  implementContract,
  makeConflictError,
  makeNotFoundError,
  makeOwnershipError,
  mapErrors,
  type OssContext,
} from '../index.js';

const contract = {
  run: oc.input(z.object({ id: z.string() })).output(z.object({ id: z.string() })),
};

const context: OssContext = {
  request: { headers: {} },
  clientMeta: { ip: null, userAgent: null },
};

const runWith = (fn: () => Promise<{ id: string }>) => {
  const os = implementContract(contract);
  const router = os.router({ run: os.run.handler(fn) });
  return call(router.run, { id: 'a' }, { context });
};

const thrownBy = (fn: () => Promise<unknown>) =>
  fn().then(
    () => {
      throw new Error('expected a rejection');
    },
    (err: unknown) => err,
  );

const thrownThroughRouter = (error: Error) =>
  thrownBy(() =>
    runWith(async () => {
      throw error;
    }),
  );

const CodedError = createDomainError<[id: string]>(
  { name: 'CodedError', code: 'CONFLICT' },
  (id) => `taken: ${id}`,
  { reason: 'taken' },
);

describe('implementContract', () => {
  it('keeps the input, context and output inference of implement', async () => {
    const os = implementContract(contract);
    const router = os.router({
      run: os.run.handler(({ input, context: handlerContext }) => {
        expectTypeOf(input).toEqualTypeOf<{ id: string }>();
        expectTypeOf(handlerContext.request).toEqualTypeOf<OssContext['request']>();
        return { id: input.id };
      }),
    });

    await expect(call(router.run, { id: 'a' }, { context })).resolves.toEqual({ id: 'a' });
  });

  it('answers a coded error with the ORPCError mapErrors builds for the same class', async () => {
    const viaMiddleware = await thrownThroughRouter(new CodedError('a'));
    const viaMap = await thrownBy(() =>
      mapErrors({ CONFLICT: CodedError }, async () => {
        throw new CodedError('a');
      }),
    );

    expect(viaMiddleware).toBeInstanceOf(ORPCError);
    expect((viaMiddleware as ORPCError<string, unknown>).toJSON()).toEqual(
      (viaMap as ORPCError<string, unknown>).toJSON(),
    );
    expect(viaMiddleware).toMatchObject({
      code: 'CONFLICT',
      status: 409,
      message: 'taken: a',
      data: { reason: 'taken' },
    });
  });

  it('builds the error data from the constructor arguments', async () => {
    const RangeTakenError = createDomainError<[from: number], { from: number }>(
      { name: 'RangeTakenError', code: 'CONFLICT' },
      (from) => `taken from ${from}`,
      (from) => ({ from }),
    );

    await expect(thrownThroughRouter(new RangeTakenError(3))).resolves.toMatchObject({
      code: 'CONFLICT',
      data: { from: 3 },
    });
  });

  it.each([
    ['a domain error without a code', new (createDomainError('PlainError', () => 'plain'))()],
    [
      'a driver error whose own code is a string',
      Object.assign(new Error('pg'), { code: '23505' }),
    ],
    [
      'an error whose own code reads like an oRPC code',
      Object.assign(new Error('app'), { code: 'CONFLICT' }),
    ],
    ['an ORPCError', new ORPCError('FORBIDDEN', { data: { reason: 'permission_denied' } })],
  ])('rethrows %s untouched', async (_name, error) => {
    expect(await thrownThroughRouter(error)).toBe(error);
  });

  it('lets an explicit map win over the code of the error', async () => {
    const thrown = await thrownBy(() =>
      runWith(() =>
        mapErrors({ NOT_FOUND: CodedError }, async () => {
          throw new CodedError('a');
        }),
      ),
    );

    expect(thrown).toMatchObject({ code: 'NOT_FOUND', data: { reason: 'taken' } });
  });

  it.each([
    [new (makeNotFoundError('Thing', 'NOT_FOUND'))('1'), 'NOT_FOUND', 'Thing not found: 1'],
    [new (makeOwnershipError('Thing', 'FORBIDDEN'))(), 'FORBIDDEN', 'You do not own this Thing'],
    [new (alreadyInUseError('Thing', 'CONFLICT'))(), 'CONFLICT', 'Thing is already in use'],
    [
      new (makeConflictError({ name: 'ThingBusyError', code: 'CONFLICT' }, 'Thing is busy'))(),
      'CONFLICT',
      'Thing is busy',
    ],
  ])('maps the factory error %s', async (error, code, message) => {
    expect(await thrownThroughRouter(error)).toMatchObject({ code, message });
  });

  it('does not show the code on the error itself', () => {
    const error = new CodedError('a');
    expect(error.name).toBe('CodedError');
    expect(Object.keys(error)).toEqual(['data', 'name']);
  });
});
