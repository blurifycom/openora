import * as z from 'zod';
import { WagerProductSchema } from '@openora/core/contracts';

export const isAbsentOrPositive = (amount: string | null) =>
  amount === null || /[1-9]/.test(amount);

export const EligibleProductsInputSchema = z
  .array(WagerProductSchema)
  .min(1, 'select at least one product')
  .refine((products) => new Set(products).size === products.length, 'products must not repeat');
