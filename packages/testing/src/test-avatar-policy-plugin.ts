import type { CoreTokenCatalog, Plugin } from '@openora/core/server';
import { AVATAR_POLICY, type AvatarPolicy } from '@openora/core/contracts';

type RefusalInput = Parameters<AvatarPolicy['refusalReason']>[0];

export const avatarPolicyState = {
  decide: null as ((input: RefusalInput) => Promise<string | null>) | null,
  calls: [] as RefusalInput[],
  reset() {
    avatarPolicyState.decide = null;
    avatarPolicyState.calls.length = 0;
  },
};

const state = avatarPolicyState;

export default {
  id: 'testing-avatar-policy',
  dependsOn: ['identity'],
  register(ctx) {
    ctx.provide(AVATAR_POLICY, () => ({
      refusalReason: async (input) => {
        state.calls.push(input);
        return state.decide ? state.decide(input) : null;
      },
    }));
  },
} satisfies Plugin<CoreTokenCatalog>;
