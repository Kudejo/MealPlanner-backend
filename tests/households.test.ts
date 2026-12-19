import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp, type TestUser } from './helpers.js';

let t: TestApp;
let ana: TestUser;
let ben: TestUser;
let cleo: TestUser;
beforeEach(async () => {
  t = createTestApp();
  ana = await t.register('Ana');
  ben = await t.register('Ben');
  cleo = await t.register('Cleo');
});

describe('households', () => {
  it('lets only the owner rename, delete and remove others', async () => {
    const id = await t.household(ana, ben, cleo);
    await t.as(ben, 'patch', `/households/${id}`, { name: 'X' }).expect(403);
    await t.as(ben, 'delete', `/households/${id}`).expect(403);
    await t.as(ben, 'delete', `/households/${id}/members/${cleo.id}`).expect(403);
    const renamed = await t.as(ana, 'patch', `/households/${id}`, { name: 'Flat 5' }).expect(200);
    expect(renamed.body.household).toMatchObject({ name: 'Flat 5' });
    expect(renamed.body.household.members[0]).toMatchObject({ userId: ana.id, role: 'owner' });
    await t.as(ana, 'delete', `/households/${id}/members/${cleo.id}`).expect(204);
    await t.as(cleo, 'get', `/households/${id}`).expect(404);
    await t.as(ana, 'delete', `/households/${id}`).expect(204);
    await t.as(ana, 'get', `/households/${id}`).expect(404);
  });

  it('makes the owner hand over before leaving, and deletes an emptied household', async () => {
    const id = await t.household(ana, ben);
    await t.as(ana, 'delete', `/households/${id}/members/${ana.id}`).expect(409);
    await t.as(ben, 'post', `/households/${id}/transfer-ownership`, { userId: ben.id }).expect(403);
    await t.as(ana, 'post', `/households/${id}/transfer-ownership`, { userId: cleo.id }).expect(404);
    await t.as(ana, 'post', `/households/${id}/transfer-ownership`, { userId: ben.id }).expect(200);
    await t.as(ana, 'delete', `/households/${id}/members/${ana.id}`).expect(204);
    expect((await t.as(ana, 'get', '/households')).body.households).toEqual([]);
    expect((await t.as(ben, 'get', '/households')).body.households).toMatchObject([
      { id, role: 'owner', memberCount: 1 },
    ]);
    await t.as(ben, 'delete', `/households/${id}/members/${ben.id}`).expect(204);
    expect(t.db.prepare('SELECT COUNT(*) AS n FROM households').get()).toEqual({ n: 0 });
  });

  it('cleans up references to a member who leaves', async () => {
    const id = await t.household(ana, ben);
    const entry = await t.as(ana, 'post', `/households/${id}/menu`, {
      date: '2025-06-02', mealType: 'dinner', title: 'Pizza', cookId: ben.id,
      attendeeIds: [ana.id, ben.id],
    }).expect(201);
    const invite = await t.as(ben, 'post', `/households/${id}/invites`).expect(201);
    const list = await t.as(ana, 'post', `/households/${id}/shopping-lists`, { name: 'L' }).expect(201);
    const items = `/shopping-lists/${list.body.shoppingList.id}/items`;
    const item = await t.as(ana, 'post', items, { name: 'Milk', assignedTo: ben.id }).expect(201);

    await t.as(ben, 'delete', `/households/${id}/members/${ben.id}`).expect(204);

    const week = await t.as(ana, 'get', `/households/${id}/menu?week=2025-06-02`).expect(200);
    expect(week.body.days[0].entries[0]).toMatchObject({
      id: entry.body.entry.id, cookId: null, attendeeIds: [ana.id],
    });
    const after = await t.as(ana, 'get', `${items}/${item.body.item.id}`).expect(200);
    expect(after.body.item.assignedTo).toBeNull();
    await t.as(ben, 'post', `/invites/${invite.body.invite.code}/accept`).expect(410);
  });

  it('aggregates dietary needs by member', async () => {
    const id = await t.household(ana, ben);
    await t.as(ben, 'post', '/me/dietary-needs', { type: 'allergy', name: 'peanuts' }).expect(201);
    const res = await t.as(ana, 'get', `/households/${id}/dietary-needs`).expect(200);
    expect(res.body.members).toEqual([
      { userId: ana.id, name: 'Ana', dietaryNeeds: [] },
      { userId: ben.id, name: 'Ben', dietaryNeeds: [{ type: 'allergy', name: 'peanuts' }] },
    ]);
  });
});

