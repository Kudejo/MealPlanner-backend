import type { Express } from 'express';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { openDatabase, type Db } from '../src/db/index.js';
import type { ExternalRecipe, RecipeProvider } from '../src/modules/recipes/provider.js';

export const EXTERNAL: ExternalRecipe = {
  externalId: '52772',
  title: 'Teriyaki Chicken',
  category: 'Chicken',
  area: 'Japanese',
  imageUrl: 'https://img.test/1.jpg',
  instructions: 'Cook it.',
  sourceUrl: null,
  ingredients: [
    { name: 'soy sauce', measure: '3/4 cup' },
    { name: 'water', measure: '1 1/2 cups' },
    { name: 'chicken breasts', measure: '200g' },
    { name: 'ground ginger', measure: '½ tsp' },
    { name: 'salt', measure: 'To taste' },
  ],
};

export const mockProvider: RecipeProvider = {
  search: async (query) => (EXTERNAL.title.toLowerCase().includes(query.toLowerCase()) ? [EXTERNAL] : []),
  getById: async (id) => (id === EXTERNAL.externalId ? EXTERNAL : null),
};

export interface TestUser {
  id: string;
  name: string;
  email: string;
  token: string;
}

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

export interface TestApp {
  app: Express;
  db: Db;
  register(name: string): Promise<TestUser>;
  /** Sends an authenticated request to /api<path>. */
  as(user: TestUser, method: Method, path: string, body?: object): request.Test;
  /** Creates a household owned by the first user, with the others joined by invite. */
  household(...users: TestUser[]): Promise<string>;
  recipe(user: TestUser, householdId: string, title: string, ingredients: object[], extra?: object): Promise<string>;
}

export function createTestApp(provider: RecipeProvider = mockProvider): TestApp {
  const db = openDatabase(':memory:');
  const config = { ...loadConfig({ APP_URL: 'https://app.test' }), bcryptRounds: 4 };
  const app = createApp({ db, config, recipeProvider: provider });

  const as: TestApp['as'] = (user, method, path, body) => {
    const test = request(app)[method](`/api${path}`).set('Authorization', `Bearer ${user.token}`);
    return body ? test.send(body) : test;
  };

  return {
    app,
    db,
    as,
    async register(name) {
      const email = `${name.toLowerCase()}@example.com`;
      const res = await request(app)
        .post('/api/auth/register')
        .send({ email, name, password: 'password123' })
        .expect(201);
      return { id: res.body.user.id, name, email, token: res.body.token };
    },
    async household(...users) {
      const [owner, ...others] = users;
      const created = await as(owner!, 'post', '/households', { name: 'Flat 4' }).expect(201);
      const id: string = created.body.household.id;
      if (others.length > 0) {
        const invite = await as(owner!, 'post', `/households/${id}/invites`).expect(201);
        for (const user of others) {
          await as(user, 'post', `/invites/${invite.body.invite.code}/accept`).expect(200);
        }
      }
      return id;
    },
    async recipe(user, householdId, title, ingredients, extra = {}) {
      const res = await as(user, 'post', `/households/${householdId}/recipes`, {
        title, servings: 2, ingredients, ...extra,
      }).expect(201);
      return res.body.recipe.id;
    },
  };
}
