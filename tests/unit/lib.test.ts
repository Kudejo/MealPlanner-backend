import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.js';
import { openDatabase, migrate } from '../../src/db/index.js';
import { migrations } from '../../src/db/migrations.js';
import { categorize } from '../../src/lib/categories.js';
import { addDays, isValidDate, mondayOf, weekDates } from '../../src/lib/dates.js';
import { normalizeName, singularize } from '../../src/lib/text.js';
import { aggregate, canonicalUnit, parseMeasure, type Amount } from '../../src/lib/units.js';

describe('config', () => {
  it('requires a strong JWT_SECRET in production only', () => {
    expect(() => loadConfig({ NODE_ENV: 'production' })).toThrow(/JWT_SECRET/);
    expect(() => loadConfig({ NODE_ENV: 'production', JWT_SECRET: 'short' })).toThrow(/JWT_SECRET/);
    expect(loadConfig({ NODE_ENV: 'production', JWT_SECRET: 'x'.repeat(32) }).port).toBe(3000);
    expect(loadConfig({ PORT: '', APP_URL: 'https://a.test/' })).toMatchObject({
      port: 3000, appUrl: 'https://a.test',
    });
    expect(() => loadConfig({ PORT: 'abc' })).toThrow(/PORT/);
  });
});

describe('migrations', () => {
  it('tracks user_version, enables foreign keys and is re-runnable', () => {
    const db = openDatabase(':memory:');
    expect(db.pragma('user_version', { simple: true })).toBe(migrations.length);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(() => migrate(db)).not.toThrow();
    expect(db.prepare('SELECT 1')).toBe(db.prepare('SELECT 1'));
    db.pragma('user_version = 999');
    expect(() => migrate(db)).toThrow(/newer/);
  });
});

describe('dates', () => {
  it('validates and snaps to Monday', () => {
    expect(isValidDate('2024-02-29')).toBe(true);
    expect(isValidDate('2025-02-29')).toBe(false);
    expect(isValidDate('2025-1-1')).toBe(false);
    expect(mondayOf('2025-06-02')).toBe('2025-06-02');
    expect(mondayOf('2025-06-08')).toBe('2025-06-02');
    expect(mondayOf('2025-01-01')).toBe('2024-12-30');
    expect(addDays('2025-12-31', 1)).toBe('2026-01-01');
    expect(weekDates('2025-06-02')).toHaveLength(7);
  });
});

describe('text', () => {
  it.each([
    ['tomatoes', 'tomato'], ['berries', 'berry'], ['leaves', 'leaf'], ['olives', 'olive'],
    ['cloves', 'clove'], ['radishes', 'radish'], ['peaches', 'peach'], ['cookies', 'cookie'],
    ['eggs', 'egg'], ['hummus', 'hummus'], ['couscous', 'couscous'], ['asparagus', 'asparagus'],
    ['molasses', 'molasses'], ['lemongrass', 'lemongrass'], ['slices', 'slice'], ['peas', 'pea'],
    ['constructor', 'constructor'],
  ])('singularizes %s', (plural, singular) => expect(singularize(plural)).toBe(singular));

  it('normalizes names', () => {
    expect(normalizeName('  Cherry   Tomatoes ')).toBe('cherry tomato');
    expect(normalizeName('All-Purpose Flour')).toBe('all purpose flour');
    expect(normalizeName('Jalapeños')).toBe('jalapeno');
    expect(normalizeName('🍞')).toBe('🍞');
  });
});

