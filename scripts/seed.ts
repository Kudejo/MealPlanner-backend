/**
 * Creates a demo household through the real API, so that the data passes the
 * same validation as any client's. Run with `npm run seed`.
 */
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDatabase } from '../src/db/index.js';
import { addDays, mondayOf, today } from '../src/lib/dates.js';
import { TheMealDbProvider } from '../src/modules/recipes/provider.js';

if (existsSync('.env')) process.loadEnvFile('.env');
if (process.env.NODE_ENV === 'production') {
  throw new Error('Refusing to seed demo accounts with a known password in production');
}

const PASSWORD = 'demo-password';
const ROOMMATES = [
  { name: 'Maya', email: 'maya@example.com', need: { type: 'diet', name: 'vegetarian' } },
  { name: 'Leo', email: 'leo@example.com', need: { type: 'allergy', name: 'peanuts' } },
  { name: 'Sam', email: 'sam@example.com', need: { type: 'dislike', name: 'mushrooms' } },
] as const;

type IngredientTuple = [name: string, quantity?: number, unit?: string];
const recipe = (
  title: string, servings: number, prepMinutes: number, cookMinutes: number,
  ingredients: IngredientTuple[],
) => ({
  title, servings, prepMinutes, cookMinutes,
  ingredients: ingredients.map(([name, quantity, unit]) => ({ name, quantity, unit })),
});

const RECIPES = [
  recipe('Chickpea coconut curry', 4, 10, 25, [
    ['chickpeas', 2, 'can'], ['coconut milk', 1, 'can'], ['onion', 1], ['garlic', 3, 'clove'],
    ['curry powder', 2, 'tbsp'], ['spinach', 200, 'g'], ['basmati rice', 300, 'g'], ['salt'],
  ]),
  recipe('Spaghetti al pomodoro', 4, 5, 20, [
    ['spaghetti', 400, 'g'], ['chopped tomatoes', 2, 'can'], ['garlic', 4, 'clove'],
    ['olive oil', 3, 'tbsp'], ['basil', 1, 'bunch'], ['parmesan', 60, 'g'], ['salt'],
  ]),
  recipe('Mushroom risotto', 4, 10, 35, [
    ['risotto rice', 320, 'g'], ['mushrooms', 400, 'g'], ['vegetable stock', 1.2, 'l'], ['onion', 1],
    ['butter', 50, 'g'], ['parmesan', 80, 'g'],
  ]),
  recipe('Peanut noodles', 2, 10, 10, [
    ['rice noodles', 200, 'g'], ['peanut butter', 4, 'tbsp'], ['soy sauce', 2, 'tbsp'], ['lime', 1],
    ['carrots', 2], ['spring onions', 3],
  ]),
  recipe('Roast chicken and potatoes', 4, 15, 75, [
    ['whole chicken', 1.5, 'kg'], ['potatoes', 1, 'kg'], ['carrots', 4], ['olive oil', 2, 'tbsp'],
    ['rosemary', 2, 'sprig'], ['salt'],
  ]),
  recipe('Shakshuka', 2, 10, 20, [
    ['eggs', 4], ['chopped tomatoes', 1, 'can'], ['red bell pepper', 1], ['onion', 1],
    ['cumin', 1, 'tsp'], ['feta', 100, 'g'],
  ]),
  recipe('Banana pancakes', 2, 5, 15, [
    ['bananas', 2], ['eggs', 2], ['plain flour', 150, 'g'], ['milk', 200, 'ml'],
    ['maple syrup', 2, 'tbsp'],
  ]),
  recipe('Black bean tacos', 3, 15, 10, [
    ['black beans', 2, 'can'], ['corn tortillas', 9], ['avocado', 2], ['lime', 1], ['cilantro', 1, 'bunch'],
    ['cheddar', 100, 'g'], ['cumin', 2, 'tsp'],
  ]),
];

const [MAYA, LEO, SAM] = [0, 1, 2];
/** [day offset, meal, recipe index, cook, attendees (omitted = everyone)] */
const MENU: [number, string, number, number, number[]?][] = [
  [0, 'dinner', 0, MAYA!],
  [1, 'dinner', 1, LEO!],
  [2, 'dinner', 2, MAYA!, [MAYA!, LEO!]],
  [3, 'dinner', 7, SAM!],
  [4, 'lunch', 3, MAYA!, [MAYA!, SAM!]],
  [4, 'dinner', 5, SAM!],
  [5, 'breakfast', 6, LEO!],
  [6, 'dinner', 4, SAM!],
];

const config = loadConfig();
const db = openDatabase(config.databasePath);
if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(ROOMMATES[0].email)) {
  console.log(`Demo data already exists in ${config.databasePath}; nothing to do.`);
  process.exit(0);
}

const app = createApp({ db, config, recipeProvider: new TheMealDbProvider(config.mealDbBaseUrl) });
const server = app.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

async function post<T>(path: string, body: object, token?: string): Promise<T> {
  const response = await fetch(base + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`POST ${path}: ${response.status} ${await response.text()}`);
  return (await response.json()) as T;
}

try {
  const users: { id: string; token: string }[] = [];
  for (const { name, email, need } of ROOMMATES) {
    const { token, user } = await post<{ token: string; user: { id: string } }>('/auth/register', {
      name, email, password: PASSWORD,
    });
    await post('/me/dietary-needs', need, token);
    users.push({ id: user.id, token });
  }
  const [owner, ...others] = users;
  const token = owner!.token;

  const { household } = await post<{ household: { id: string } }>(
    '/households', { name: 'Demo Flat' }, token,
  );
  const home = `/households/${household.id}`;
  const { invite } = await post<{ invite: { code: string } }>(`${home}/invites`, { maxUses: 2 }, token);
  for (const user of others) await post(`/invites/${invite.code}/accept`, {}, user.token);

  const recipeIds: string[] = [];
  for (const body of RECIPES) {
    const created = await post<{ recipe: { id: string } }>(`${home}/recipes`, body, token);
    recipeIds.push(created.recipe.id);
  }

  const monday = mondayOf(today());
  for (const [day, mealType, recipeIndex, cook, attendees] of MENU) {
    await post(`${home}/menu`, {
      date: addDays(monday, day),
      mealType,
      recipeId: recipeIds[recipeIndex],
      cookId: users[cook]!.id,
      attendeeIds: attendees?.map((index) => users[index]!.id) ?? null,
    }, token);
  }
  const { shoppingList } = await post<{ shoppingList: { itemCount: number } }>(
    `${home}/shopping-lists/generate`, { week: monday }, token,
  );

  console.log(`Seeded ${config.databasePath}
  Household:     Demo Flat (${household.id})
  Week:          ${monday}, ${MENU.length} meals, ${shoppingList.itemCount} shopping items
  Accounts:      ${ROOMMATES.map((roommate) => roommate.email).join(', ')}
  Password:      ${PASSWORD}`);
} finally {
  server.closeAllConnections();
  server.close();
  db.close();
}
