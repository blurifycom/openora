import type { Container, EventHandler } from '../kernel/index.js';
import {
  createCell,
  isSealedToken,
  type Cell,
  type ActionTypeContract,
  type McpToolContract,
  type SealedToken,
  type Token,
  type TokenCatalog,
  type TokenValue,
  type WorkerRegistration,
} from '@openora/core/contracts';
import type {
  ActionTypeFactory,
  ModuleRegistry,
  McpToolDefinition,
  McpToolFactory,
  RegisteredActionType,
  RegisteredMcpTool,
  RegisteredTriggerListener,
  RouterFactory,
  TriggerListener,
  TypedContainer,
  RegisteredEventHandler,
  EventSubscriptionOptions,
  ServiceView,
} from './define-plugin.js';
import { assertValidActionType, assertValidMcpTool } from '../mcp/contract-validation.js';

const UNKNOWN_OWNER = 'unknown';

export const MONOLITH_SERVICE: ServiceView = {
  name: null,
  serves: () => true,
};

type WithheldRegistration = {
  owner: string;
  kind: 'event' | 'trigger' | 'job';
  name: string;
};

export type HostModuleRegistry<C extends TokenCatalog> = ModuleRegistry<C> & {
  readonly service: ServiceView;
  setOwner(pluginId: string | null): void;
  requireOnly(pluginId: string): void;
  withheld(): readonly WithheldRegistration[];
  recordRegistration(pluginId: string): void;
  registrationOrder(): readonly string[];
  boundBy(pluginId: string): readonly symbol[];
};

const append = <T>(list: Cell<T[]>, item: T): void => {
  list.update((items) => [...items, item]);
};

function createOwnership() {
  const owner = createCell(UNKNOWN_OWNER);
  const requiredOnly = new Set<string>();
  const withheld = createCell<WithheldRegistration[]>([]);
  const isRequiredOnly = () => requiredOnly.has(owner.get());
  return {
    current: owner.get,
    isRequiredOnly,
    withheld: withheld.get,
    setOwner: (pluginId: string | null) => {
      owner.set(pluginId ?? UNKNOWN_OWNER);
    },
    requireOnly: (pluginId: string) => {
      requiredOnly.add(pluginId);
    },
    withholds: (kind: WithheldRegistration['kind'], name: string): boolean => {
      if (!isRequiredOnly()) {
        return false;
      }
      append(withheld, { owner: owner.get(), kind, name });
      return true;
    },
  };
}

type Ownership = ReturnType<typeof createOwnership>;

function createBindings<C extends TokenCatalog>(container: Container<C>, ownership: Ownership) {
  const sealedBound = new Set<symbol>();
  const bindings = new Map<string, readonly symbol[]>();
  const boundBy = (pluginId: string): readonly symbol[] => bindings.get(pluginId) ?? [];
  const recordBinding = (token: symbol) => {
    const owner = ownership.current();
    bindings.set(owner, [...boundBy(owner), token]);
  };

  const provide = <T extends Token<unknown>>(
    token: T,
    factory: (c: TypedContainer<C>) => TokenValue<T>,
  ): void => {
    if (isSealedToken(token)) {
      throw new Error(
        `[plugin-host] Refusing to bind a sealed token (${token.description ?? ''}). ` +
          `Sealed services back regulatory invariants (RG enforcement, KYC writes, ` +
          `AML/SAR, ledger writes, RNG, etc.) and may not be replaced by a plugin. ` +
          `Its owning module binds it via ctx.provideSealed() instead. ` +
          `See @openora/core/compliance for the canonical list.`,
      );
    }
    container.registerUnsafe(token, factory);
    recordBinding(token);
  };

  const provideSealed = <T extends SealedToken<unknown>>(
    token: T,
    factory: (c: TypedContainer<C>) => TokenValue<T>,
  ): void => {
    if (sealedBound.has(token)) {
      throw new Error(
        `[plugin-host] Sealed token (${token.description ?? '(unnamed)'}) is already bound. ` +
          `A sealed service may be bound exactly once, by its owning module, and never rebound.`,
      );
    }
    sealedBound.add(token);
    container.registerSealedUnsafe(token, factory);
    recordBinding(token);
  };

  return { provide, provideSealed, boundBy };
}

