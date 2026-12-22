import type { SmsAdapter } from '@openora/core/contracts';

async function sendOtp({ to, code }: { to: string; code: string }): Promise<void> {
  console.log(`[SMS OTP] ${to}: ${code}`); // oxlint-disable-line no-console
}

export function createMockSmsAdapter() {
  return {
    sendOtp,
  } satisfies SmsAdapter;
}

export type MockSmsAdapter = ReturnType<typeof createMockSmsAdapter>;
