import { z } from 'zod';
import { CITIES, DIETS, type City, type Diet } from '../domain/types.ts';
import { safeLabel } from '../domain/untrusted.ts';

const CITY_ALIASES: Record<string, City> = { bangalore: 'Bengaluru', bombay: 'Mumbai', madras: 'Chennai', 'new delhi': 'Delhi', poona: 'Pune' };
const DIET_ALIASES: Record<string, Diet> = { vegetarian: 'veg', 'non-veg': 'nonveg', 'non veg': 'nonveg', non_veg: 'nonveg', 'non-vegetarian': 'nonveg', egg: 'eggetarian' };

const city = z.preprocess((v) => {
  if (typeof v !== 'string') return v;
  const key = v.trim().toLowerCase();
  return CITY_ALIASES[key] ?? CITIES.find((c) => c.toLowerCase() === key) ?? v;
}, z.enum(CITIES));
const diet = z.preprocess((v) => (typeof v === 'string' ? DIET_ALIASES[v.trim().toLowerCase()] ?? v.trim().toLowerCase() : v), z.enum(DIETS));
const allergens = z.array(z.string().max(40)).max(20);
const budget = z.number().int().positive().max(100_000).nullable();
const label = (max: number) => z.string().max(200).transform((v) => safeLabel(v, max));

export const profileInput = z.object({
  name: label(40).pipe(z.string().min(1, 'Enter a name.')),
  diet, allergens, budget, city,
  address_line: label(120).optional(),
  lat: z.number().min(6).max(37).optional(),
  lng: z.number().min(68).max(98).optional(),
});

export const signUpInput = z.object({
  email: z.email().max(200),
  password: z.string().min(8, 'Use at least 8 characters.').max(200),
  profile: profileInput,
});
export const logInInput = z.object({ email: z.string().max(200), password: z.string().max(200) });

/** The contract in the brief. Only diet is required; the rest falls back to sensible defaults. */
export const evalProfileInput = z.object({
  diet,
  allergens: allergens.nullish().transform((v) => v ?? []),
  city: city.default('Bengaluru'),
  budget: budget.nullish().transform((v) => v ?? null),
});

export const guestInput = z.object({ name: z.string().max(60), diet, allergens });
