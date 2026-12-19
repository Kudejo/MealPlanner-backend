import { beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp, type TestUser } from './helpers.js';

interface Item {
  id: string;
  name: string;
  quantity: number | null;
  unit: string | null;
  [key: string]: unknown;
}

const MONDAY = '2025-06-02';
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

const plan = async (body: object) =>
  (await t
    .as(ana, 'post', `/households/${id}/menu`, { date: MONDAY, mealType: 'dinner', ...body })
    .expect(201)).body.entry;

describe('menu', () => {
  it('returns the week around any date, with issues for attendees only', async () => {
    await t.as(ben, 'post', '/me/dietary-needs', { type: 'diet', name: 'vegetarian' }).expect(201);
    const recipeId = await t.recipe(ana, id, 'Steak', [{ name: 'beef steak' }]);
    await plan({ recipeId, date: '2025-06-08', cookId: ana.id });
    await plan({ recipeId, date: '2025-06-08', mealType: 'lunch', attendeeIds: [ana.id] });
    await plan({ title: 'Next week', date: '2025-06-09' });

    const { body } = await t.as(ana, 'get', `/households/${id}/menu?week=2025-06-05`).expect(200);
    expect(body).toMatchObject({ weekStart: MONDAY, weekEnd: '2025-06-08' });
    expect(body.days).toHaveLength(7);
    const [lunch, dinner, ...rest] = body.days[6].entries;
    expect(rest).toEqual([]);
    expect(lunch).toMatchObject({ mealType: 'lunch', servings: 1, dietaryIssues: [] });
    expect(dinner).toMatchObject({
      servings: 2, attendeeIds: null, cook: { userId: ana.id, name: 'Ana' },
      recipe: { id: recipeId, title: 'Steak' },
      dietaryIssues: [{ severity: 'conflict', userId: ben.id, ingredients: ['beef steak'] }],
    });
    expect(dinner.attendees).toHaveLength(2);
    await t.as(ana, 'get', `/households/${id}/menu?week=2025-02-30`).expect(400);
  });

  it('validates people, dates and recipes', async () => {
    const stranger = await t.register('Cleo');
    const post = (body: object) =>
      t.as(ana, 'post', `/households/${id}/menu`, { date: MONDAY, mealType: 'dinner', title: 'X', ...body });
    await post({ cookId: stranger.id }).expect(400);
    await post({ attendeeIds: [ana.id, stranger.id] }).expect(400);
    await post({ attendeeIds: [] }).expect(400);
    await post({ date: '2025-02-30' }).expect(400);
    await post({ recipeId: 'nope' }).expect(400);
    await post({ title: undefined }).expect(400);
  });

  it('patches entries and keeps the title after the recipe is deleted', async () => {
    const recipeId = await t.recipe(ana, id, 'Dal', [{ name: 'lentils' }]);
    const entry = await plan({ recipeId });
    const path = `/households/${id}/menu/${entry.id}`;
    const fewer = await t.as(ben, 'patch', path, { attendeeIds: [ben.id] }).expect(200);
    expect(fewer.body.entry).toMatchObject({ servings: 1, title: 'Dal' });
    await t.as(ben, 'patch', path, { servings: 6 }).expect(200);
    const everyone = await t.as(ben, 'patch', path, { attendeeIds: null }).expect(200);
    expect(everyone.body.entry.servings).toBe(6);
    await t.as(ana, 'delete', `/households/${id}/recipes/${recipeId}`).expect(204);
    const week = await t.as(ana, 'get', `/households/${id}/menu?week=${MONDAY}`).expect(200);
    expect(week.body.days[0].entries[0]).toMatchObject({ title: 'Dal', recipeId: null, recipe: null });
    await t.as(ana, 'delete', path).expect(204);
    await t.as(ana, 'delete', path).expect(404);
  });
});

