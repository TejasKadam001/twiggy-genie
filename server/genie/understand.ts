/**
 * Turns an English or Hinglish message into slots. Used in two places:
 *  - the runtime, for decisions that must not depend on a model (is this a yes? is it too vague? what did they forbid?)
 *  - the rule-based planner, which can run Genie with no model at all.
 */
import { isAllergenWord, normaliseAllergens } from '../domain/safety.ts';
import type { Cuisine, Diet } from '../domain/types.ts';

export type Act =
  | 'yes' | 'no' | 'greet' | 'thanks' | 'help' | 'track' | 'cancel_order' | 'show_cart' | 'clear_cart' | 'checkout'
  | 'pick' | 'usual' | 'suggest' | 'swap' | 'remove' | 'set_quantity' | 'add_more' | 'order';

export interface Understanding {
  act: Act;
  text: string;
  hinglish: boolean;
  quantity: number | null;
  maxTotal: number | null;
  maxEta: number | null;
  minRating: number | null;
  minSpice: number | null;
  maxSpice: number | null;
  /** "less spicy", relative to what is in the cart */
  milder: boolean;
  cheaper: boolean;
  diet: Diet | null;
  allergens: string[];
  /** Things the user wants left out that the catalogue has no data about, such as onion. */
  unverifiable: string[];
  cuisine: Cuisine | null;
  terms: string[];
  /** Two or more dishes named in one message, such as "dal makhani and jeera rice". */
  several: { terms: string[]; quantity: number }[];
  /** For swap: what to take out. */
  outTerms: string[];
  restaurant: { id: string; name: string } | null;
  restaurantNotFound: string | null;
  pick: number | 'last' | 'cheapest' | 'fastest' | null;
  anything: boolean;
}

const DISH_WORDS = new Set((
  'aloo paratha bhel puri butter chicken chettinad kathi roll chilli paneer chocolate brownie chole bhature crab masala dabeli dal makhani ' +
  'egg biryani fried rice fish fry fruit custard grilled bowl gulab jamun hyderabadi idli sambar jeera kadai kung pao lemon medu vada millet ' +
  'khichdi mutton mysore dosa tikka salad pani pav bhaji peanut chikki prawn curry quinoa rasmalai rava upma rogan josh schezwan sprout chaat ' +
  'dum hakka noodle manchurian thali').split(' '));

const SYNONYMS: Record<string, string> = {
  murgh: 'chicken', murg: 'chicken', anda: 'egg', gosht: 'mutton', lamb: 'mutton', chawal: 'rice', jhinga: 'prawn', shrimp: 'prawn', machli: 'fish',
  machhli: 'fish', biriyani: 'biryani', briyani: 'biryani', biriani: 'biryani', idly: 'idli', dosai: 'dosa', wada: 'vada', chowmein: 'noodle', hakka: 'hakka',
  golgappa: 'pani puri', panipuri: 'pani puri', vadapav: 'vada pav', pavbhaji: 'pav bhaji', parantha: 'paratha', szechuan: 'schezwan', chana: 'chole',
};
/** Real words within one letter of a dish word. */
const NOT_TYPOS = new Set(['better', 'hurry', 'price', 'nice', 'dish', 'free', 'role', 'fresh', 'party', 'large', 'medium', 'spice', 'paid', 'parts', 'puro']);

const CUISINE_PATTERNS: [RegExp, Cuisine][] = [
  [/\bsouth[- ]indian\b/, 'South Indian'], [/\bnorth[- ]indian\b|\bpunjabi\b/, 'North Indian'], [/\b(indo[- ])?chinese\b/, 'Chinese'],
  [/\b(desserts?|sweets?|sweet dish|meetha|mithai)\b/, 'Desserts'], [/\bsea ?food\b/, 'Seafood'],
  [/\bstreet food\b|\bsnacks?\b/, 'Street Food'], [/\bhealthy\b|\bdiet food\b/, 'Healthy'],
];

const NUMBERS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15, twenty: 20, dozen: 12, couple: 2,
  ek: 1, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, das: 10,
};
const NUM = `(\\d{1,3}|${Object.keys(NUMBERS).join('|')})`;
const toNumber = (raw: string): number => NUMBERS[raw] ?? Number(raw);

