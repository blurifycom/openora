export type OrpcErrorCode =
  | 'BAD_REQUEST'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'UNPROCESSABLE_CONTENT'
  | 'INTERNAL_SERVER_ERROR'
  | 'SERVICE_UNAVAILABLE';

type DomainErrorId = string | { name: string; code: OrpcErrorCode };

const DOMAIN_ERROR_CODE = Symbol.for('openora.domain-error-code');

export function createDomainError<T extends unknown[]>(
  id: DomainErrorId,
  buildMessage: (...args: T) => string,
  data?: Record<string, string>,
): new (...args: T) => Error & { data?: Record<string, string> } {
  const { name, code } = typeof id === 'string' ? { name: id, code: undefined } : id;
  return class extends Error {
    data?: Record<string, string>;
    constructor(...args: T) {
      super(buildMessage(...args));
      this.name = name;
      this.data = data;
    }
    get [DOMAIN_ERROR_CODE]() {
      return code;
    }
  };
}

export function domainErrorCode(err: unknown): OrpcErrorCode | undefined {
  return err instanceof Error
    ? (err as Error & { [DOMAIN_ERROR_CODE]?: OrpcErrorCode })[DOMAIN_ERROR_CODE]
    : undefined;
}

const domainErrorId = (name: string, code?: OrpcErrorCode): DomainErrorId =>
  code ? { name, code } : name;

export const makeNotFoundError = (entity: string, code?: OrpcErrorCode) =>
  createDomainError<[id: string]>(
    domainErrorId(`${entity}NotFoundError`, code),
    (id) => `${entity} not found: ${id}`,
  );

export const makeOwnershipError = (entity: string, code?: OrpcErrorCode) =>
  createDomainError<[]>(
    domainErrorId(`${entity}OwnershipError`, code),
    () => `You do not own this ${entity}`,
  );

export const makeConflictError = (
  id: DomainErrorId,
  message: string,
  data?: Record<string, string>,
) => createDomainError<[]>(id, () => message, data);

export const alreadyInUseError = (entity: string, code?: OrpcErrorCode) =>
  createDomainError<[]>(
    domainErrorId(`${entity}AlreadyInUseError`, code),
    () => `${entity} is already in use`,
  );
