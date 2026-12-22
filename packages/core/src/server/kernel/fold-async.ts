import { createCell } from '@openora/core/contracts';

export async function foldAsync<Item, State>(
  items: Iterable<Item> | AsyncIterable<Item>,
  {
    seed,
    step,
    until = () => false,
  }: {
    seed: State;
    step: (state: State, item: Item) => State | Promise<State>;
    until?: (state: State) => boolean;
  },
): Promise<State> {
  if (until(seed)) {
    return seed;
  }
  const state = createCell(seed);
  for await (const item of items) {
    state.set(await step(state.get(), item));
    if (until(state.get())) {
      break;
    }
  }
  return state.get();
}
