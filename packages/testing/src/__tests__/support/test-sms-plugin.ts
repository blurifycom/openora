import type { CoreTokenCatalog, Plugin } from '@openora/core/server';
import { SMS_ADAPTER, type SmsAdapter } from '@openora/core/contracts';
import { globalStore } from './global-store.js';

type SmsState = {
  sent: Map<string, string[]>;
  attempts: Map<string, number>;
  down: Set<string>;
};

const SMS_STORE = Symbol.for('openora.testing.sms');
const isSmsState = (value: unknown): value is SmsState =>
  typeof value === 'object' && value !== null && 'sent' in value && 'down' in value;
const state = globalStore(
  SMS_STORE,
  isSmsState,
  (): SmsState => ({ sent: new Map(), attempts: new Map(), down: new Set() }),
);

export const smsProviderDown = (phone: string) => {
  state.down.add(phone);
};

export const smsProviderUp = (phone: string) => {
  state.down.delete(phone);
};

export const sentSmsCodes = (phone: string) => state.sent.get(phone) ?? [];

export const resetSms = () => {
  state.sent.clear();
  state.attempts.clear();
  state.down.clear();
};

export const smsAttempts = (phone: string) => state.attempts.get(phone) ?? 0;

export default {
  id: 'testing-sms',
  dependsOn: ['identity'],
  register(ctx) {
    ctx.provide(
      SMS_ADAPTER,
      () =>
        ({
          async sendOtp({ to, code }) {
            state.attempts.set(to, smsAttempts(to) + 1);
            if (state.down.has(to)) {
              throw new Error(`vendor rejected ${to}: invalid sender id`);
            }
            state.sent.set(to, [...sentSmsCodes(to), code]);
          },
        }) satisfies SmsAdapter,
    );
  },
} satisfies Plugin<CoreTokenCatalog>;
