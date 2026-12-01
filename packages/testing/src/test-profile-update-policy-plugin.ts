import type { CoreTokenCatalog, DrizzleTx, Plugin } from '@openora/core/server';
import {
  PROFILE_UPDATE_POLICY,
  type ProfileUpdateDecision,
  type ProfileUpdatePolicy,
} from '@openora/core/contracts';

type CheckInput = Parameters<ProfileUpdatePolicy['checkUpdate']>[1];

export const profileUpdatePolicyState = {
  decide: null as ((tx: DrizzleTx, input: CheckInput) => Promise<ProfileUpdateDecision>) | null,
  calls: [] as CheckInput[],
  reset() {
    profileUpdatePolicyState.decide = null;
    profileUpdatePolicyState.calls.length = 0;
  },
};

const state = profileUpdatePolicyState;

export default {
  id: 'testing-profile-update-policy',
  dependsOn: ['profile'],
  register(ctx) {
    ctx.provide(PROFILE_UPDATE_POLICY, () => ({
      checkUpdate: async (tx, input) => {
        state.calls.push(input);
        return state.decide ? state.decide(tx as DrizzleTx, input) : { allowed: true };
      },
    }));
  },
} satisfies Plugin<CoreTokenCatalog>;
