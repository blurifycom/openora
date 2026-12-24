import type { Container } from '../kernel/index.js';
import type {
  ActionTypeContract,
  McpToolContract,
  SealedToken,
  Token,
  TokenCatalog,
  TokenValue,
  WorkerRegistration,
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
  EventHandler,
  RegisteredEventHandler,
  EventSubscriptionOptions,
  ServiceView,
} from './define-plugin.js';
import { isSealedToken } from '@openora/core/contracts';
import { assertValidActionType, assertValidMcpTool } from '../mcp/contract-validation.js';

const UNKNOWN_OWNER = 'unknown';

export const MONOLITH_SERVICE: ServiceView = {
  name: null,
  serves: () => true,
};

export type WithheldRegistration = {
  owner: string;
  kind: 'event' | 'trigger' | 'job';
  name: string;
};

export class ModuleRegistryImpl<C extends TokenCatalog> implements ModuleRegistry<C> {
  private _routers = new Map<string, RouterFactory<C>>();
  private _internalRouters = new Map<string, RouterFactory<C>>();
  private _events = new Map<string, RegisteredEventHandler[]>();
  private _consumerOrdinals = new Map<string, number>();
  private _triggerListeners: RegisteredTriggerListener[] = [];
  private _jobs: WorkerRegistration<unknown>[] = [];
  private _mcpTools: McpToolDefinition[] = [];
  private _tools: RegisteredMcpTool<C>[] = [];
  private _actions: RegisteredActionType<C>[] = [];
  private _sealedBound = new Set<symbol>();
  private _bindings = new Map<string, symbol[]>();
  private _owner = UNKNOWN_OWNER;
  private _requiredOnly = new Set<string>();
  private _withheld: WithheldRegistration[] = [];
  private _registrationOrder: string[] = [];

  constructor(
    private readonly container: Container<C>,
    readonly service: ServiceView = MONOLITH_SERVICE,
  ) {}

  requireOnly(pluginId: string): void {
    this._requiredOnly.add(pluginId);
  }

  withheld(): readonly WithheldRegistration[] {
    return this._withheld;
  }

  recordRegistration(pluginId: string): void {
    this._registrationOrder.push(pluginId);
  }

  registrationOrder(): readonly string[] {
    return this._registrationOrder;
  }

  private withholds(kind: WithheldRegistration['kind'], name: string): boolean {
    if (!this._requiredOnly.has(this._owner)) {
      return false;
    }
    this._withheld.push({ owner: this._owner, kind, name });
    return true;
  }

  private nextConsumer(name: string): string {
    const consumer = `${this._owner}/${name}`;
    const ordinal = this._consumerOrdinals.get(consumer) ?? 0;
    this._consumerOrdinals.set(consumer, ordinal + 1);
    return ordinal === 0 ? consumer : `${consumer}#${ordinal}`;
  }

  setOwner(pluginId: string | null): void {
    this._owner = pluginId ?? UNKNOWN_OWNER;
  }

  boundBy(pluginId: string): readonly symbol[] {
    return this._bindings.get(pluginId) ?? [];
  }

  private recordBinding(token: symbol): void {
    this._bindings.set(this._owner, [...this.boundBy(this._owner), token]);
  }

  provide = <T extends Token<unknown>>(
    token: T,
    factory: (container: TypedContainer<C>) => TokenValue<T>,
  ): void => {
    const desc = token.description ?? '';
    if (isSealedToken(token)) {
      throw new Error(
        `[plugin-host] Refusing to bind a sealed token (${desc}). ` +
          `Sealed services back regulatory invariants (RG enforcement, KYC writes, ` +
          `AML/SAR, ledger writes, RNG, etc.) and may not be replaced by a plugin. ` +
          `Its owning module binds it via ctx.provideSealed() instead. ` +
          `See @openora/core/compliance for the canonical list.`,
      );
    }
    this.container.registerUnsafe(token, factory);
    this.recordBinding(token);
  };

  provideSealed = <T extends SealedToken<unknown>>(
    token: T,
    factory: (container: TypedContainer<C>) => TokenValue<T>,
  ): void => {
    if (this._sealedBound.has(token)) {
      throw new Error(
        `[plugin-host] Sealed token (${token.description ?? '(unnamed)'}) is already bound. ` +
          `A sealed service may be bound exactly once, by its owning module, and never rebound.`,
      );
    }
    this._sealedBound.add(token);
    this.container.registerSealedUnsafe(token, factory);
    this.recordBinding(token);
  };

  routers = {
    add: (namespace: string, factory: RouterFactory<C>) => {
      this.addRouter(this._routers, namespace, factory);
    },
    addInternal: (namespace: string, factory: RouterFactory<C>) => {
      this.addRouter(this._internalRouters, namespace, factory);
    },
    getAll: () => this._routers,
    getInternal: () => this._internalRouters,
  };

  private addRouter(
    routers: Map<string, RouterFactory<C>>,
    namespace: string,
    factory: RouterFactory<C>,
  ): void {
    if (routers.has(namespace)) {
      throw new Error(`Router namespace "${namespace}" is already registered`);
    }
    routers.set(
      namespace,
      this._requiredOnly.has(this._owner)
        ? (c) => {
            factory(c, { mounted: false });
            return {};
          }
        : factory,
    );
  }

  events = {
    on: (event: string, handler: EventHandler, options?: EventSubscriptionOptions) => {
      if (this.withholds('event', event)) {
        return;
      }
      const handlers = this._events.get(event) ?? [];
      handlers.push({ ...options, handler, consumer: this.nextConsumer(event) });
      this._events.set(event, handlers);
    },
    getAll: () => this._events,
  };

  triggers = {
    listen: (listener: TriggerListener) => {
      if (this.withholds('trigger', 'agent triggers')) {
        return;
      }
      this._triggerListeners.push({
        owner: this._owner,
        consumer: this.nextConsumer('agent-trigger'),
        listener,
      });
    },
    getAll: () => this._triggerListeners,
  };

  jobs = {
    worker: <T>(registration: WorkerRegistration<T>) => {
      if (this.withholds('job', registration.queue)) {
        return;
      }
      this._jobs.push(registration as WorkerRegistration<unknown>);
    },
    getAll: () => this._jobs,
  };

  mcp: ModuleRegistry<C>['mcp'] = {
    tool: (...args: [McpToolDefinition] | [McpToolContract, McpToolFactory<C>]) => {
      if (args.length === 1) {
        this._mcpTools.push(args[0]);
        return;
      }
      const [contract, factory] = args;
      const registration = { contract, owner: this._owner, factory };
      assertValidMcpTool(registration, this.registrations());
      this._tools.push(registration);
    },
    getAll: () => this._mcpTools,
    getTools: () => this._tools,
  };

  actions: ModuleRegistry<C>['actions'] = {
    register: (contract: ActionTypeContract, factory: ActionTypeFactory<C>) => {
      const registration = { contract, owner: this._owner, factory };
      assertValidActionType(registration, this.registrations());
      this._actions.push(registration);
    },
    getAll: () => this._actions,
  };

  private registrations() {
    return { tools: this._tools, actions: this._actions };
  }
}
