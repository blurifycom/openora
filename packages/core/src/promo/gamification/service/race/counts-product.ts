import type { OpenRace } from './race.types.js';

export const countsProduct = (product: string) => (race: OpenRace) =>
  race.eligibleProducts.includes(product);
