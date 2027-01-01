import { oc } from '@orpc/contract';
import '@orpc/openapi/extensions/route';
import { describe, expect, it, vi } from 'vitest';
import { createClient } from '../client.js';

describe('createClient', () => {
  it('tells a supplied fetch to leave redirects alone', async () => {
    const send = vi.fn<typeof globalThis.fetch>(async () => Response.json('pong'));
    const contract = { ping: oc.route({ method: 'GET', path: '/ping' }) };
    const client = createClient(contract, { baseUrl: 'http://api.test', fetch: send });

    await client.ping();

    expect(send).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ redirect: 'manual' }),
    );
  });
});
