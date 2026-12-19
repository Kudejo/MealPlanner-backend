import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TheMealDbProvider } from '../src/modules/recipes/provider.js';
import { createTestApp, type TestApp, type TestUser } from './helpers.js';

let t: TestApp;
let ana: TestUser;
let ben: TestUser;
let id: string;
beforeEach(async () => {
  t = createTestApp();
  ana = await t.register('Ana');
  ben = await t.register('Ben');
  id = await t.household(ana, ben);
});

describe('recipe CRUD', () => {
  it('creates, patches without losing fields, and deletes', async () => {
    const recipeId = await t.recipe(
      ana, id, 'Soup',
      [{ name: 'Carrots', quantity: 2, unit: 'Cups' }, { name: 'salt' }],
      { prepMinutes: 10, dietTags: ['Low Carb'], description: 'Warm' },
    );
    const path = `/households/${id}/recipes/${recipeId}`;
    const patched = await t.as(ben, 'patch', path, { title: 'Carrot soup' }).expect(200);
    expect(patched.body.recipe).toMatchObject({
      title: 'Carrot soup', description: 'Warm', servings: 2, prepMinutes: 10, totalMinutes: 10,
      declaredDietTags: ['low-carb'],
      ingredients: [
        { name: 'Carrots', quantity: 2, unit: 'cup', category: 'produce' },
        { name: 'salt', quantity: null, unit: null, category: 'spices & condiments' },
      ],
    });
    expect(patched.body.recipe.dietTags).toEqual(expect.arrayContaining(['vegan', 'low-carb']));

    const swapped = await t.as(ana, 'patch', path, { ingredients: [{ name: 'beef' }] }).expect(200);
    expect(swapped.body.recipe.dietTags).not.toContain('vegan');
    await t.as(ana, 'patch', path, {}).expect(400);
    await t.as(ana, 'patch', path, { sourceUrl: 'javascript:alert(1)' }).expect(400);
    await t.as(ana, 'post', `/households/${id}/recipes`, { title: 'X', servings: 1, ingredients: [] }).expect(400);
    await t.as(ana, 'delete', path).expect(204);
    await t.as(ana, 'get', path).expect(404);
  });
});

describe('recipe search', () => {
  beforeEach(async () => {
    await t.recipe(ana, id, 'Beef chili', [{ name: 'minced beef' }, { name: 'tomatoes' }], { cookMinutes: 60 });
    await t.recipe(ana, id, 'Aubergine curry', [{ name: 'eggplant' }, { name: 'coconut milk' }], {
      prepMinutes: 10, cookMinutes: 20,
    });
    await t.recipe(ana, id, 'Satay noodles', [{ name: 'rice noodles' }, { name: 'peanut butter' }], {
      cookMinutes: 15, dietTags: ['halal'],
    });
    await t.recipe(ana, id, 'Mushroom omelette', [{ name: 'eggs' }, { name: 'mushrooms' }]);
  });

  const search = async (query: string) =>
    (await t.as(ana, 'get', `/households/${id}/recipes?${query}`).expect(200)).body;
  const titles = async (query: string): Promise<string[]> =>
    (await search(query)).recipes.map((recipe: { title: string }) => recipe.title);

  it('filters by text, ingredients, tags and time', async () => {
    expect(await titles('q=CURRY')).toEqual(['Aubergine curry']);
    expect(await titles('q=peanut')).toEqual(['Satay noodles']);
    expect(await titles('ingredient=tomato')).toEqual(['Beef chili']);
    expect(await titles('ingredient=eggs,mushroom')).toEqual(['Mushroom omelette']);
    expect(await titles('excludeIngredient=egg')).toEqual(['Aubergine curry', 'Beef chili', 'Satay noodles']);
    expect(await titles('tags=vegan,nut-free')).toEqual(['Aubergine curry']);
    expect(await titles('tags=halal')).toEqual(['Satay noodles']);
    expect(await titles('maxTotalMinutes=30')).toEqual(['Aubergine curry', 'Satay noodles']);
  });

  it('sorts and paginates', async () => {
    expect((await titles('sort=recent'))[0]).toBe('Mushroom omelette');
    expect(await titles('sort=quickest')).toEqual([
      'Satay noodles', 'Aubergine curry', 'Beef chili', 'Mushroom omelette',
    ]);
    const page = await search('limit=1&offset=1');
    expect(page).toMatchObject({ total: 4, limit: 1, offset: 1, recipes: [{ title: 'Beef chili' }] });
    expect(page.recipes[0]).not.toHaveProperty('compatibility');
    await t.as(ana, 'get', `/households/${id}/recipes?limit=0`).expect(400);
  });

  it('filters by compatibility with the household or chosen members', async () => {
    await t.as(ana, 'put', '/me/dietary-needs', {
      dietaryNeeds: [{ type: 'diet', name: 'vegetarian' }, { type: 'dislike', name: 'mushrooms' }],
    }).expect(200);
    await t.as(ben, 'post', '/me/dietary-needs', { type: 'allergy', name: 'peanuts' }).expect(201);

    const household = await search('compatibleFor=household');
    expect(household.recipes.map((r: { title: string }) => r.title)).toEqual([
      'Aubergine curry', 'Mushroom omelette',
    ]);
    // A dislike warns, but does not exclude.
    expect(household.recipes[1].compatibility).toMatchObject({
      compatible: true, issues: [{ severity: 'warning', userName: 'Ana', ingredients: ['mushrooms'] }],
    });
    expect(await titles(`compatibleFor=${ben.id}`)).toEqual([
      'Aubergine curry', 'Beef chili', 'Mushroom omelette',
    ]);

    const all = await search(`compatibleFor=${ana.id},${ben.id}&includeIncompatible=true`);
    expect(all.total).toBe(4);
    expect(all.recipes[1]).toMatchObject({
      title: 'Beef chili',
      compatibility: { compatible: false, issues: [{ severity: 'conflict', need: 'vegetarian' }] },
    });
    await t.as(ana, 'get', `/households/${id}/recipes?compatibleFor=stranger`).expect(400);
    await t.as(ana, 'get', `/households/${id}/recipes?compatibleFor=`).expect(400);
  });
});

