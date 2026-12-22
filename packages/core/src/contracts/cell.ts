export type Cell<T> = {
  get: () => T;
  set: (next: T) => void;
  update: (change: (current: T) => T) => T;
};

export function createCell<T>(initial: T): Cell<T> {
  let current = initial;
  const set = (next: T) => {
    current = next;
  };
  return {
    get: () => current,
    set,
    update: (change) => {
      set(change(current));
      return current;
    },
  };
}
