import { lookup, normalizeName, singularize } from './text.js';

/** Conversion factors to the family's base unit (g or ml). US customary volumes. */
const MASS: Record<string, number> = { mg: 0.001, g: 1, kg: 1000, oz: 28.349523, lb: 453.59237 };
const VOLUME: Record<string, number> = {
  ml: 1, cl: 10, dl: 100, l: 1000, tsp: 4.928922, tbsp: 14.786765, 'fl oz': 29.57353,
  cup: 236.588236, pint: 473.176473, quart: 946.352946, gallon: 3785.411784,
};

const ALIASES: Record<string, string> = {
  milligram: 'mg', gram: 'g', gramme: 'g', gr: 'g', gm: 'g', kilogram: 'kg', kilo: 'kg',
  ounce: 'oz', pound: 'lb',
  millilitre: 'ml', milliliter: 'ml', mls: 'ml', centilitre: 'cl', centiliter: 'cl',
  decilitre: 'dl', deciliter: 'dl', litre: 'l', liter: 'l', ltr: 'l',
  teaspoon: 'tsp', tablespoon: 'tbsp', tbs: 'tbsp', tblsp: 'tbsp', tbl: 'tbsp',
  'fluid ounce': 'fl oz', floz: 'fl oz', c: 'cup', pt: 'pint', qt: 'quart', gal: 'gallon',
  tin: 'can', packet: 'pack', package: 'pack', pkg: 'pack', pc: 'piece', pcs: 'piece',
};

/** Countable units recognised when parsing free-text measures. */
const COUNT_UNITS = new Set([
  'clove', 'can', 'pack', 'piece', 'slice', 'bunch', 'stalk', 'stick', 'sprig', 'head', 'jar',
  'bottle', 'fillet', 'handful', 'pinch', 'dash', 'leaf', 'sheet', 'bag', 'box', 'loaf', 'cube',
  'ear', 'knob', 'drop', 'rasher', 'carton', 'splash', 'drizzle',
]);

const isMass = (unit: string): boolean => Object.hasOwn(MASS, unit);
const isVolume = (unit: string): boolean => Object.hasOwn(VOLUME, unit);

/** "Cups" -> "cup", "Tbsp." -> "tbsp". Unknown units are kept, lowercased and singular. */
export function canonicalUnit(unit: string | null | undefined): string | null {
  const trimmed = unit?.trim().replace(/\.$/, '') ?? '';
  if (trimmed === 'T') return 'tbsp';
  if (trimmed === 't') return 'tsp';
  const lower = trimmed.toLowerCase().replace(/\./g, '').replace(/\s+/g, ' ');
  if (lower === '' || lower === 'whole') return null;
  const alias = lookup(ALIASES, lower);
  if (alias) return alias;
  if (isMass(lower) || isVolume(lower)) return lower;
  // Short abbreviations such as "lbs" fall below singularize's length guard.
  const singular = lower === 'lbs' ? 'lb' : singularize(lower);
  return lookup(ALIASES, singular) ?? singular;
}

const isKnownUnit = (unit: string): boolean =>
  isMass(unit) || isVolume(unit) || COUNT_UNITS.has(unit);

// ---------------------------------------------------------------------------
// Parsing measures

export interface ParsedMeasure {
  quantity: number | null;
  unit: string | null;
  /** Whatever could not be read as a quantity or unit, e.g. "chopped". */
  note: string | null;
}

const VULGAR: Record<string, string> = {
  '½': '1/2', '⅓': '1/3', '⅔': '2/3', '¼': '1/4', '¾': '3/4', '⅕': '1/5', '⅖': '2/5',
  '⅗': '3/5', '⅘': '4/5', '⅙': '1/6', '⅚': '5/6', '⅛': '1/8', '⅜': '3/8', '⅝': '5/8', '⅞': '7/8',
};

// Mixed number | fraction | thousands-separated | decimal (dot or comma)
const NUMBER = String.raw`\d+\s+\d+\s*/\s*\d+|\d+\s*/\s*\d+|\d{1,3}(?:,\d{3})+|\d+(?:[.,]\d+)?|\.\d+`;
const LEADING = new RegExp(`^(${NUMBER})(?:\\s*(?:-|–|—|to\\b)\\s*(${NUMBER}))?\\s*`, 'i');
const MULTIPLIER = new RegExp(`^(${NUMBER})\\s*[x×]\\s*(?=\\d|\\.\\d)`, 'i');

function parseNumber(text: string): number {
  if (text.includes('/')) {
    return text
      .replace(/\s*\/\s*/g, '/')
      .split(/\s+/)
      .reduce((sum, part) => {
        const [top, bottom] = part.split('/');
        return sum + Number(top) / Number(bottom ?? 1);
      }, 0);
  }
  if (/^\d{1,3}(,\d{3})+$/.test(text)) return Number(text.replaceAll(',', ''));
  return Number(text.replace(',', '.'));
}

/**
 * Parses free-text measures such as "1 1/2 cups", "200g", "½ tsp" or "2 x 400g".
 * Ranges use the upper bound, so that nobody runs short.
 */
