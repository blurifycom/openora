import * as z from 'zod';
import { ORPCError } from '@orpc/server';

export const BetterAuthErrorBodySchema = z.object({
  message: z.string().optional(),
  code: z.string().optional(),
});

export async function ensureOk(res: globalThis.Response, opts?: { genericMessage?: string }) {
  if (res.ok) {
    return;
  }
  const code =
    res.status === 401 ? 'UNAUTHORIZED' : res.status === 403 ? 'FORBIDDEN' : 'BAD_REQUEST';
  if ((code === 'BAD_REQUEST' || code === 'FORBIDDEN') && opts?.genericMessage) {
    throw new ORPCError(code === 'FORBIDDEN' ? 'BAD_REQUEST' : code, {
      message: opts.genericMessage,
    });
  }
  let message = `Request failed (${res.status})`;
  let betterAuthCode: string | undefined;
  const body = BetterAuthErrorBodySchema.safeParse(await res.json().catch(() => null));
  if (body.success) {
    if (body.data.message) {
      message = body.data.message;
    }
    if (body.data.code) {
      betterAuthCode = body.data.code;
    }
  }
  throw new ORPCError(code, {
    message,
    ...(betterAuthCode ? { data: { code: betterAuthCode } } : {}),
  });
}
