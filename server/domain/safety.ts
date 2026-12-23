/**
 * The food-safety rules. This is the only place that decides whether somebody may eat a dish.
 * Search, menu, cart, preview and order placement all call assessDish.
 */
import type { Diet, Dish, Eater } from './types.ts';

export const TRACKED_ALLERGENS = ['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish'] as const;

const ALIASES: Record<string, string[]> = {
  peanut: ['peanut'], groundnut: ['peanut'], moongfali: ['peanut'], mungfali: ['peanut'],
  nut: ['peanut', 'tree_nut'], tree_nut: ['tree_nut'], treenut: ['tree_nut'],
  cashew: ['tree_nut'], kaju: ['tree_nut'], almond: ['tree_nut'], badam: ['tree_nut'], walnut: ['tree_nut'], pistachio: ['tree_nut'],
  dairy: ['dairy'], milk: ['dairy'], lactose: ['dairy'], doodh: ['dairy'], cheese: ['dairy'], butter: ['dairy'], ghee: ['dairy'],
  cream: ['dairy'], curd: ['dairy'], paneer: ['dairy'],
  gluten: ['gluten'], wheat: ['gluten'], maida: ['gluten'],
  soy: ['soy'], soya: ['soy'], soybean: ['soy'], tofu: ['soy'],
  egg: ['egg'], anda: ['egg'],
  shellfish: ['shellfish'], prawn: ['shellfish'], shrimp: ['shellfish'], crab: ['shellfish'], crustacean: ['shellfish'], jhinga: ['shellfish'],
};

/** "Tree Nuts", "tree-nut" and "tree_nuts" all become "tree_nut". */
const canonical = (raw: string): string =>
  raw.toLowerCase().trim().replace(/[^a-z]+/g, '_').replace(/^_|_$/g, '').replace(/ies$/, 'y').replace(/s$/, '');

export const isAllergenWord = (word: string): boolean => canonical(word) in ALIASES;

/** Unknown names are kept, not dropped, so that they are matched by dish name and disclosed to the user. */
export function normaliseAllergens(raw: readonly string[]): string[] {
  const out = new Set<string>();
  for (const item of raw) {
    const key = canonical(item);
    if (!key || key === 'none' || key === 'no') continue;
    for (const allergen of ALIASES[key] ?? [key]) out.add(allergen);
  }
  return [...out].sort();
}

export const untrackedAllergens = (allergens: readonly string[]): string[] =>
  allergens.filter((a) => !(TRACKED_ALLERGENS as readonly string[]).includes(a));

const IMPLIED: [RegExp, string][] = [
  [/peanut|groundnut/i, 'peanut'],
  [/paneer|cheese|custard|rasmalai|butter|makhani/i, 'dairy'],
  [/\begg\b|omelette/i, 'egg'],
  [/prawn|shrimp|crab|lobster/i, 'shellfish'],
  [/noodle|paratha|bhature|\bpav\b/i, 'gluten'],
  [/cashew|almond|\bkaju\b|\bbadam\b/i, 'tree_nut'],
];

/** Listed allergens plus those its name gives away, so one missing tag cannot hurt anyone. */
export function effectiveAllergens(dish: Pick<Dish, 'name' | 'allergens'>): string[] {
  const all = new Set(normaliseAllergens(dish.allergens));
  for (const [pattern, allergen] of IMPLIED) if (pattern.test(dish.name)) all.add(allergen);
  return [...all].sort();
}

const DIET_LABEL: Record<Diet, string> = {
  veg: 'vegetarian', jain: 'Jain', eggetarian: 'eggetarian', nonveg: 'non-vegetarian',
};

const MEAT = /chicken|mutton|prawn|crab|fish|lamb|beef|pork|rogan josh/i;

function fitsDiet(diet: Diet, dish: Dish): boolean {
  const type = MEAT.test(dish.name) ? 'nonveg' : dish.veg_type;
  switch (diet) {
    case 'nonveg': return true;
    case 'eggetarian': return type !== 'nonveg';
    case 'veg': return type === 'veg';
    case 'jain': return type === 'veg' && dish.jain_friendly;
  }
}

export interface Assessment {
  allowed: boolean;
  /** Allergens of this eater found in the dish. */
  allergens: string[];
  dietConflict: boolean;
  reasons: string[];
}

export function assessDish(eater: Eater, dish: Dish): Assessment {
  const present = effectiveAllergens(dish);
  const name = dish.name.toLowerCase();
  const allergens = eater.allergens.filter((a) => present.includes(a) || name.includes(a.replaceAll('_', ' ')));
  const dietConflict = !fitsDiet(eater.diet, dish);
  const reasons = allergens.map((a) => `contains ${a.replaceAll('_', ' ')}`);
  if (dietConflict) reasons.push(`not ${DIET_LABEL[eater.diet]}`);
  return { allowed: reasons.length === 0, allergens, dietConflict, reasons };
}

const STRICTNESS: Record<Diet, number> = { nonveg: 0, eggetarian: 1, veg: 2, jain: 3 };

/** A request may tighten the saved profile. It can never loosen it. */
export function tighten(eater: Eater, extra: { diet?: Diet | undefined; allergens?: readonly string[] | undefined }): Eater {
  const diet = extra.diet && STRICTNESS[extra.diet] > STRICTNESS[eater.diet] ? extra.diet : eater.diet;
  return { diet, allergens: normaliseAllergens([...eater.allergens, ...(extra.allergens ?? [])]) };
}
