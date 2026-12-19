import { describe, expect, it } from 'vitest';
import { checkCompatibility, effectiveTags, matchNeed, normalizeDiet } from '../../src/lib/diet.js';

const has = (tag: string, ...ingredients: string[]) => effectiveTags(ingredients, []).includes(tag);

describe('inferred diets', () => {
  it.each([
    ['dairy-free', 'coconut milk'],
    ['dairy-free', 'Peanut butter'],
    ['dairy-free', 'butter beans'],
    ['dairy-free', 'butternut squash'],
    ['dairy-free', 'cream of tartar'],
    ['dairy-free', 'dairy-free cream cheese'],
    ['dairy-free', 'vegan butter'],
    ['nut-free', 'nutmeg'],
    ['nut-free', 'butternut squash'],
    ['nut-free', 'coconut'],
    ['nut-free', 'doughnuts'],
    ['nut-free', 'water chestnuts'],
    ['nut-free', 'nutritional yeast'],
    ['egg-free', 'eggplant'],
    ['egg-free', 'Eggplants'],
    ['egg-free', 'vegan mayonnaise'],
    ['egg-free', 'egg-free noodles'],
    ['gluten-free', 'rice flour'],
    ['gluten-free', 'gluten-free self raising flour'],
    ['gluten-free', 'buckwheat'],
    ['gluten-free', 'corn tortillas'],
    ['gluten-free', 'rice noodles'],
    ['vegetarian', 'goat cheese'],
    ['vegetarian', 'oyster mushrooms'],
    ['vegetarian', 'vegetarian sausages'],
    ['vegetarian', 'eggs'],
    ['pescatarian', 'salmon steak'],
    ['pescatarian', 'crab meat'],
    ['vegan', 'honeydew melon'],
  ])('%s allows %s', (tag, ingredient) => expect(has(tag, ingredient)).toBe(true));

  it.each([
    ['dairy-free', 'milk'],
    ['dairy-free', 'Parmesan'],
    ['dairy-free', 'crème fraîche'],
    ['dairy-free', 'coconut milk or cream'],
    ['dairy-free', 'vegan or regular butter'],
    ['dairy-free', 'lactose-free milk'],
    ['nut-free', 'almonds'],
    ['nut-free', 'pine nuts'],
    ['nut-free', 'peanut butter'],
    ['nut-free', 'almond milk'],
    ['egg-free', 'large eggs'],
    ['egg-free', 'mayonnaise'],
    ['gluten-free', 'plain flour'],
    ['gluten-free', 'spaghetti'],
    ['gluten-free', 'soy sauce'],
    ['gluten-free', 'rice flour and wheat flour'],
    ['vegetarian', 'chicken stock'],
    ['vegetarian', 'fish sauce'],
    ['vegetarian', 'prawns'],
    ['pescatarian', 'bacon'],
    ['vegan', 'honey'],
    ['vegan', 'eggs'],
  ])('%s rejects %s', (tag, ingredient) => expect(has(tag, ingredient)).toBe(false));

  it('infers nothing from an empty ingredient list', () => {
    expect(effectiveTags([], [])).toEqual([]);
    expect(effectiveTags([], ['vegan'])).toEqual(['vegan']);
  });
});

describe('declared diets', () => {
  it('needs halal and kosher to be declared', () => {
    expect(has('halal', 'rice')).toBe(false);
    expect(effectiveTags(['rice'], ['Halal', 'kosher'])).toEqual(
      expect.arrayContaining(['halal', 'kosher']),
    );
  });

  it.each([
    ['halal', 'bacon', false],
    ['halal', 'white wine', false],
    ['halal', 'red wine vinegar', true],
    ['halal', 'turkey bacon', true],
    ['halal', 'ginger beer', true],
    ['kosher', 'prawns', false],
    ['kosher', 'pork shoulder', false],
    ['kosher', 'red wine', true],
  ])('%s with %s -> %s', (tag, ingredient, expected) =>
    expect(effectiveTags([ingredient], [tag]).includes(tag)).toBe(expected),
  );

  it('drops declared tags that the ingredients contradict, but keeps custom ones', () => {
    const tags = effectiveTags(['beef'], ['vegetarian', 'low carb']);
    expect(tags).not.toContain('vegetarian');
    expect(tags).toContain('low-carb');
  });

  it('normalizes diet names', () => {
    expect(normalizeDiet(' Gluten Free ')).toBe('gluten-free');
    expect(normalizeDiet('Coeliac')).toBe('gluten-free');
  });
});

describe('matchNeed', () => {
  it('expands groups', () => {
    expect(matchNeed('Dairy', ['cheddar', 'coconut milk'])).toEqual(['cheddar']);
    expect(matchNeed('nuts', ['cashews', 'peanuts', 'nutmeg'])).toEqual(['cashews', 'peanuts']);
    expect(matchNeed('tree nuts', ['cashews', 'peanuts'])).toEqual(['cashews']);
    expect(matchNeed('peanuts', ['cashew nuts', 'satay sauce', 'mixed nuts'])).toEqual([
      'satay sauce', 'mixed nuts',
    ]);
    expect(matchNeed('gluten', ['couscous', 'rice'])).toEqual(['couscous']);
    expect(matchNeed('shellfish', ['prawns', 'cod'])).toEqual(['prawns']);
    expect(matchNeed('soy', ['tofu', 'tamari'])).toEqual(['tofu', 'tamari']);
    expect(matchNeed('sesame allergy', ['tahini', "za'atar"])).toEqual(['tahini', "za'atar"]);
  });

  it('matches anything else as whole words', () => {
    expect(matchNeed('mushrooms', ['Button mushroom', 'onion'])).toEqual(['Button mushroom']);
    expect(matchNeed('corn', ['peppercorns', 'sweet corn'])).toEqual(['sweet corn']);
    expect(matchNeed('constructor', ['rice'])).toEqual([]);
  });
});

describe('checkCompatibility', () => {
  const need = (type: 'diet' | 'allergy' | 'dislike', name: string) => ({
    userId: 'u1', userName: 'Ana', type, name,
  });

  it('reports diets and allergies as conflicts', () => {
    const result = checkCompatibility(
      ['chicken', 'peanuts'], [], [need('diet', 'vegetarian'), need('allergy', 'peanuts')],
    );
    expect(result.compatible).toBe(false);
    expect(result.issues.map((i) => [i.severity, i.ingredients])).toEqual([
      ['conflict', ['chicken']],
      ['conflict', ['peanuts']],
    ]);
  });

  it('reports dislikes as warnings that stay compatible', () => {
    const result = checkCompatibility(['mushrooms'], [], [need('dislike', 'mushroom')]);
    expect(result.compatible).toBe(true);
    expect(result.issues[0]?.severity).toBe('warning');
  });

  it('treats an undeclared halal recipe as a conflict', () => {
    expect(checkCompatibility(['rice'], [], [need('diet', 'halal')]).compatible).toBe(false);
    expect(checkCompatibility(['rice'], ['halal'], [need('diet', 'halal')]).compatible).toBe(true);
  });
});
