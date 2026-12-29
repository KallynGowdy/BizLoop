/** What several tools ask for. */
import { z } from 'zod';
import { isDate } from '../ledger/values.ts';

export const customerId = z
  .string()
  .regex(/^\d{3}-?\d{3}-?\d{4}$/, 'Must be like 123-456-7890')
  .transform((value) => value.replace(/-/g, ''));
export const campaignId = z.string().regex(/^\d+$/).optional().describe('Only this campaign');
export const date = z.string().refine(isDate, 'Must be a date like 2026-08-31');