describe('shopping', () => {
  const generate = async (status = 200) =>
    (await t
      .as(ana, 'post', `/households/${id}/shopping-lists/generate`, { week: '2025-06-04' })
      .expect(status)).body;
  const itemsOf = (list: { categories: { items: Item[] }[] }): Item[] =>
    list.categories.flatMap((section) => section.items);
  const find = (list: { categories: { items: Item[] }[] }, name: string): Item => {
    const item = itemsOf(list).find((candidate) => candidate.name === name);
    if (!item) throw new Error(`No item named ${name}`);
    return item;
  };

  it('scales, merges units and groups by aisle', async () => {
    const pasta = await t.recipe(ana, id, 'Pasta', [
      { name: 'Spaghetti', quantity: 200, unit: 'g' },
      { name: 'tomatoes', quantity: 3 },
      { name: 'garlic', quantity: 2, unit: 'cloves' },
      { name: 'salt' },
      { name: 'olive oil', quantity: 1, unit: 'tbsp' },
    ]);
    const salad = await t.recipe(ana, id, 'Salad', [
      { name: 'Tomato', quantity: 1 },
      { name: 'spaghetti', quantity: 1, unit: 'kg' },
      { name: 'garlic', quantity: 1, unit: 'clove' },
      { name: 'salt', quantity: 1, unit: 'tsp' },
      { name: 'olive oil', quantity: 2, unit: 'tbsp' },
    ]);
    await plan({ recipeId: pasta, servings: 4 });
    await plan({ recipeId: salad, servings: 1, date: '2025-06-08' });
    await plan({ recipeId: salad, date: '2025-06-09' });
    await plan({ title: 'Takeaway' });

    const { shoppingList, summary } = await generate(201);
    expect(shoppingList).toMatchObject({ weekStart: MONDAY, itemCount: 5, checkedCount: 0 });
    expect(summary.added).toBe(5);
    expect(itemsOf(shoppingList).map((i) => [i.name, i.quantity, i.unit, i.category])).toEqual([
      ['tomatoes', 6.5, null, 'produce'],
      ['garlic', 4.5, 'clove', 'produce'],
      ['Spaghetti', 900, 'g', 'pantry'],
      ['olive oil', 3, 'tbsp', 'pantry'],
      ['salt', 0.5, 'tsp', 'spices & condiments'],
    ]);
    expect(find(shoppingList, 'salt').recipeIds).toHaveLength(2);
  });

  it('regenerates without losing manual items, edits, checks or assignments', async () => {
    const recipeId = await t.recipe(ana, id, 'Stew', [
      { name: 'carrot', quantity: 2 },
      { name: 'potato', quantity: 4 },
      { name: 'onion', quantity: 1 },
      { name: 'leek', quantity: 1 },
    ]);
    const entry = await plan({ recipeId });
    const { shoppingList } = await generate(201);
    const items = `/shopping-lists/${shoppingList.id}/items`;
    const patch = (name: string, body: object) =>
      t.as(ben, 'patch', `${items}/${find(shoppingList, name).id}`, body).expect(200);
    await patch('carrot', { checked: true, assignedTo: ben.id });
    await patch('potato', { quantity: 10 });
    await t.as(ana, 'post', items, { name: 'Bin bags' }).expect(201);

    const unchanged = await generate();
    expect(unchanged.shoppingList.id).toBe(shoppingList.id);
    expect(unchanged.summary).toEqual({ added: 0, updated: 0, removed: 0, keptEdited: 1 });

    await t.as(ana, 'patch', `/households/${id}/menu/${entry.id}`, { servings: 4 }).expect(200);
    const doubled = (await generate()).shoppingList;
    expect(find(doubled, 'carrot')).toMatchObject({
      quantity: 4, checked: true, checkedBy: ben.id, assignedTo: ben.id, edited: false,
    });
    expect(find(doubled, 'potato')).toMatchObject({ quantity: 10, edited: true });
    expect(find(doubled, 'onion').quantity).toBe(2);
    expect(find(doubled, 'Bin bags')).toMatchObject({ source: 'manual', category: 'household' });

    await t.as(ana, 'delete', `/households/${id}/menu/${entry.id}`).expect(204);
    const emptied = await generate();
    expect(emptied.summary.removed).toBe(2);
    expect(itemsOf(emptied.shoppingList).map((i) => i.name).sort()).toEqual(['Bin bags', 'carrot', 'potato']);
  });

  it('edits lists and items', async () => {
    const lists = `/households/${id}/shopping-lists`;
    const created = await t.as(ana, 'post', lists, { name: 'Party', weekStart: '2025-06-04' }).expect(201);
    expect(created.body.shoppingList.weekStart).toBe(MONDAY);
    await t.as(ana, 'post', lists, { name: 'Dup', weekStart: MONDAY }).expect(409);
    const list = `/shopping-lists/${created.body.shoppingList.id}`;

    const milk = (await t.as(ana, 'post', `${list}/items`, { name: 'Milk', quantity: 2, unit: 'Litres' })
      .expect(201)).body.item;
    expect(milk).toMatchObject({ unit: 'l', category: 'dairy & eggs', source: 'manual', checked: false });
    const path = `${list}/items/${milk.id}`;
    const edited = await t.as(ben, 'patch', path, {
      name: 'Oat drink', quantity: null, unit: null, category: 'drinks', notes: 'barista', checked: true,
    }).expect(200);
    expect(edited.body.item).toMatchObject({
      name: 'Oat drink', quantity: null, unit: null, category: 'drinks', notes: 'barista',
      checked: true, checkedBy: ben.id,
    });
    const unchecked = await t.as(ana, 'patch', path, { checked: false }).expect(200);
    expect(unchecked.body.item).toMatchObject({ checkedBy: null, notes: 'barista' });

    await t.as(ana, 'patch', path, {}).expect(400);
    await t.as(ana, 'patch', path, { quantity: -1 }).expect(400);
    await t.as(ana, 'patch', path, { category: 'toys' }).expect(400);
    await t.as(ana, 'patch', path, { assignedTo: 'stranger' }).expect(400);

    await t.as(ana, 'post', `${list}/items`, { name: 'Bread' }).expect(201);
    await t.as(ana, 'patch', path, { checked: true }).expect(200);
    const cleared = await t.as(ana, 'post', `${list}/clear-checked`).expect(200);
    expect(cleared.body.removed).toBe(1);
    await t.as(ana, 'get', path).expect(404);
    const renamed = await t.as(ana, 'patch', list, { name: 'BBQ' }).expect(200);
    expect(renamed.body.shoppingList).toMatchObject({ name: 'BBQ', itemCount: 1 });
    expect((await t.as(ana, 'get', lists)).body.shoppingLists).toMatchObject([{ name: 'BBQ', itemCount: 1 }]);
    await t.as(ana, 'delete', list).expect(204);
    await t.as(ana, 'get', list).expect(404);
  });
});
