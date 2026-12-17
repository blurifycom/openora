import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  bootE2e,
  closeE2e,
  readJson,
  registerEligiblePlayer,
  type E2e,
  type TestClient,
} from '../index.js';

let e2e: E2e;

beforeAll(async () => {
  e2e = await bootE2e();
}, 120_000);

afterAll(() => closeE2e(e2e));

async function friendIds(client: TestClient): Promise<string[]> {
  const page = await readJson(await client.get('/social/friends'));
  return page.items.map((entry: { userId: string }) => entry.userId);
}

async function roomContents(client: TestClient, roomId: string): Promise<string[]> {
  const rows = await readJson(await client.get(`/chat/rooms/${roomId}/messages`));
  return rows.map((row: { content: string }) => row.content);
}

describe('friends, blocks and ignores between players', () => {
  it('makes two players friends once the target accepts the request', async () => {
    const requester = await registerEligiblePlayer(e2e, 'friend-requester');
    const target = await registerEligiblePlayer(e2e, 'friend-target');

    const request = await requester.client.post('/social/friend-requests', {
      targetUserId: target.userId,
    });
    expect(request.status).toBe(200);
    const friendship = await readJson(request);
    expect(friendship).toMatchObject({
      requesterId: requester.userId,
      addresseeId: target.userId,
    });

    const incoming = await readJson(
      await target.client.get('/social/friend-requests?direction=incoming'),
    );
    expect(incoming.items).toEqual([
      expect.objectContaining({ friendshipId: friendship.id, userId: requester.userId }),
    ]);
    expect(
      (await target.client.post(`/social/friend-requests/${friendship.id}/accept`)).status,
    ).toBe(200);

    expect(await friendIds(target.client)).toEqual([requester.userId]);
    expect(await friendIds(requester.client)).toEqual([target.userId]);
    expect(
      await readJson(await target.client.get('/social/friend-requests?direction=incoming')),
    ).toMatchObject({ items: [] });
  });

  it('refuses a friend request from a player the target has blocked', async () => {
    const target = await registerEligiblePlayer(e2e, 'block-target');
    const blocked = await registerEligiblePlayer(e2e, 'block-blocked');

    const block = await target.client.post('/chat/blocks', { blockedId: blocked.userId });
    expect(block.status).toBe(200);

    const refused = await blocked.client.post('/social/friend-requests', {
      targetUserId: target.userId,
    });
    expect(refused.status).toBe(409);
    expect(await readJson(refused)).toMatchObject({ code: 'CONFLICT' });
    expect(await friendIds(target.client)).toEqual([]);
    expect(
      await readJson(await target.client.get('/social/friend-requests?direction=incoming')),
    ).toMatchObject({ items: [] });
  });

  it('hides the messages of an ignored player from the ignorer only', async () => {
    const owner = await registerEligiblePlayer(e2e, 'ignore-owner');
    const ignorer = await registerEligiblePlayer(e2e, 'ignore-ignorer');
    const other = await registerEligiblePlayer(e2e, 'ignore-other');
    const room = await readJson(
      await owner.client.post('/chat/rooms/private', { name: `room ${randomUUID()}` }),
    );
    for (const member of [ignorer, other]) {
      const invite = await readJson(
        await owner.client.post(`/chat/rooms/${room.id}/invites`, { userId: member.userId }),
      );
      expect((await member.client.post(`/chat/invites/${invite.id}/accept`)).status).toBe(200);
    }

    expect((await ignorer.client.post('/chat/ignores', { ignoredId: other.userId })).status).toBe(
      200,
    );

    const hidden = `ignored-${randomUUID()}`;
    const marker = `marker-${randomUUID()}`;
    expect(
      (await other.client.post(`/chat/rooms/${room.id}/messages`, { content: hidden })).status,
    ).toBe(200);
    expect(await roomContents(other.client, room.id)).toContain(hidden);
    expect(await roomContents(ignorer.client, room.id)).not.toContain(hidden);

    expect(
      (await ignorer.client.post(`/chat/rooms/${room.id}/messages`, { content: marker })).status,
    ).toBe(200);
    expect(await roomContents(other.client, room.id)).toContain(marker);
    expect(await roomContents(ignorer.client, room.id)).toContain(marker);
  });
});
