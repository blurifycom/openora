import {
  createCell,
  isSealedToken,
  type AnyToken,
  type TokenCatalog,
  type TokenValue,
} from '@openora/core/contracts';

export type Factory<T, C extends TokenCatalog> = (c: Container<C>) => T;

type Disposer = () => void | Promise<void>;

export type Container<C extends TokenCatalog> = {
  register<T extends C[keyof C]>(
    token: T,
    factory: (container: Container<C>) => TokenValue<T>,
  ): void;
  registerSealed<T extends C[keyof C]>(
    token: T,
    factory: (container: Container<C>) => TokenValue<T>,
  ): void;
  registerSealedUnsafe<T>(token: AnyToken<T>, factory: Factory<T, C>): void;
  registerUnsafe<T>(token: AnyToken<T>, factory: Factory<T, C>): void;
  closeSealedTokens(): void;
  has<T extends C[keyof C]>(token: T): boolean;
  boundTokens(): symbol[];
  get<T extends C[keyof C]>(token: T): TokenValue<T>;
  onDispose(fn: Disposer): void;
  dispose(): Promise<void>;
};

const tokenName = (token: symbol) => token.description ?? String(token);

function createSealedGuard() {
  const sealed = new Set<symbol>();
  const isClosed = createCell(false);
  return {
    seal: (token: symbol) => {
      sealed.add(token);
    },
    close: () => {
      isClosed.set(true);
    },
    assertBindable: (token: symbol) => {
      if (sealed.has(token) || (isClosed.get() && isSealedToken(token))) {
        throw new Error(
          `[container] Token "${tokenName(token)}" is sealed: it is bound once and never rebound.`,
        );
      }
    },
  };
}

function createResolver(factoryOf: (token: symbol) => (() => unknown) | undefined) {
  const instances = new Map<symbol, unknown>();
  const resolving = new Set<symbol>();
  return {
    forget: (token: symbol) => {
      instances.delete(token);
    },
    resolve: (token: symbol): unknown => {
      if (instances.has(token)) {
        return instances.get(token);
      }
      const make = factoryOf(token);
      if (!make) {
        throw new Error(`No provider registered for token "${tokenName(token)}"`);
      }
      if (resolving.has(token)) {
        throw new Error(`Circular dependency resolving token "${tokenName(token)}"`);
      }
      resolving.add(token);
      try {
        const instance = make();
        instances.set(token, instance);
        return instance;
      } finally {
        resolving.delete(token);
      }
    },
  };
}

export function createContainer<C extends TokenCatalog>(): Container<C> {
  const factories = new Map<symbol, () => unknown>();
  const sealed = createSealedGuard();
  const resolver = createResolver((token) => factories.get(token));
  const disposers = createCell<readonly Disposer[]>([]);

  const registerUnsafe = <T>(token: AnyToken<T>, factory: Factory<T, C>) => {
    sealed.assertBindable(token);
    factories.set(token, () => factory(container));
    resolver.forget(token);
  };
  const registerSealedUnsafe = <T>(token: AnyToken<T>, factory: Factory<T, C>) => {
    registerUnsafe(token, factory);
    sealed.seal(token);
  };

  const container: Container<C> = {
    register: (token, factory) => registerUnsafe(token, factory),
    registerSealed: (token, factory) => registerSealedUnsafe(token, factory),
    registerUnsafe,
    registerSealedUnsafe,
    closeSealedTokens: sealed.close,
    has: (token) => factories.has(token),
    boundTokens: () => [...factories.keys()],
    get: <T extends C[keyof C]>(token: T) => resolver.resolve(token) as TokenValue<T>,
    onDispose: (fn) => {
      disposers.update((registered) => [...registered, fn]);
    },
    dispose: async () => {
      for (const fn of disposers.get().toReversed()) {
        await fn();
      }
    },
  };
  return container;
}