function createRouterRegistry<C extends TokenCatalog>(
  ownership: Ownership,
): ModuleRegistry<C>['routers'] {
  const routers = new Map<string, RouterFactory<C>>();
  const internalRouters = new Map<string, RouterFactory<C>>();
  const addTo =
    (registered: Map<string, RouterFactory<C>>) =>
    (namespace: string, factory: RouterFactory<C>): void => {
      if (registered.has(namespace)) {
        throw new Error(`Router namespace "${namespace}" is already registered`);
      }
      const unmounted: RouterFactory<C> = (c) => {
        factory(c, { mounted: false });
        return {};
      };
      registered.set(namespace, ownership.isRequiredOnly() ? unmounted : factory);
    };
  return {
    add: addTo(routers),
    addInternal: addTo(internalRouters),
    getAll: () => routers,
    getInternal: () => internalRouters,
  };
}

function createEventRegistry<C extends TokenCatalog>(
  ownership: Ownership,
): ModuleRegistry<C>['events'] {
  const registered = new Map<string, RegisteredEventHandler[]>();
  const consumerOrdinals = new Map<string, number>();
  return {
    on: (event: string, handler: EventHandler, options?: EventSubscriptionOptions) => {
      if (ownership.withholds('event', event)) {
        return;
      }
      const consumer = `${ownership.current()}/${event}`;
      const ordinal = consumerOrdinals.get(consumer) ?? 0;
      consumerOrdinals.set(consumer, ordinal + 1);
      registered.set(event, [
        ...(registered.get(event) ?? []),
        {
          handler,
          consumer: ordinal === 0 ? consumer : `${consumer}#${ordinal}`,
          ...(options?.consumerGroup ? { consumerGroup: options.consumerGroup } : {}),
        },
      ]);
    },
    getAll: () => registered,
  };
}

function createTriggerRegistry<C extends TokenCatalog>(
  ownership: Ownership,
): ModuleRegistry<C>['triggers'] {
  const listeners = createCell<RegisteredTriggerListener[]>([]);
  return {
    listen: (listener: TriggerListener) => {
      if (!ownership.withholds('trigger', 'agent triggers')) {
        append(listeners, { owner: ownership.current(), listener });
      }
    },
    getAll: listeners.get,
  };
}

function createJobRegistry<C extends TokenCatalog>(
  ownership: Ownership,
): ModuleRegistry<C>['jobs'] {
  const workers = createCell<WorkerRegistration<unknown>[]>([]);
  return {
    worker: <T>(registration: WorkerRegistration<T>) => {
      if (!ownership.withholds('job', registration.queue)) {
        append(workers, registration as WorkerRegistration<unknown>);
      }
    },
    getAll: workers.get,
  };
}

function createAgentRegistry<C extends TokenCatalog>(
  ownership: Ownership,
): Pick<ModuleRegistry<C>, 'mcp' | 'actions'> {
  const definitions = createCell<McpToolDefinition[]>([]);
  const tools = createCell<RegisteredMcpTool<C>[]>([]);
  const actions = createCell<RegisteredActionType<C>[]>([]);
  const registrations = () => ({ tools: tools.get(), actions: actions.get() });
  return {
    mcp: {
      tool: (...args: [McpToolDefinition] | [McpToolContract, McpToolFactory<C>]) => {
        if (args.length === 1) {
          append(definitions, args[0]);
          return;
        }
        const [contract, factory] = args;
        const registration = { contract, owner: ownership.current(), factory };
        assertValidMcpTool(registration, registrations());
        append(tools, registration);
      },
      getAll: definitions.get,
      getTools: tools.get,
    },
    actions: {
      register: (contract: ActionTypeContract, factory: ActionTypeFactory<C>) => {
        const registration = { contract, owner: ownership.current(), factory };
        assertValidActionType(registration, registrations());
        append(actions, registration);
      },
      getAll: actions.get,
    },
  };
}

export function createModuleRegistry<C extends TokenCatalog>(
  container: Container<C>,
  service: ServiceView = MONOLITH_SERVICE,
): HostModuleRegistry<C> {
  const ownership = createOwnership();
  const order = createCell<string[]>([]);
  return {
    service,
    setOwner: ownership.setOwner,
    requireOnly: ownership.requireOnly,
    withheld: ownership.withheld,
    recordRegistration: (pluginId) => append(order, pluginId),
    registrationOrder: order.get,
    ...createBindings(container, ownership),
    routers: createRouterRegistry(ownership),
    events: createEventRegistry(ownership),
    triggers: createTriggerRegistry(ownership),
    jobs: createJobRegistry(ownership),
    ...createAgentRegistry(ownership),
  };
}
