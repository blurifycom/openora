import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { loadExtensions } from '@openora/core/server';
import { bootE2e, closeE2e, newPlayer, waitForEmail, type E2e } from '../index.js';
import { renderedWith, resetRenderContexts } from './support/test-render-context-plugin.js';
import {
  playEligibilityDown,
  playEligibilityUp,
} from './support/test-play-eligibility-down-plugin.js';

let e2e: E2e;

beforeAll(async () => {
  e2e = await bootE2e({
    plugins: [
      ...(await loadExtensions()),
      {
        id: 'testing-render-context',
        path: fileURLToPath(new URL('./support/test-render-context-plugin.ts', import.meta.url)),
      },
      {
        id: 'testing-play-eligibility-down',
        path: fileURLToPath(
          new URL('./support/test-play-eligibility-down-plugin.ts', import.meta.url),
        ),
      },
    ],
  });
});

afterEach(() => {
  playEligibilityUp();
  resetRenderContexts();
});

afterAll(async () => {
  await closeE2e(e2e);
});

describe('the play-restricted render context during a play eligibility outage', () => {
  it('renders a player mail as play-restricted and still sends it', async () => {
    const player = await newPlayer(e2e.app, 'render-outage');
    playEligibilityDown();
    const res = await e2e.app.app.request('/identity/password/forgot', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: player.email }),
    });
    expect(res.status).toBe(200);
    await waitForEmail(player.email, (mail) => mail.subject === 'Reset your password');
    expect(renderedWith('resetPasswordOtp').map(({ context }) => context)).toEqual([
      { playRestricted: true },
    ]);
  });

  it('renders an address mail with an owner as play-restricted during an outage', async () => {
    const player = await newPlayer(e2e.app, 'wt-outage-addr');
    playEligibilityDown();
    expect(
      (await player.client.post('/identity/security/anti-phishing-code', { code: 'Kp2-Falcon' }))
        .status,
    ).toBe(200);
    await waitForEmail(player.email, (m) => m.subject === 'Your anti-phishing code changed');
    expect(renderedWith('securityAntiPhishingCodeChanged').map((r) => r.context)).toEqual([
      { playRestricted: true },
    ]);
  });
});
