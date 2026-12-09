import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { loadExtensions } from '@openora/core/server';
import { bootE2e, closeE2e, newPlayer, waitForEmail, type E2e } from '../index.js';
import { renderedWith, resetRenderContexts } from './support/test-render-context-plugin.js';

let e2e: E2e;

beforeAll(async () => {
  e2e = await bootE2e({
    plugins: [
      ...(await loadExtensions()),
      {
        id: 'testing-render-context',
        path: fileURLToPath(new URL('./support/test-render-context-plugin.ts', import.meta.url)),
      },
    ],
  });
});

afterEach(() => {
  resetRenderContexts();
});

afterAll(async () => {
  await closeE2e(e2e);
});

async function resetMailContext(email: string) {
  const res = await e2e.app.app.request('/identity/password/forgot', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  expect(res.status).toBe(200);
  await waitForEmail(email, (mail) => mail.subject === 'Reset your password');
  return renderedWith('resetPasswordOtp')
    .filter(({ template }) => template.key === 'resetPasswordOtp' && template.data.email === email)
    .map(({ context }) => context);
}

describe('the play-restricted render context', () => {
  it('renders a mail to an eligible player as not play-restricted', async () => {
    const player = await newPlayer(e2e.app, 'render-eligible');
    expect(await resetMailContext(player.email)).toEqual([{ playRestricted: false }]);
  });

  it('renders a mail to a self-excluded player as play-restricted and still sends it', async () => {
    const player = await newPlayer(e2e.app, 'render-self-excluded');
    const excluded = await player.client.post('/compliance/rg/self-exclusion', {
      isPermanent: true,
      confirm: true,
    });
    expect(excluded.status).toBe(200);
    expect(await resetMailContext(player.email)).toEqual([{ playRestricted: true }]);
  });

  it('renders a mail to a cooling-off player as play-restricted and still sends it', async () => {
    const player = await newPlayer(e2e.app, 'render-cooling-off');
    const cooling = await player.client.post('/compliance/rg/cooling-off', { durationHours: 24 });
    expect(cooling.status).toBe(200);
    expect(await resetMailContext(player.email)).toEqual([{ playRestricted: true }]);
  });

  it('renders a mail sent to an address as not play-restricted', async () => {
    const player = await newPlayer(e2e.app, 'render-address');
    const set = await player.client.post('/identity/security/anti-phishing-code', {
      code: 'Kp2-Falcon',
    });
    expect(set.status).toBe(200);
    await waitForEmail(player.email, (mail) => mail.subject === 'Your anti-phishing code changed');
    expect(renderedWith('securityAntiPhishingCodeChanged').map(({ context }) => context)).toEqual([
      { playRestricted: false },
    ]);
  });
});
