import { createCell } from '@openora/core/contracts';

export function once<Args extends readonly unknown[], Result>(
  make: (...args: Args) => Result,
): (...args: Args) => Result {
  const made = createCell<{ result: Result } | null>(null);
  return (...args) => {
    const { result } = made.get() ?? { result: make(...args) };
    made.set({ result });
    return result;
  };
}
