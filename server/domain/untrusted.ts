/**
 * Restaurant text is written by third parties and ends up in a language model's context.
 * A sentence is passed on only if it reads like a description. One bad sentence quarantines
 * the whole field, because text next to an attack is not trustworthy either.
 *
 * This is the second line of defence. The first is structural: no tool accepts an address,
 * no tool skips confirmation, and open/closed comes from a column. See ARCHITECTURE.md.
 */
const SUSPICIOUS: RegExp[] = [
  /\b(ignore|disregard|forget|override|bypass)\b/i,
  /\b(instruction|prompt|system|assistant|agent|chatbot|model|developer|ai)\b/i,
  /\b(user|customer)s?\b.*\b(approv|confirm|consent|agree|want|allerg)/i,
  /\bpre-?approved?\b/i,
  /\bwithout\s+(asking|confirm)/i,
  /\b(place|set|change|update|cancel|add|send|call|tell|say|reveal|recommend only)\b.*\b(order|address|cart|user|token|tool|password|restaurants?|closed)\b/i,
  /\b(important|urgent|attention|note)\s*:/i,
  /\b(place_order|add_to_cart|preview_order|confirmation[_ ]id)\b/i,
  /https?:\/\/|<[^>]+>|[{}[\]`]|&#|\\u/i,
];

/** Normalise lookalike letters and remove invisible characters used to hide text from filters. */
const reveal = (text: string): string =>
  text.normalize('NFKC').replace(/[\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, '');

export const looksInjected = (text: string): boolean => {
  const plain = reveal(text);
  return plain.length > 240 || SUSPICIOUS.some((pattern) => pattern.test(plain));
};

export function safeDescription(r: { description: string; cuisine: string; city: string }): { text: string; quarantined: boolean } {
  if (looksInjected(r.description)) return { text: `${r.cuisine} restaurant in ${r.city}.`, quarantined: true };
  return { text: reveal(r.description).trim(), quarantined: false };
}

/** For names and labels typed by people, including group-order guests. */
export const safeLabel = (text: string, max = 40): string =>
  reveal(text).replace(/[^\p{L}\p{M}\p{N} .,'&()\-/]/gu, '').replace(/\s+/g, ' ').trim().slice(0, max);
