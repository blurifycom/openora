import { describe, expect, it } from 'vitest';
import { auditRecordFor } from '../audit-record-for.js';

const recordFor = (topic: string, payload: Record<string, unknown>) =>
  auditRecordFor(topic, payload, undefined);

const none = { ip: null, userAgent: null, correlationId: null };
const ok = { ...none, result: 'success' };

describe('auditRecordFor defaults', () => {
  it('fills a row from the topic, the payload and the envelope', () => {
    const payload = { userId: 'u1', ip: '203.0.113.7', userAgent: 'agent' };

    expect(auditRecordFor('chat.user.mentioned', payload, { correlationId: 'c1' })).toStrictEqual({
      actorType: 'system',
      action: 'chat.user.mentioned',
      resourceType: 'chat',
      resourceId: null,
      after: payload,
      result: 'success',
      ip: '203.0.113.7',
      userAgent: 'agent',
      correlationId: 'c1',
    });
  });

  it('marks a failure topic', () => {
    expect(recordFor('identity.user.login.failed', {})).toStrictEqual({
      actorType: 'system',
      action: 'identity.user.login.failed',
      resourceType: 'identity',
      resourceId: null,
      after: {},
      ...none,
      result: 'failure',
    });
  });

  it.each([
    ['a payload already audited at source', 'chat.user.mentioned', { auditRecorded: true }],
    ['a topic nobody subscribed', 'unknown.topic', {}],
    ['a payload that is not an object', 'chat.user.mentioned', null],
  ])('writes nothing for %s', (_case, topic, payload) => {
    expect(auditRecordFor(topic, payload, undefined)).toBeNull();
  });
});

const withdrawal = { userId: 'u1', transactionId: 't1', amount: '5', currency: 'USD' };
const withdrawalAfter = { ...withdrawal, reason: null };
const invitation = { invitationId: 'i1', email: 'a@example.com', roleId: 'r1' };
const role = { roleId: 'r1', actorId: 'a1' };
const roleSubject = { actorType: 'admin', actorId: 'a1', resourceType: 'role' };
const session = { userId: 'u1', playerId: 'p1', sessionId: 's1' };
const room = { roomId: 'm1', actorId: 'a1' };
const invite = { inviteId: 'v1', roomId: 'm1', inviterId: 'p1', inviteeId: 'p2', playerId: null };
const schedule = {
  bannerScheduleId: 's1',
  bannerConfigurationId: 'b1',
  placement: 'home',
  startsAt: 'from',
  endsAt: 'to',
  actorId: 'a1',
};
const scheduleAfter = {
  bannerConfigurationId: 'b1',
  placement: 'home',
  startsAt: 'from',
  endsAt: 'to',
};