describe('units', () => {
  it.each([
    ['Cups', 'cup'], ['Tbsp.', 'tbsp'], ['T', 'tbsp'], ['t', 'tsp'], ['lbs', 'lb'], ['grams', 'g'],
    ['Tins', 'can'], ['cloves', 'clove'], ['', null], ['L', 'l'], ['sachets', 'sachet'],
    ['constructor', 'constructor'],
  ])('canonicalizes %s', (unit, expected) => expect(canonicalUnit(unit)).toBe(expected));

  it.each([
    ['1 1/2 cups', 1.5, 'cup', null],
    ['200g', 200, 'g', null],
    ['½ tsp', 0.5, 'tsp', null],
    ['1½ tbsp', 1.5, 'tbsp', null],
    ['1⁄4 cup', 0.25, 'cup', null],
    ['1-2 tbsp', 2, 'tbsp', null],
    ['2 to 3 cloves', 3, 'clove', null],
    ['2 x 400g', 800, 'g', null],
    ['1,5 l', 1.5, 'l', null],
    ['1,000 ml', 1000, 'ml', null],
    ['8 fl. oz', 8, 'fl oz', null],
    ['3 chopped', 3, null, 'chopped'],
    ['2 large', 2, null, 'large'],
    ['250ml/9fl oz', 250, 'ml', '9fl oz'],
    ['2', 2, null, null],
    ['Pinch', 1, 'pinch', null],
    ['1 clove peeled', 1, 'clove', 'peeled'],
    ['To taste', null, null, 'To taste'],
    ['1/0 cup', null, null, '1/0 cup'],
    ['', null, null, null],
  ])('parses "%s"', (input, quantity, unit, note) =>
    expect(parseMeasure(input)).toEqual({ quantity, unit, note }),
  );
});

describe('aggregate', () => {
  const amount = (name: string, quantity: number | null, unit: string | null, recipeId = 'r1'): Amount => ({
    name, quantity, unit, recipeId, category: 'other',
  });
  const totals = (...amounts: Amount[]) =>
    aggregate(amounts).map(({ name, quantity, unit }) => [name, quantity, unit]);

  it('keeps the original unit when only one is used', () => {
    expect(totals(amount('Onion', 1, null), amount('onions', 2, null))).toEqual([['Onion', 3, null]]);
    expect(totals(amount('milk', 1, 'cup'), amount('Milk', 0.5, 'cups'))).toEqual([['milk', 1.5, 'cup']]);
    expect(totals(amount('flour', 900, 'g'), amount('flour', 600, 'g'))).toEqual([['flour', 1500, 'g']]);
  });

  it('converts mixed units within a family', () => {
    expect(totals(amount('flour', 500, 'g'), amount('flour', 1, 'kg'))).toEqual([['flour', 1.5, 'kg']]);
    expect(totals(amount('oil', 1, 'tbsp'), amount('oil', 1, 'tsp'))).toEqual([['oil', 19.72, 'ml']]);
  });

  it('keeps different families and count units apart', () => {
    expect(
      totals(amount('garlic', 2, 'clove'), amount('garlic', 1, 'head'), amount('garlic', 3, 'cloves')),
    ).toEqual([['garlic', 5, 'clove'], ['garlic', 1, 'head']]);
  });

  it('merges unquantified amounts without breaking totals', () => {
    const [salt, ...others] = aggregate([
      amount('salt', null, null, 'r1'), amount('salt', 1, 'tsp', 'r2'), amount('Salt', 1, 'tsp', 'r3'),
    ]);
    expect(others).toEqual([]);
    expect(salt).toMatchObject({ quantity: 2, unit: 'tsp', genKey: 'salt|volume' });
    expect(salt!.recipeIds.sort()).toEqual(['r1', 'r2', 'r3']);
    expect(totals(amount('salt', null, null), amount('salt', null, 'pinch'))).toEqual([['salt', null, null]]);
  });
});

describe('categorize', () => {
  it.each([
    ['Cherry tomatoes', 'produce'], ['chicken thighs', 'meat & fish'], ['chicken stock', 'pantry'],
    ['coconut milk', 'pantry'], ['whole milk', 'dairy & eggs'], ['eggs', 'dairy & eggs'],
    ['tomato paste', 'pantry'], ['black pepper', 'spices & condiments'], ['red bell pepper', 'produce'],
    ['frozen peas', 'frozen'], ['naan', 'bakery'], ['orange juice', 'drinks'],
    ['toilet paper', 'household'], ['peanut butter', 'pantry'], ['soy sauce', 'spices & condiments'],
    ['xyzzy', 'other'],
  ])('%s -> %s', (name, category) => expect(categorize(name)).toBe(category));
});