const HINGLISH = /\b(chahiye|chaiye|karo|kardo|kar do|mujhe|mereko|kuch|kuchh|teekha|tikha|haan|nahi|nahin|aur|hai|wala|wali|kya|khana|bhej|bhejo|dena|dedo|de do|mangwa|manga|kam|andar|rupaye|bina|kahan|hatao|hata|theek|accha|bhook|bhai|yaar|liye|jaldi|badal)\b/;

const YES = /^(yes|yep|yeah|yup|ya|ok|okay|sure|confirm|confirmed|correct|right|perfect|go ahead|do it|place it|order it|place (the|my|this) order|sounds good|looks good|haan|han|haa|ha|ji|bilkul|theek hai|thik hai|kar do|kardo|order kar do|mangwa do|pakka|absolutely|definitely|please do)\b/;
const YES_FILLER = /\b(yes|yep|yeah|yup|ok|okay|sure|please|pls|thanks|thank you|confirm|confirmed|go ahead|do it|place it|order it|order|place|the|my|this|that|it|now|and|is|sounds|looks|good|perfect|correct|right|haan|han|haa|ha|ji|bilkul|theek|thik|hai|kar|do|kardo|karo|mangwa|pakka|absolutely|definitely|i|am|im|bhai|yaar|go|for)\b/g;
const NO = /^(no|nope|nah|nahi|nahin|not now|don'?t|do not|stop|cancel|wait|mat|rehne do|leave it|never ?mind)\b/;

/** A yes counts only if the message contains nothing else. "Yes but make it two" is an edit. */
export function isPlainYes(message: string): boolean {
  const text = message.toLowerCase().replace(/[^\p{L}\p{N}' ]/gu, ' ').replace(/\s+/g, ' ').trim();
  return YES.test(text) && text.replace(YES_FILLER, '').trim() === '';
}

const withinOneEdit = (a: string, b: string): boolean => {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i += 1;
  const [x, y] = [a.slice(i), b.slice(i)];
  return x.slice(1) === y.slice(1) || x === y.slice(1) || x.slice(1) === y
    || (x.length > 1 && x[0] === y[1] && x[1] === y[0] && x.slice(2) === y.slice(2));
};

function dishTerms(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/[^a-z]+/)) {
    if (raw.length < 3) continue;
    const word = raw.length > 3 ? raw.replace(/s$/, '') : raw;
    const known = SYNONYMS[raw] ?? SYNONYMS[word] ?? (DISH_WORDS.has(word) ? word : undefined);
    if (known) out.push(...known.split(' '));
    else if (word.length >= 5 && !NOT_TYPOS.has(word)) {
      const guess = [...DISH_WORDS].find((d) => d.length >= 5 && d[0] === word[0] && withinOneEdit(word, d));
      if (guess) out.push(guess);
    }
  }
  return [...new Set(out)];
}

interface Named { id: string; name: string }
const plainName = (name: string) => name.toLowerCase().replace(/['’]s?\b/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

function findRestaurant(text: string, restaurants: Named[]): { found: Named | null; missing: string | null; rest: string } {
  const flat = plainName(text);
  const exact = restaurants.find((r) => flat.includes(plainName(r.name)) && !/\d/.test(flat.split(plainName(r.name))[1]?.[0] ?? ''));
  if (exact) return { found: exact, missing: null, rest: flat.replace(plainName(exact.name), ' ') };
  const match = /\b(?:from|at)\s+((?!there|here|any|the|same|that|this|my|a\b|home|work|office|least|most)[a-z][a-z'’ ]*?(?:\s\d{1,3})?)(?=\s*(?:[,.!?]|$|\b(?:whatever|please|under|below|for|with|without|anything|something|in|within|and|no)\b))/.exec(text);
  if (!match) return { found: null, missing: null, rest: text };
  const asked = plainName(match[1]!);
  const byWords = restaurants.filter((r) => plainName(r.name).replace(/ \d+$/, '') === asked);
  if (byWords.length === 1) return { found: byWords[0]!, missing: null, rest: text.replace(match[0], ' ') };
  return { found: null, missing: match[1]!.trim(), rest: text.replace(match[0], ' ') };
}

const LIST = '([a-z]+(?:[ -]nuts?)?(?:\\s*(?:,|and|or|aur|ya)\\s*(?:no\\s+)?[a-z]+(?:[ -]nuts?)?)*)';
const FORBID = [
  new RegExp(`\\b(?:no|without|avoid|bina|allerg(?:ic|y)\\s+(?:to|from|of)|can(?:no|')?t\\s+(?:eat|have)|cannot\\s+(?:eat|have)|free\\s+of|not?\\s+any)\\s+(?:any\\s+)?${LIST}`, 'g'),
  /\b([a-z]+(?:[ -]nuts?)?)[- ]free\b/g,
  /\b([a-z]+(?:[ -]nuts?)?)\s+(?:se\s+)?(?:allergy|allergies|nahi|nahin|mat)\b/g,
];
const UNVERIFIABLE = new Set(['onion', 'garlic', 'pyaaz', 'pyaz', 'lehsun', 'mushroom', 'sugar', 'coriander', 'msg', 'potato', 'capsicum']);

export function understand(message: string, restaurants: Named[] = []): Understanding {
  const original = message.toLowerCase().replace(/[’`]/g, "'").replace(/\s+/g, ' ').trim();
  const place = findRestaurant(original, restaurants);
  let text = ` ${place.rest} `;
  const u: Understanding = {
    act: 'order', text: original, hinglish: HINGLISH.test(original), quantity: null, maxTotal: null, maxEta: null, minRating: null,
    minSpice: null, maxSpice: null, milder: false, cheaper: false, diet: null, allergens: [], unverifiable: [], cuisine: null, terms: [], several: [], outTerms: [],
    restaurant: place.found, restaurantNotFound: place.missing, pick: null, anything: false,
  };
  /** Consume matched text so a later rule cannot read the same words again. */
  const take = (pattern: RegExp, use: (m: RegExpExecArray) => void): boolean => {
    const m = pattern.exec(text);
    if (!m) return false;
    use(m);
    text = `${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`;
    return true;
  };

  // What must not be in the food
  const forbidden: string[] = [];
  for (const pattern of FORBID) {
    text = text.replace(pattern, (whole: string, list: string) => {
      const items = list.split(/\s*(?:,|\band\b|\bor\b|\baur\b|\bya\b|\bno\b)\s*/).map((s) => s.trim()).filter(Boolean);
      const known = items.filter(isAllergenWord);
      const other = items.map((i) => i.replace(/s$/, '')).filter((i) => UNVERIFIABLE.has(i));
      forbidden.push(...known);
      u.unverifiable.push(...other);
      return known.length + other.length > 0 ? ' ' : whole;
    });
  }
  if (/\bvegan\b/.test(text)) forbidden.push('dairy', 'egg');
  u.allergens = normaliseAllergens(forbidden);

  // Time before money, so that "under 30 minutes" is not a price
  take(/\b(?:in|within|under|less than|max|by)?\s*(\d{1,3})\s*-?\s*(?:mins?|minutes?)\b/, (m) => { u.maxEta = Number(m[1]); })
    || take(/\bhalf an? hour\b|\baadhe ghante\b/, () => { u.maxEta = 30; })
    || take(/\b(?:in|within) (?:an|one|1) hour\b/, () => { u.maxEta = 60; })
    || take(/\b(quick(ly)?|fast|jaldi|asap)\b/, () => { u.maxEta = 35; });
  const money = '(?:rs\\.?|inr|₹)?\\s*(\\d{2,5})(?!\\s*(?:stars?|people|log))\\s*(?:rs\\.?|rupees?|rupaye|bucks|₹|/-)?';
  take(new RegExp(`(?:under|below|less than|within|max(?:imum)?|up ?to|at most|budget(?: is| of)?|not more than|cheaper than)\\s*${money}`), (m) => { u.maxTotal = Number(m[1]); })
    || take(new RegExp(`${money}\\s*(?:se kam|ke andar|ke neeche|ke niche|tak|max|or less|budget)`), (m) => { u.maxTotal = Number(m[1]); })
    || take(/₹\s*(\d{2,5})|(\d{2,5})\s*(?:rs|rupees|rupaye|bucks)\b/, (m) => { u.maxTotal = Number(m[1] ?? m[2]); });
  take(/\b(?:rated|rating)\s*(?:above|over|at least|of)?\s*([1-5](?:\.\d)?)|\b([1-5](?:\.\d)?)\s*(?:\+|stars?)/, (m) => { u.minRating = Number(m[1] ?? m[2]); });

  // Heat
  if (take(/\b(less|kam)\s+(spicy|teekha|tikha|hot)\b|\bmilder\b/, () => { u.milder = true; })) { /* relative */ }
  else if (take(/\b(not|non|no)[- ](?:too |very |so )?(spicy|spice|teekha)\b|\bmild\b|\bbland\b|\blight\b|\bhalka\b/, () => { u.maxSpice = 1; })) { /* mild */ }
  else if (take(/\b(very|extra|super|bahut|really)\s+(spicy|teekha|tikha)\b|\bfiery\b/, () => { u.minSpice = 4; })) { /* very hot */ }
  else take(/\b(spicy|teekha|tikha|teekhi|masaledar)\b/, () => { u.minSpice = 3; });
  u.cheaper = take(/\bcheaper\b|\bsasta\b|\bsasti\b/, () => {});

  // Diet
  if (/\bjain\b/.test(text)) u.diet = 'jain';
  else if (/\beggetarian\b/.test(text)) u.diet = 'eggetarian';
  else if (/\bnon[- ]?veg/.test(text)) u.diet = 'nonveg';
  else if (/\b(veg|vegetarian|veggie|vegan|shakahari)\b/.test(text)) u.diet = 'veg';

  for (const [pattern, cuisine] of CUISINE_PATTERNS) if (take(pattern, () => { u.cuisine = cuisine; })) break;

  const pick = /^\s*(?:i'?ll (?:take|have) |give me |let'?s go with |go with |add )?(?:the |option |number |no\.? ?|#)?(first|1st|second|2nd|third|3rd|last|cheapest|fastest|pehla|pehli|dusra|dusri|teesra|[1-5])(?: (?:one|option|wala|wali))?(?: please)?[\s.!]*$/.exec(text);
  if (pick) {
    const index: Record<string, number> = { first: 1, '1st': 1, pehla: 1, pehli: 1, second: 2, '2nd': 2, dusra: 2, dusri: 2, third: 3, '3rd': 3, teesra: 3 };
    const word = pick[1]!;
    u.pick = word === 'last' || word === 'cheapest' || word === 'fastest' ? word : index[word] ?? Number(word);
  }

  // Swap has two halves: what goes out and what comes in
  const swap = /\b(?:swap|replace|change|exchange)\s+(?:the |my )?(.+?)\s+(?:for|with|to|by)\s+(.+)$/.exec(text)
    ?? /\b(.+?)\s+(?:instead of|ki jagah|ke badle)\s+(?:the )?(.+)$/.exec(text);
  const reversed = swap !== null && /instead of/.test(swap[0]);
  if (swap && !/\bquantity\b/.test(swap[0])) {
    u.outTerms = dishTerms(reversed ? swap[2]! : swap[1]!);
    u.terms = dishTerms(reversed ? swap[1]! : swap[2]!);
  } else {
    u.terms = dishTerms(text);
    const parts = text.split(/\s*(?:,|\+|&|\band\b|\baur\b|\bplus\b)\s*/)
      .map((part) => ({ terms: dishTerms(part), quantity: toNumber(new RegExp(`(?<!for )\\b${NUM}\\b`).exec(part)?.[1] ?? '1') }))
      .filter((part) => part.terms.length > 0);
    if (parts.length > 1) u.several = parts.slice(0, 6);
  }

  if (u.pick === null) {
    take(new RegExp(`\\bfor\\s+${NUM}(?:\\s+(?:people|persons?|of us|friends))?\\b`), (m) => { u.quantity = toNumber(m[1]!); })
      || take(/\b(\d{1,2}|do|teen|char|chaar|paanch) (?:log|logo|logon)\b/, (m) => { u.quantity = m[1] === 'do' ? 2 : toNumber(m[1]!); })
      || take(/\bdo (?=plate|[a-z]*(?:biryani|dosa|roll|vada|thali|paratha|idli))/, () => { u.quantity = 2; })
      || take(/\bdouble (?:it|that)\b/, () => { u.quantity = -2; })
      || take(new RegExp(`(?<!the |this |that |which |last |first )\\b${NUM}\\b(?!\\s*(?:st|nd|rd|th|%|star))`), (m) => { u.quantity = toNumber(m[1]!); });
  }

  u.anything = /\b(anything|whatever|any|surprise|you (?:choose|decide|pick)|kuch bhi|up to you|dealer'?s choice)\b/.test(original);
  u.act = decideAct(original, u, swap !== null);
  return u;
}

export const hasFoodSlots = (u: Understanding): boolean =>
  u.terms.length > 0 || u.cuisine !== null || u.restaurant !== null || u.maxTotal !== null || u.maxEta !== null || u.minRating !== null
  || u.minSpice !== null || u.maxSpice !== null || u.diet !== null || u.allergens.length > 0;

function decideAct(text: string, u: Understanding, swapping: boolean): Act {
  if (isPlainYes(text)) return 'yes';
  if (/\bcancel\b.*\border\b|\border\b.*\bcancel\b/.test(text)) return 'cancel_order';
  if (u.pick !== null) return 'pick';
  if (/\b(where('?s| is)|track|status of|kahan|kab (tak )?aa)\b.*|how long (will|until|till|for my)/.test(text) && !hasFoodSlots(u)) return 'track';
  if (/\b(clear|empty)\b.*\bcart\b|\bstart over\b|\bcart khali\b/.test(text)) return 'clear_cart';
  if (/\b(order|buy|place)\b.*\b(my|the|this) cart\b/.test(text) && u.terms.length === 0 && !u.cuisine) return 'checkout';
  if (/\b(show|view|see|what(?:'?s| is) in|check)\b.*\bcart\b|^cart\??$/.test(text)) return 'show_cart';
  if (/\busual\b|\bregular order\b|\bsame as (last|before)|\breorder\b|\bhamesha\b|\bphir se wahi\b/.test(text)) return 'usual';
  if (swapping || (/\b(instead|badal)\b/.test(text) || u.milder || u.cheaper)) return 'swap';
  if (/\b(remove|delete|drop|take out|hata|hatao|nikal)\b/.test(text)) return 'remove';
  if (/\b(one more|another|ek aur|same again)\b/.test(text) && u.terms.length === 0) return 'add_more';
  if (u.quantity !== null && u.terms.length === 0 && u.cuisine === null && /\b(make|change|quantity|of (them|those|these|it|that)|double|instead|kar do|kardo|karo)\b|^\D{0,4}\d+\D{0,4}$/.test(text)) return 'set_quantity';
  if (/\b(check ?out|place (the|my|this) order|that'?s (it|all)|bas itna|preview|order kar do)\b/.test(text) && u.terms.length === 0 && !u.cuisine) return 'checkout';
  if (NO.test(text) && !hasFoodSlots(u)) return 'no';
  if (/^(hi+|hello|hey|namaste|namaskar|good (morning|afternoon|evening))\b/.test(text) && !hasFoodSlots(u) && text.split(' ').length <= 4) return 'greet';
  if (/^(thanks|thank you|thx|shukriya|dhanyavaad)/.test(text)) return 'thanks';
  if (/\b(help|what can you do|how does this work)\b/.test(text) && !hasFoodSlots(u)) return 'help';
  if (/\b(suggest|recommend|what should i|surprise me|kya kha)/.test(text) && !hasFoodSlots(u) && !u.restaurantNotFound) return 'suggest';
  return 'order';
}

/**
 * Ask or act. Genie asks when the request could mean almost anything, or points at something that does not exist.
 * It never asks twice in a row: a second vague answer means "you choose".
 */
export function mustAsk(u: Understanding, context: { cartEmpty: boolean; askedLastTurn: boolean; hasOptions: boolean }): 'vague' | 'no_referent' | null {
  const pointsAtCart = u.act === 'set_quantity' || u.act === 'add_more' || u.act === 'remove' || (u.act === 'swap' && u.terms.length === 0);
  if (pointsAtCart && context.cartEmpty && !context.hasOptions) return 'no_referent';
  if (u.act === 'pick' && !context.hasOptions) return 'no_referent';
  if (u.act === 'order' && !hasFoodSlots(u) && !u.restaurantNotFound && !u.anything && !context.askedLastTurn) return 'vague';
  return null;
}
