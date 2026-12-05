import type { ZodType, ZodTypeDef } from 'zod';
import { z } from 'zod';
import { badRequest } from '../errors';

export function parse<T>(schema: ZodType<T, ZodTypeDef, unknown>, data: unknown): T {
  const r = schema.safeParse(data ?? {});
  if (r.success) return r.data;
  const fields: Record<string, string> = {};
  for (const issue of r.error.issues) fields[issue.path.join('.') || '_'] = issue.message;
  throw badRequest('Some fields are invalid', fields);
}

/** Decimal input as a string or number; stored as text into numeric columns, never via float math. */
export const decimal = z
  .union([z.string(), z.number()])
  .transform((v) => String(v).trim())
  .refine((v) => /^-?\d+(\.\d+)?$/.test(v), 'Must be a number');

const NEGATIVE = /^-/;
const ZERO = /^-?0+(\.0+)?$/;
/** Zero or more. Compared as text so nothing passes through a float. */
export const nonNegative = decimal.refine((v) => !NEGATIVE.test(v) || ZERO.test(v), 'Cannot be negative');
/** Strictly above zero. */
export const positive = decimal.refine((v) => !NEGATIVE.test(v) && !ZERO.test(v), 'Must be above 0');

export const uuid = z.string().uuid();
export const period = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM');
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
export const rowVersion = z.number().int().positive();

export const paging = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
