import type { CoreTokenCatalog, Plugin } from '@openora/core/server';
import { WITHDRAWAL_SCREENER, type WithdrawalScreeningInput } from '@openora/core/contracts';
import { globalStore } from './global-store.js';

type ScreeningVerdict = 'clear' | 'review' | 'unavailable';
type ScreenerState = {
  calls: WithdrawalScreeningInput[];
  verdicts: Map<string, ScreeningVerdict>;
  holds: Map<string, Promise<void>>;
};

const SCREENER_STORE = Symbol.for('openora.testing.withdrawal-screener');
const isScreenerState = (value: unknown): value is ScreenerState =>
  typeof value === 'object' &&
  value !== null &&
  'calls' in value &&
  'verdicts' in value &&
  'holds' in value;
const state = globalStore(
  SCREENER_STORE,
  isScreenerState,
  (): ScreenerState => ({ calls: [], verdicts: new Map(), holds: new Map() }),
);

export const holdScreeningOf = (address: string) => {
  let release = (): void => undefined;
  state.holds.set(
    address,
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  return () => {
    state.holds.delete(address);
    release();
  };
};

export const screenAddressAs = (address: string, verdict: ScreeningVerdict) => {
  state.verdicts.set(address, verdict);
};

export const screeningsOf = (transactionId: string) =>
  state.calls.filter((call) => call.transactionId === transactionId);

export default {
  id: 'testing-withdrawal-screener',
  dependsOn: ['tag'],
  register(ctx) {
    ctx.provide(WITHDRAWAL_SCREENER, () => ({
      async screen(input) {
        state.calls.push(input);
        await state.holds.get(input.destinationAddress ?? '');
        const verdict = state.verdicts.get(input.destinationAddress ?? '') ?? 'clear';
        if (verdict === 'unavailable') {
          throw new Error('screening provider unavailable');
        }
        return { reviewRequired: verdict === 'review' };
      },
    }));
  },
} satisfies Plugin<CoreTokenCatalog>;