describe('membership isolation', () => {
  it('answers 404 to outsiders on every household-scoped route', async () => {
    const id = await t.household(ana, ben);
    const recipeId = await t.recipe(ana, id, 'Rice', [{ name: 'rice' }]);
    const entry = await t.as(ana, 'post', `/households/${id}/menu`, {
      date: '2025-06-02', mealType: 'lunch', recipeId,
    }).expect(201);
    const generated = await t
      .as(ana, 'post', `/households/${id}/shopping-lists/generate`, { week: '2025-06-02' })
      .expect(201);
    const list = generated.body.shoppingList;
    const invite = await t.as(ana, 'post', `/households/${id}/invites`).expect(201);
    const home = `/households/${id}`;
    const listPath = `/shopping-lists/${list.id}`;
    const itemPath = `${listPath}/items/${list.categories[0].items[0].id}`;
    const routes = [
      ['get', home], ['patch', home], ['delete', home],
      ['delete', `${home}/members/${ben.id}`], ['post', `${home}/transfer-ownership`],
      ['get', `${home}/dietary-needs`],
      ['get', `${home}/invites`], ['post', `${home}/invites`],
      ['delete', `${home}/invites/${invite.body.invite.id}`],
      ['get', `${home}/recipes`], ['post', `${home}/recipes`], ['post', `${home}/recipes/import`],
      ['get', `${home}/recipes/${recipeId}`], ['patch', `${home}/recipes/${recipeId}`],
      ['delete', `${home}/recipes/${recipeId}`],
      ['get', `${home}/menu`], ['post', `${home}/menu`],
      ['patch', `${home}/menu/${entry.body.entry.id}`], ['delete', `${home}/menu/${entry.body.entry.id}`],
      ['get', `${home}/shopping-lists`], ['post', `${home}/shopping-lists`],
      ['post', `${home}/shopping-lists/generate`],
      ['get', listPath], ['patch', listPath], ['delete', listPath],
      ['post', `${listPath}/items`], ['post', `${listPath}/clear-checked`],
      ['get', itemPath], ['patch', itemPath], ['delete', itemPath],
    ] as const;
    for (const [method, path] of routes) {
      const res = await t.as(cleo, method, path, {});
      expect(res.status, `${method} ${path}`).toBe(404);
    }
  });

  it('does not reach another household through your own', async () => {
    const mine = await t.household(ana);
    const theirs = await t.household(cleo);
    const recipeId = await t.recipe(cleo, theirs, 'Secret', [{ name: 'rice' }]);
    await t.as(ana, 'get', `/households/${mine}/recipes/${recipeId}`).expect(404);
    await t.as(ana, 'delete', `/households/${mine}/recipes/${recipeId}`).expect(404);
    await t.as(ana, 'post', `/households/${mine}/menu`, {
      date: '2025-06-02', mealType: 'lunch', recipeId,
    }).expect(400);
  });
});

describe('invites', () => {
  let id: string;
  beforeEach(async () => {
    id = await t.household(ana);
  });
  const invite = async (body?: object) =>
    (await t.as(ana, 'post', `/households/${id}/invites`, body).expect(201)).body.invite;
  const preview = async (code: string) =>
    (await request(t.app).get(`/api/invites/${code}`).expect(200)).body.invite;
  const accept = (user: TestUser, code: string) => t.as(user, 'post', `/invites/${code}/accept`);

  it('previews publicly and accepts idempotently', async () => {
    const { code, url } = await invite({ maxUses: 1 });
    expect(url).toBe(`https://app.test/join/${code}`);
    expect(await preview(code)).toMatchObject({
      householdName: 'Flat 4', inviterName: 'Ana', memberCount: 1, valid: true, emailLocked: false,
    });
    await request(t.app).post(`/api/invites/${code}/accept`).expect(401);
    const first = await accept(ben, code).expect(200);
    expect(first.body).toEqual({ householdId: id, alreadyMember: false });
    const second = await accept(ben, code).expect(200);
    expect(second.body.alreadyMember).toBe(true);
    const listed = await t.as(ana, 'get', `/households/${id}/invites`).expect(200);
    expect(listed.body.invites[0]).toMatchObject({ uses: 1, status: 'used_up' });
    await request(t.app).get('/api/invites/unknown').expect(404);
  });

  it('enforces max uses', async () => {
    const { code } = await invite({ maxUses: 1 });
    await accept(ben, code).expect(200);
    await accept(cleo, code).expect(410);
    expect(await preview(code)).toMatchObject({ valid: false, status: 'used_up' });
  });

  it('enforces expiry', async () => {
    const { code } = await invite({ expiresInDays: 1 });
    t.db.prepare('UPDATE invites SET expires_at = ? WHERE code = ?').run('2020-01-01T00:00:00.000Z', code);
    expect(await preview(code)).toMatchObject({ valid: false, status: 'expired' });
    await accept(ben, code).expect(410);
  });

  it('enforces the email lock without revealing the address', async () => {
    const { code } = await invite({ email: 'BEN@example.com' });
    const shown = await preview(code);
    expect(shown.emailLocked).toBe(true);
    expect(JSON.stringify(shown).toLowerCase()).not.toContain('ben@');
    await accept(cleo, code).expect(403);
    await accept(ben, code).expect(200);
  });

  it('can be revoked by the owner or its creator', async () => {
    const open = await invite();
    await accept(ben, open.code).expect(200);
    await t.as(ben, 'delete', `/households/${id}/invites/${open.id}`).expect(403);
    await t.as(ana, 'delete', `/households/${id}/invites/${open.id}`).expect(204);
    expect(await preview(open.code)).toMatchObject({ valid: false, status: 'revoked' });
    await accept(cleo, open.code).expect(410);
    const own = await t.as(ben, 'post', `/households/${id}/invites`).expect(201);
    await t.as(ben, 'delete', `/households/${id}/invites/${own.body.invite.id}`).expect(204);
  });
});
