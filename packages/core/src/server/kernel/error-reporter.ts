import { createCell, type ErrorContext } from '@openora/core/contracts';

export type ErrorReporter = (error: unknown, context?: ErrorContext) => void;

const reporter = createCell<ErrorReporter | undefined>(undefined);

export function setErrorReporter(next: ErrorReporter | undefined): void {
  reporter.set(next);
}

export function reportError(error: unknown, context?: ErrorContext): void {
  try {
    reporter.get()?.(error, context);
  } catch {
    return;
  }
}
