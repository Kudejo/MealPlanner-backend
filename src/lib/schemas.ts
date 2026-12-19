/** Zod building blocks shared by several modules. */
import { z } from 'zod';
import { CATEGORIES } from './categories.js';
import { isValidDate } from './dates.js';
import { canonicalUnit } from './units.js';

export const nameField = (max = 120) => z.string().trim().min(1).max(max);
export const textField = (max: number) => z.string().trim().max(max).nullable();
export const emailField = z.string().trim().toLowerCase().max(254).pipe(z.email());
export const dateField = z.string().refine(isValidDate, 'Expected a valid date as YYYY-MM-DD');
export const categoryField = z.enum(CATEGORIES);
export const quantityField = z.number().positive().max(1_000_000).nullable();
export const unitField = z.string().max(30).nullable().transform(canonicalUnit);
export const servingsField = z.number().int().min(1).max(100);
export const webUrlField = z.url({ protocol: /^https?$/ }).max(2000).nullable();

/** Comma-separated query parameter -> trimmed, non-empty values. */
export const csvField = z
  .string()
  .max(1000)
  .transform((value) => value.split(',').map((part) => part.trim()).filter(Boolean));
