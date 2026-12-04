import { createToken, type Token } from './token.js';
import type { Uuid } from '../schemas/common.js';

export type AvatarPolicy = {
  refusalReason(input: { userId: Uuid; image: string }): Promise<string | null>;
};

export const AVATAR_POLICY: Token<AvatarPolicy> = createToken<AvatarPolicy>('AVATAR_POLICY');

export class AvatarRefusedError extends Error {
  readonly data: { reason: string };

  constructor(reason: string) {
    super(`avatar refused: ${reason}`);
    this.name = 'AvatarRefusedError';
    this.data = { reason };
  }
}
