import { DatabaseError } from 'pg';
import { ConflictError, ValidationError } from './errors.classes.js';
import { AppError } from './errors.base.js';

function databaseErrorOf(err: unknown, seen = new Set<unknown>()): DatabaseError | undefined {
  if (!(err instanceof Error) || seen.has(err)) {
    return undefined;
  }
  return err instanceof DatabaseError ? err : databaseErrorOf(err.cause, seen.add(err));
}

export function mapDbError(err: unknown): never {
  const dbError = databaseErrorOf(err);
  if (dbError) {
    switch (dbError.code) {
      case '23505':
        throw new ConflictError('Resource already exists');

      case '23503':
        throw new ValidationError('Referenced resource does not exist');

      case '23502':
        throw new ValidationError('Missing required field');

      case '23514':
        throw new ValidationError('Invalid value');

      default:
        throw new AppError('Database error', 'DB_ERROR', {
          code: dbError.code,
        });
    }
  }
  throw err;
}
