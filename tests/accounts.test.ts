import jwt from 'jsonwebtoken';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp, type TestUser } from './helpers.js';

let t: TestApp;
let ana: TestUser;
beforeEach(async () => {
  t = createTestApp();
  ana = await t.register('Ana');
});

describe('auth', () => {
  const login = (email: string, password: string) =>
    request(t.app).post('/api/auth/login').send({ email, password });

  it('logs in, ignoring email case, and never returns the hash', async () => {
    const res = await login('ANA@example.com', 'password123').expect(200);
    expect(res.body.user).toEqual({
      id: ana.id, email: ana.email, name: 'Ana', createdAt: expect.any(String),
    });
    await t.as({ ...ana, token: res.body.token }, 'get', '/me').expect(200);
  });

  it('gives the same answer for a wrong password and an unknown email', async () => {
    const wrong = await login(ana.email, 'nope-nope').expect(401);
    const unknown = await login('who@example.com', 'nope-nope').expect(401);
    expect(wrong.body).toEqual(unknown.body);
  });

  it('rejects duplicate emails and invalid input', async () => {
    const register = (body: object) => request(t.app).post('/api/auth/register').send(body);
    await register({ email: 'Ana@Example.com', name: 'A', password: 'password123' }).expect(409);
    const res = await register({ email: 'nope', name: '', password: 'short' }).expect(400);
    expect(res.body.error.message).toBe('Validation failed');
    expect(res.body.error.details.map((issue: { path: string[] }) => issue.path[0]).sort()).toEqual([
      'email', 'name', 'password',
    ]);
    await register({ email: 'b@example.com', name: 'B', password: 'é'.repeat(40) }).expect(400);
  });

  it('rejects missing, forged, expired and orphaned tokens', async () => {
    await request(t.app).get('/api/me').expect(401);
    const withToken = (token: string) => t.as({ ...ana, token }, 'get', '/me');
    await withToken('garbage').expect(401);
    await withToken(jwt.sign({}, 'other-secret', { subject: ana.id })).expect(401);
    await withToken(jwt.sign({}, 'dev-only-insecure-secret', { subject: ana.id, expiresIn: -1 })).expect(401);
    t.db.prepare('DELETE FROM users WHERE id = ?').run(ana.id);
    await withToken(ana.token).expect(401);
  });
});

describe('errors', () => {
  it('uses one error shape throughout', async () => {
    const missing = await t.as(ana, 'get', '/nope').expect(404);
    expect(missing.body).toEqual({ error: { message: 'Route not found', details: null } });
    const malformed = await request(t.app)
      .post('/api/auth/login').set('Content-Type', 'application/json').send('{"a":').expect(400);
    expect(malformed.body).toEqual({ error: { message: 'Malformed JSON body', details: null } });
    await request(t.app).get('/health').expect(200);
  });
});

describe('me', () => {
  it('updates the profile', async () => {
    await t.as(ana, 'patch', '/me', { name: 'Ana B' }).expect(200);
    expect((await t.as(ana, 'get', '/me')).body.user.name).toBe('Ana B');
  });

  it('manages dietary needs', async () => {
    const path = '/me/dietary-needs';
    const added = await t.as(ana, 'post', path, { type: 'diet', name: 'Gluten Free' }).expect(201);
    expect(added.body.dietaryNeed.name).toBe('gluten-free');
    await t.as(ana, 'post', path, { type: 'diet', name: 'gluten-free' }).expect(409);
    await t.as(ana, 'post', path, { type: 'fear', name: 'x' }).expect(400);

    const replaced = await t.as(ana, 'put', path, {
      dietaryNeeds: [
        { type: 'allergy', name: 'Peanuts' },
        { type: 'allergy', name: 'peanuts' },
        { type: 'dislike', name: 'olives' },
      ],
    }).expect(200);
    expect(replaced.body.dietaryNeeds).toHaveLength(2);

    const id = replaced.body.dietaryNeeds[0].id;
    const ben = await t.register('Ben');
    await t.as(ben, 'delete', `${path}/${id}`).expect(404);
    await t.as(ana, 'delete', `${path}/${id}`).expect(204);
    expect((await t.as(ana, 'get', path)).body.dietaryNeeds).toHaveLength(1);
  });
});
