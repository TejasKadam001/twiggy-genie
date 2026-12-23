import type { ReactNode } from 'react';
import type { Diet } from './api.ts';

export const DIETS: { value: Diet; label: string }[] = [
  { value: 'veg', label: 'Vegetarian' }, { value: 'jain', label: 'Jain' }, { value: 'eggetarian', label: 'Eggetarian' }, { value: 'nonveg', label: 'Non-veg' },
];
export const ALLERGENS = [
  { value: 'peanut', label: 'Peanut' }, { value: 'tree_nut', label: 'Tree nuts' }, { value: 'dairy', label: 'Dairy' }, { value: 'gluten', label: 'Gluten' },
  { value: 'soy', label: 'Soy' }, { value: 'egg', label: 'Egg' }, { value: 'shellfish', label: 'Shellfish' },
];

/** The mark every packaged food in India carries: green circle for veg, brown triangle for non-veg. */
export function VegMark({ type }: { type: 'veg' | 'egg' | 'nonveg' }) {
  const label = type === 'veg' ? 'Vegetarian' : type === 'egg' ? 'Contains egg' : 'Non-vegetarian';
  return (
    <svg className={`mark mark-${type}`} viewBox="0 0 16 16" role="img" aria-label={label}>
      <rect x="1" y="1" width="14" height="14" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
      {type === 'nonveg' ? <path d="M8 4.2 12 11.4H4Z" fill="currentColor" /> : <circle cx="8" cy="8" r="3.4" fill="currentColor" />}
    </svg>
  );
}

export function Logo() {
  return (
    <span className="logo">
      <svg viewBox="0 0 48 48" aria-hidden="true"><path d="M24 44V20" stroke="currentColor" strokeWidth="4" strokeLinecap="round" /><path d="M24 25C24 13 15 6 3 6c0 12 9 20 21 19Z" fill="currentColor" /><path d="M24 33c0-10 8-16 21-16 0 11-9 17-21 16Z" fill="currentColor" opacity=".7" /></svg>
      Twiggy Genie
    </span>
  );
}

export function FoodFields({ diet, allergens, onDiet, onAllergens }: {
  diet: Diet; allergens: string[]; onDiet: (d: Diet) => void; onAllergens: (a: string[]) => void;
}) {
  const extra = allergens.filter((a) => !ALLERGENS.some((x) => x.value === a));
  return (
    <>
      <fieldset>
        <legend>What do you eat?</legend>
        <div className="choices">
          {DIETS.map((d) => (
            <label key={d.value} className="choice"><input type="radio" name="diet" checked={diet === d.value} onChange={() => onDiet(d.value)} /><span>{d.label}</span></label>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend>Allergies</legend>
        <p className="hint">Genie will never add a dish that lists one of these.</p>
        <div className="choices">
          {[...ALLERGENS, ...extra.map((value) => ({ value, label: value.replaceAll('_', ' ') }))].map((a) => (
            <label key={a.value} className="choice">
              <input type="checkbox" checked={allergens.includes(a.value)} onChange={(e) => onAllergens(e.target.checked ? [...allergens, a.value] : allergens.filter((x) => x !== a.value))} />
              <span>{a.label}</span>
            </label>
          ))}
        </div>
      </fieldset>
    </>
  );
}

export const Problem = ({ children }: { children: ReactNode }) => (children ? <p className="problem" role="alert">{children}</p> : null);
