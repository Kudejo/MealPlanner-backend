/** Words that look plural but are not, or whose plural is the same. */
const INVARIANT = new Set([
  'molasses', 'schnapps', 'brussels', 'swiss', 'hummus', 'couscous', 'asparagus', 'citrus',
  'octopus', 'hibiscus', 'watercress', 'cress', 'lemongrass', 'bass', 'haggis', 'cassis',
  'series', 'species',
]);

const IRREGULAR: Record<string, string> = {
  leaves: 'leaf', loaves: 'loaf', halves: 'half', calves: 'calf', knives: 'knife',
  cookies: 'cookie', brownies: 'brownie', smoothies: 'smoothie', pies: 'pie', veggies: 'veggie',
  chilies: 'chili', chillies: 'chilli', geese: 'goose',
};

/** Own-property lookup, so input such as "constructor" never reaches Object.prototype. */
export const lookup = <T>(record: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined;

export function singularize(word: string): string {
  if (word.length < 4 || INVARIANT.has(word)) return word;
  const irregular = lookup(IRREGULAR, word);
  if (irregular) return irregular;
  if (!word.endsWith('s') || /(ss|us|is)$/.test(word)) return word;
  if (word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (/(oes|ches|shes|sses|xes)$/.test(word)) return word.slice(0, -2);
  return word.slice(0, -1);
}

/** Lowercase, strip accents and apostrophes, turn other punctuation into single spaces. */
export function simplify(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/['’`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Aggregation key for an ingredient name: simplified, with the last word singular. */
export function normalizeName(name: string): string {
  const words = simplify(name).split(' ');
  words.push(singularize(words.pop()!));
  // Names made only of symbols simplify to nothing, so keep them distinct.
  return words.join(' ') || name.trim().toLowerCase();
}

/** Simplified text with every word singular, for whole-word phrase matching. */
export function toMatchable(text: string): string {
  return simplify(text).split(' ').map(singularize).join(' ');
}

/** Whole-word phrase match; both arguments must come from `toMatchable`. */
export function containsPhrase(matchable: string, phrase: string): boolean {
  return phrase !== '' && ` ${matchable} `.includes(` ${phrase} `);
}
