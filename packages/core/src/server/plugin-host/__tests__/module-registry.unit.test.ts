import * as z from 'zod';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { queue, type DomainEventPayload } from '@openora/core/contracts';
import { createContainer } from '../../kernel/index.js';
import { createModuleRegistry } from '../module-registry.js';

const worker = (name: string) => ({
  queue: queue(name),
  schema: z.object({}),
  handler: async () => {},
});

describe('a required-only module', () => {
  it('withholds what it would consume and keeps the rest', () => {
    const reg = createModuleRegistry(createContainer());
    const consumed = () => {};
    reg.requireOnly('identity');

    reg.setOwner('identity');
    reg.events.on('wallet.deposit.completed', () => {});
    reg.triggers.listen(() => {});
    reg.jobs.worker(worker('identity-job'));
    reg.setOwner('chat');
    reg.events.on('wallet.deposit.completed', consumed);
    reg.jobs.worker(worker('chat-job'));
    reg.setOwner(null);

    expect(reg.events.getAll().get('wallet.deposit.completed')).toEqual([
      { handler: consumed, consumer: 'chat/wallet.deposit.completed' },
    ]);
    expect(reg.triggers.getAll()).toEqual([]);
    expect(reg.jobs.getAll().map((w) => w.queue)).toEqual(['chat-job']);
    expect(reg.withheld()).toEqual([
      { owner: 'identity', kind: 'event', name: 'wallet.deposit.completed' },
      { owner: 'identity', kind: 'trigger', name: 'agent triggers' },
      { owner: 'identity', kind: 'job', name: 'identity-job' },
    ]);
  });
});

describe('events.on', () => {
  it('types the payload of a known topic and leaves an unknown topic as unknown', () => {
    const reg = createModuleRegistry(createContainer());
    reg.events.on('wallet.deposit.completed', (payload) => {
      expectTypeOf(payload).toEqualTypeOf<DomainEventPayload<'wallet.deposit.completed'>>();
    });
    reg.events.on('overlay.custom.topic', (payload) => {
      expectTypeOf(payload).toBeUnknown();
    });
    for (const topic of ['rg.self_exclusion.activated', 'player.account.closed'] as const) {
      reg.events.on(topic, (payload) => {
        expectTypeOf(payload).toEqualTypeOf<
          DomainEventPayload<'rg.self_exclusion.activated' | 'player.account.closed'>
        >();
      });
    }

    expect([...reg.events.getAll().keys()]).toEqual([
      'wallet.deposit.completed',
      'overlay.custom.topic',
      'rg.self_exclusion.activated',
      'player.account.closed',
    ]);
  });
});
