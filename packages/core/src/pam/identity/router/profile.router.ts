import { mapErrors } from '@openora/core/server';
import { AvatarRefusedError } from '@openora/core/contracts';
import { AvatarHostNotAllowedError } from '../service/profile/profile.errors.js';
import { getMe } from '../service/profile/get-me.js';
import { updateProfile } from '../service/profile/update-profile.js';
import { UnsupportedLanguageError } from '../../shared/language.js';
import { type IdentityOs, type IdentityRouterDeps } from './shared.js';

export function profileRouter(os: IdentityOs, { identity }: IdentityRouterDeps) {
  return {
    me: os.me.handler(({ input, context }) => {
      context.resHeaders.set('Cache-Control', 'no-store, no-cache, must-revalidate');
      context.resHeaders.set('Pragma', 'no-cache');
      context.resHeaders.set('Expires', '0');
      return getMe(identity, context.request.headers, input?.audience ?? 'player');
    }),

    updateProfile: os.updateProfile.handler(({ input, context }) =>
      mapErrors(
        { BAD_REQUEST: [UnsupportedLanguageError, AvatarHostNotAllowedError, AvatarRefusedError] },
        () => updateProfile(identity, input, context.request.headers),
      ),
    ),
  };
}