export function parseMeasure(input: string): ParsedMeasure {
  const original = input.trim();
  let rest = original
    .replace(/[½⅓⅔¼¾⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞]/g, (char) => ` ${VULGAR[char]} `)
    .replace(/⁄/g, '/')
    .replace(/\s+/g, ' ')
    .trim();

  let factor = 1;
  const multiplier = MULTIPLIER.exec(rest);
  if (multiplier) {
    factor = parseNumber(multiplier[1]!);
    rest = rest.slice(multiplier[0].length);
  }

  const number = LEADING.exec(rest);
  let quantity: number | null = null;
  if (number) {
    quantity = factor * parseNumber(number[2] ?? number[1]!);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      return { quantity: null, unit: null, note: original || null };
    }
    rest = rest.slice(number[0].length);
  }

  let unit: string | null = null;
  const word = /^(fl\.?\s*oz|fluid ounces?|\p{L}+)\.?(?!\p{L})\s*/iu.exec(rest);
  if (word) {
    const candidate = canonicalUnit(word[1]!.replace(/^fl\.?\s*oz$/i, 'fl oz'));
    if (candidate && isKnownUnit(candidate)) {
      unit = candidate;
      rest = rest.slice(word[0].length);
    }
  }

  // "Pinch" means one pinch, but a bare "g" or "cup" has no usable amount.
  if (quantity === null && unit !== null) {
    if (COUNT_UNITS.has(unit)) quantity = 1;
    else return { quantity: null, unit: null, note: original };
  }

  const note = rest.replace(/^[\s,;/-]+/, '').replace(/^of\b\s*/i, '').trim();
  return { quantity, unit, note: note || null };
}

// ---------------------------------------------------------------------------
// Aggregation

export interface Amount {
  name: string;
  quantity: number | null;
  unit: string | null;
  category: string;
  recipeId: string;
}

export interface AggregatedItem {
  genKey: string;
  name: string;
  quantity: number | null;
  unit: string | null;
  category: string;
  recipeIds: string[];
}

export function roundQuantity(value: number): number {
  if (value >= 1) return Math.round(value * 100) / 100;
  return Math.max(Math.round(value * 1000) / 1000, 0.001);
}

function unitFamily(unit: string | null): string {
  if (unit !== null && isMass(unit)) return 'mass';
  if (unit !== null && isVolume(unit)) return 'volume';
  return `count:${unit ?? ''}`;
}

/** Totals the amounts in one unit family, choosing the display unit. */
function total(family: string, amounts: Amount[]): { quantity: number; unit: string | null } {
  const units = new Set(amounts.map((amount) => amount.unit));
  const [first] = units;
  if (units.size === 1) {
    const sum = amounts.reduce((acc, amount) => acc + amount.quantity!, 0);
    return { quantity: roundQuantity(sum), unit: first ?? null };
  }
  const byMass = family === 'mass';
  const factors = byMass ? MASS : VOLUME;
  const base = amounts.reduce((acc, amount) => acc + amount.quantity! * factors[amount.unit!]!, 0);
  return base >= 1000
    ? { quantity: roundQuantity(base / 1000), unit: byMass ? 'kg' : 'l' }
    : { quantity: roundQuantity(base), unit: byMass ? 'g' : 'ml' };
}

/**
 * Merges amounts by normalized name and unit family. Amounts without a quantity
 * ("to taste") join an existing line for that ingredient, or form a single line
 * without a quantity if there is none.
 */
export function aggregate(amounts: Amount[]): AggregatedItem[] {
  const byName = new Map<string, Amount[]>();
  for (const raw of amounts) {
    const amount = { ...raw, unit: canonicalUnit(raw.unit) };
    const key = normalizeName(amount.name);
    const group = byName.get(key);
    if (group) group.push(amount);
    else byName.set(key, [amount]);
  }

  const items: AggregatedItem[] = [];
  for (const [nameKey, group] of byName) {
    const unquantified = group.filter((amount) => amount.quantity === null);
    const families = new Map<string, Amount[]>();
    for (const amount of group) {
      if (amount.quantity === null) continue;
      const family = unitFamily(amount.unit);
      const members = families.get(family);
      if (members) members.push(amount);
      else families.set(family, [amount]);
    }

    const build = (
      family: string,
      members: Amount[],
      sum: { quantity: number | null; unit: string | null },
    ): AggregatedItem => ({
      genKey: `${nameKey}|${family}`,
      name: members[0]!.name.trim(),
      ...sum,
      category: members[0]!.category,
      recipeIds: [...new Set(members.map((member) => member.recipeId))],
    });

    if (families.size === 0) {
      items.push(build('any', unquantified, { quantity: null, unit: null }));
      continue;
    }
    let isFirst = true;
    for (const [family, members] of families) {
      const contributors = isFirst ? [...members, ...unquantified] : members;
      items.push(build(family, contributors, total(family, members)));
      isFirst = false;
    }
  }
  return items;
}