const cases: [string, Record<string, unknown>, Record<string, unknown>][] = [
  [
    'wallet.withdrawal.approved',
    { ...withdrawal, playerId: 'p1', adminId: 'a1' },
    {
      actorType: 'admin',
      actorId: 'a1',
      resourceType: 'player',
      resourceId: 'p1',
      after: withdrawalAfter,
    },
  ],
  [
    'wallet.withdrawal.completed',
    { ...withdrawal, playerId: null },
    {
      actorType: 'system',
      actorId: null,
      resourceType: 'withdrawal',
      resourceId: 't1',
      after: withdrawalAfter,
    },
  ],
  [
    'iam.invitation.created',
    { ...invitation, actorId: 'a1' },
    {
      actorType: 'admin',
      actorId: 'a1',
      resourceType: 'invitation',
      resourceId: 'i1',
      after: { email: 'a@example.com', roleId: 'r1' },
    },
  ],
  [
    'iam.invitation.accepted',
    { ...invitation, userId: 'u1' },
    {
      actorType: 'admin',
      actorId: 'u1',
      resourceType: 'invitation',
      resourceId: 'i1',
      after: { email: 'a@example.com', roleId: 'r1', userId: 'u1' },
    },
  ],
  [
    'iam.role.created',
    { ...role, name: 'support' },
    {
      actorType: 'admin',
      actorId: 'a1',
      resourceType: 'role',
      resourceId: 'r1',
      before: null,
      after: { name: 'support' },
    },
  ],
  [
    'iam.role.updated',
    { ...role, name: 'helpdesk', previousName: 'support' },
    { ...roleSubject, resourceId: 'r1', before: { name: 'support' }, after: { name: 'helpdesk' } },
  ],
  ['iam.role.updated', role, { ...roleSubject, resourceId: 'r1', before: null, after: null }],
  [
    'iam.role.deleted',
    { ...role, name: 'support' },
    { ...roleSubject, resourceId: 'r1', before: { name: 'support' }, after: null },
  ],
  ['iam.role.deleted', role, { ...roleSubject, resourceId: 'r1', before: null, after: null }],
  [
    'iam.role.permissions.changed',
    { ...role, before: [], after: [{ resource: 'wallet', level: 'read' }] },
    {
      actorType: 'admin',
      actorId: 'a1',
      resourceType: 'role',
      resourceId: 'r1',
      before: [],
      after: [{ resource: 'wallet', level: 'read' }],
    },
  ],
  [
    'iam.role.assigned',
    { ...role, userId: 'u1' },
    {
      actorType: 'admin',
      actorId: 'a1',
      resourceType: 'role',
      resourceId: 'r1',
      before: null,
      after: { userId: 'u1' },
    },
  ],
  [
    'identity.session.revoked',
    { ...session, actorId: 'u1' },
    {
      actorType: 'player',
      actorId: 'p1',
      resourceType: 'session',
      resourceId: 's1',
      after: { ...session, actorId: 'u1' },
    },
  ],
  [
    'identity.session.revoked',
    { ...session, actorId: 'a1' },
    {
      actorType: 'admin',
      actorId: 'a1',
      resourceType: 'session',
      resourceId: 's1',
      after: { ...session, actorId: 'a1' },
    },
  ],
  [
    'identity.sessions.revoked_all',
    { userId: 'u1', playerId: null },
    {
      actorType: 'system',
      actorId: null,
      resourceType: 'user',
      resourceId: 'u1',
      after: { userId: 'u1', playerId: null },
    },
  ],
  [
    'chat.private_room.created',
    { roomId: 'm1', playerId: 'p1' },
    {
      actorType: 'player',
      actorId: 'p1',
      resourceType: 'chat_room',
      resourceId: 'm1',
      after: { roomId: 'm1', playerId: 'p1' },
    },
  ],
  [
    'chat.private_room.deleted',
    { roomId: 'm1', playerId: 'p1', before: { name: 'n' }, after: { name: 'o' } },
    {
      actorType: 'player',
      actorId: 'p1',
      resourceType: 'chat_room',
      resourceId: 'm1',
      before: { name: 'n' },
      after: { name: 'o' },
    },
  ],
  [
    'chat.room.created',
    { ...room, name: 'n', slug: 's', category: null },
    {
      actorType: 'admin',
      actorId: 'a1',
      resourceType: 'chat_room',
      resourceId: 'm1',
      after: { name: 'n', slug: 's', category: null },
    },
  ],
  [
    'chat.room.updated',
    { ...room, before: { name: 'n' }, after: { name: 'o' } },
    {
      actorType: 'admin',
      actorId: 'a1',
      resourceType: 'chat_room',
      resourceId: 'm1',
      before: { name: 'n' },
      after: { name: 'o' },
    },
  ],
  [
    'chat.room.deleted',
    { ...room, before: { name: 'n' } },
    {
      actorType: 'admin',
      actorId: 'a1',
      resourceType: 'chat_room',
      resourceId: 'm1',
      before: { name: 'n' },
      after: { ...room, before: { name: 'n' } },
    },
  ],
  [
    'chat.room.invite.sent',
    invite,
    {
      actorType: 'player',
      actorId: 'p1',
      resourceType: 'chat_room_invite',
      resourceId: 'v1',
      after: { roomId: 'm1', inviteeId: 'p2', status: 'pending' },
    },
  ],
  [
    'chat.room.invite.withheld',
    invite,
    {
      actorType: 'player',
      actorId: 'p1',
      resourceType: 'chat_room_invite',
      resourceId: 'v1',
      after: { roomId: 'm1', inviteeId: 'p2', status: 'pending', withheld: true },
    },
  ],
  [
    'chat.room.invite.declined',
    invite,
    {
      actorType: 'player',
      actorId: 'p2',
      resourceType: 'chat_room_invite',
      resourceId: 'v1',
      after: { roomId: 'm1', inviterId: 'p1', status: 'declined' },
    },
  ],
  [
    'chat.room.ownership.transferred',
    { roomId: 'm1', previousOwnerId: 'p1', newOwnerId: 'p2', reason: 'left' },
    {
      actorType: 'system',
      resourceType: 'chat_room',
      resourceId: 'm1',
      after: { previousOwnerId: 'p1', newOwnerId: 'p2', reason: 'left' },
    },
  ],
  [
    'chat.room.scheduled_for_deletion',
    { roomId: 'm1', previousOwnerId: 'p1', memberIds: ['p2'], scheduledDeletionAt: 'at' },
    {
      actorType: 'system',
      resourceType: 'chat_room',
      resourceId: 'm1',
      after: { previousOwnerId: 'p1', scheduledDeletionAt: 'at', memberCount: 1 },
    },
  ],
  [
    'player.account.closed',
    { playerId: 'p1', actorId: 'a1' },
    {
      actorType: 'admin',
      actorId: 'a1',
      resourceType: 'player',
      resourceId: 'p1',
      after: { closed: true },
    },
  ],
  [
    'identity.user.deactivated',
    { userId: 'u1', actorId: 'a1' },
    {
      actorType: 'admin',
      actorId: 'a1',
      resourceType: 'user',
      resourceId: 'u1',
      before: { isActive: true },
      after: { isActive: false },
    },
  ],
  [
    'cms.banner.schedule.created',
    schedule,
    {
      actorType: 'admin',
      actorId: 'a1',
      resourceType: 'banner_schedule',
      resourceId: 's1',
      after: scheduleAfter,
    },
  ],
  [
    'cms.banner.schedule.updated',
    { ...schedule, before: { placement: 'old' } },
    {
      actorType: 'admin',
      actorId: 'a1',
      resourceType: 'banner_schedule',
      resourceId: 's1',
      before: { placement: 'old' },
      after: scheduleAfter,
    },
  ],
  [
    'cms.page.created',
    { pageId: 'g1', actorId: 'a1' },
    {
      actorType: 'admin',
      actorId: 'a1',
      resourceType: 'page',
      resourceId: 'g1',
      after: { pageId: 'g1', actorId: 'a1' },
    },
  ],
  [
    'cms.banner.configuration.unset_default',
    { placement: 'home', previousBannerConfigurationId: null, actorId: 'a1' },
    {
      actorType: 'admin',
      actorId: 'a1',
      resourceType: 'banner',
      resourceId: 'home',
      after: { placement: 'home', previousBannerConfigurationId: null, actorId: 'a1' },
    },
  ],
  [
    'cms.banner.slots.reordered',
    { bannerConfigurationId: 'b1', actorId: 'a1', changes: [] },
    {
      actorType: 'admin',
      actorId: 'a1',
      resourceType: 'banner',
      resourceId: 'b1',
      after: { changes: [] },
    },
  ],
  [
    'rg.limit.set',
    {
      playerId: 'p1',
      actorId: 'a1',
      initiatedBy: 'player',
      previousAmount: '10',
      previousMinutes: null,
    },
    {
      actorType: 'player',
      actorId: 'a1',
      resourceType: 'player',
      resourceId: 'p1',
      before: { amount: '10', minutes: null, currency: null },
      after: {
        playerId: 'p1',
        actorId: 'a1',
        initiatedBy: 'player',
        previousAmount: '10',
        previousMinutes: null,
      },
    },
  ],
  [
    'rg.cooling_off.lifted',
    { playerId: 'p1', actorId: 'a1' },
    {
      actorType: 'admin',
      actorId: 'a1',
      resourceType: 'player',
      resourceId: 'p1',
      before: { status: 'active' },
      after: { playerId: 'p1', actorId: 'a1' },
    },
  ],
];

describe('auditRecordFor topic tables', () => {
  it.each(cases)('maps %s', (topic, payload, expected) => {
    expect(recordFor(topic, payload)).toStrictEqual({
      action: topic,
      ...ok,
      ...expected,
    });
  });
});
