import { createToken, type Token } from './token.js';
import type { User } from '../schemas/identity.js';
import type { ProfileUpdateChanges, ProfileUpdateDecision } from '../schemas/profile-update.js';

export type ProfileUpdatePolicy = {
  checkUpdate(
    tx: unknown,
    input: { userId: User['id']; changes: Readonly<ProfileUpdateChanges> },
  ): Promise<ProfileUpdateDecision>;
};

export const PROFILE_UPDATE_POLICY: Token<ProfileUpdatePolicy> =
  createToken<ProfileUpdatePolicy>('PROFILE_UPDATE_POLICY');
