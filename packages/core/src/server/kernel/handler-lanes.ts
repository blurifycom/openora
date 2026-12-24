import type { BrokerHandler, EventEnvelope } from '@openora/core/contracts';

type Lane = { orderBy: string | undefined; tails: Map<string, Promise<void>> };

type Delivery = { failures: unknown[]; abandoned: boolean };

const SHARED_KEY = '';

function orderingKeyOf({ payload }: EventEnvelope, orderBy: string | undefined): string {
  if (orderBy === undefined || typeof payload !== 'object' || payload === null) {
    return SHARED_KEY;
  }
  const value: unknown = Reflect.get(payload, orderBy);
  return typeof value === 'string' ? value : SHARED_KEY;
}

export class HandlerLanes {
  private readonly lanes = new Map<BrokerHandler, Lane>();
  private stopped = false;

  get isStopped(): boolean {
    return this.stopped;
  }

  get isEmpty(): boolean {
    return this.lanes.size === 0;
  }

  add(handler: BrokerHandler, orderBy: string | undefined): void {
    if (!this.lanes.has(handler)) {
      this.lanes.set(handler, { orderBy, tails: new Map() });
    }
  }

  remove(handler: BrokerHandler): boolean {
    return this.lanes.delete(handler);
  }

  stop(): void {
    this.stopped = true;
  }

  async deliver(envelope: EventEnvelope): Promise<Delivery> {
    const runs = await Promise.allSettled(
      [...this.lanes].map(([handler, lane]) => this.takeTurn(handler, lane, envelope)),
    );
    return {
      failures: runs.flatMap((run) => (run.status === 'rejected' ? [run.reason] : [])),
      abandoned: runs.some((run) => run.status === 'fulfilled' && !run.value),
    };
  }

  private takeTurn(handler: BrokerHandler, lane: Lane, envelope: EventEnvelope): Promise<boolean> {
    const key = orderingKeyOf(envelope, lane.orderBy);
    const turn = (lane.tails.get(key) ?? Promise.resolve()).then(async () => {
      if (this.stopped) {
        return false;
      }
      if (this.lanes.get(handler) === lane) {
        await handler(envelope);
      }
      return true;
    });
    const tail = turn
      .then(
        () => undefined,
        () => undefined,
      )
      .then(() => {
        if (lane.tails.get(key) === tail) {
          lane.tails.delete(key);
        }
      });
    lane.tails.set(key, tail);
    return turn;
  }
}