describe('external recipes', () => {
  it('searches and imports with parsed measures, once', async () => {
    const found = await t.as(ana, 'get', '/recipes/external?q=teriyaki').expect(200);
    expect(found.body.recipes[0].externalId).toBe('52772');
    await t.as(ana, 'get', '/recipes/external').expect(400);

    const path = `/households/${id}/recipes/import`;
    const { recipe } = (await t.as(ana, 'post', path, { externalId: '52772' }).expect(201)).body;
    expect(recipe).toMatchObject({ title: 'Teriyaki Chicken', servings: 4, externalId: '52772' });
    expect(
      recipe.ingredients.map((i: Record<string, unknown>) => [i.name, i.quantity, i.unit, i.note]),
    ).toEqual([
      ['soy sauce', 0.75, 'cup', null],
      ['water', 1.5, 'cup', null],
      ['chicken breasts', 200, 'g', null],
      ['ground ginger', 0.5, 'tsp', null],
      ['salt', null, null, 'To taste'],
    ]);
    const again = await t.as(ben, 'post', path, { externalId: '52772' }).expect(200);
    expect(again.body).toMatchObject({ alreadyImported: true, recipe: { id: recipe.id } });
    await t.as(ana, 'post', path, { externalId: '1' }).expect(404);
  });
});

describe('TheMealDbProvider', () => {
  afterEach(() => vi.unstubAllGlobals());
  const provider = new TheMealDbProvider('https://meals.test/v1');
  const reply = (body: unknown, status = 200) => {
    const fetchMock = vi.fn(async (_url: string) => new Response(JSON.stringify(body), { status }));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };

  it('maps meals and skips blank ingredient slots', async () => {
    const fetchMock = reply({
      meals: [{
        idMeal: '1', strMeal: 'Dal ', strCategory: 'Vegetarian', strSource: 'javascript:alert(1)',
        strIngredient1: 'Lentils', strMeasure1: '1 cup ', strIngredient2: '', strIngredient3: null,
      }],
    });
    expect(await provider.getById('1')).toMatchObject({
      title: 'Dal', category: 'Vegetarian', sourceUrl: null,
      ingredients: [{ name: 'Lentils', measure: '1 cup' }],
    });
    await provider.search('a&b');
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'https://meals.test/v1/lookup.php?i=1', 'https://meals.test/v1/search.php?s=a%26b',
    ]);
  });

  it('handles empty results and reports failures as 502', async () => {
    reply({ meals: null });
    expect(await provider.search('x')).toEqual([]);
    expect(await provider.getById('x')).toBeNull();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    reply({}, 500);
    await expect(provider.search('x')).rejects.toMatchObject({ status: 502 });
    log.mockRestore();
  });
});
