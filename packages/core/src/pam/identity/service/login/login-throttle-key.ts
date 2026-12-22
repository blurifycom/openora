import { ORPCError } from '@orpc/server';
import type { LoginInput } from '@openora/core/contracts';

export function makeLoginRateLimitKey(email: string): `login:${string}` {
  return `login:${email.toLowerCase()}`;
}

export function usernameLoginThrottleKey(username: string): string {
  return `username:${username.toLowerCase()}`;
}

export function loginThrottleKey({ email, username }: LoginInput): string {
  if (username !== undefined) {
    return usernameLoginThrottleKey(username);
  }
  if (email === undefined) {
    throw new ORPCError('BAD_REQUEST', { message: 'Provide either an email or a username.' });
  }
  return email.toLowerCase();
}
