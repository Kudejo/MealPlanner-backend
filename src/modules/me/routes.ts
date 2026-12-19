import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { currentUser } from '../../lib/auth.js';
import { nowIso } from '../../lib/dates.js';
import { normalizeDiet, type NeedType } from '../../lib/diet.js';
import { conflict, notFound, param, parse } from '../../lib/http.js';
import { nameField } from '../../lib/schemas.js';

interface DietaryNeed {
  id: string;
  type: NeedType;
  name: string;
  createdAt: string;
}

const needSchema = z
  .object({ type: z.enum(['diet', 'allergy', 'dislike']), name: nameField(60) })
  .transform((need) => ({
    ...need,
    name: need.type === 'diet' ? normalizeDiet(need.name) : need.name,
  }))
  .refine((need) => need.name !== '', { path: ['name'], message: 'Name must contain letters' });

export function meRoutes({ db }: AppContext): Router {
  const router = Router();

  const listNeeds = (userId: string) =>
    db
      .prepare<[string], DietaryNeed>(
        `SELECT id, type, name, created_at AS createdAt FROM dietary_needs
         WHERE user_id = ? ORDER BY type, name`,
      )
      .all(userId);

  /** Inserts a need, or returns undefined if the user already has it. */
  const insertNeed = (userId: string, input: { type: NeedType; name: string }) => {
    const need: DietaryNeed = { id: randomUUID(), ...input, createdAt: nowIso() };
    const { changes } = db
      .prepare(
        `INSERT INTO dietary_needs (id, user_id, type, name, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (user_id, type, name) DO NOTHING`,
      )
      .run(need.id, userId, need.type, need.name, need.createdAt);
    return changes === 1 ? need : undefined;
  };

  router.get('/', (req, res) => {
    const user = currentUser(req);
    res.json({ user: { ...user, dietaryNeeds: listNeeds(user.id) } });
  });

  router.patch('/', (req, res) => {
    const { name } = parse(z.object({ name: nameField(80) }), req.body);
    const user = currentUser(req);
    db.prepare('UPDATE users SET name = ? WHERE id = ?').run(name, user.id);
    res.json({ user: { ...user, name, dietaryNeeds: listNeeds(user.id) } });
  });

  router.get('/dietary-needs', (req, res) => {
    res.json({ dietaryNeeds: listNeeds(currentUser(req).id) });
  });

  router.post('/dietary-needs', (req, res) => {
    const need = insertNeed(currentUser(req).id, parse(needSchema, req.body));
    if (!need) throw conflict('You already have this dietary need');
    res.status(201).json({ dietaryNeed: need });
  });

  router.put('/dietary-needs', (req, res) => {
    const userId = currentUser(req).id;
    const body = parse(z.object({ dietaryNeeds: z.array(needSchema).max(100) }), req.body);
    db.transaction(() => {
      db.prepare('DELETE FROM dietary_needs WHERE user_id = ?').run(userId);
      for (const need of body.dietaryNeeds) insertNeed(userId, need);
    })();
    res.json({ dietaryNeeds: listNeeds(userId) });
  });

  router.delete('/dietary-needs/:needId', (req, res) => {
    const { changes } = db
      .prepare('DELETE FROM dietary_needs WHERE id = ? AND user_id = ?')
      .run(param(req, 'needId'), currentUser(req).id);
    if (changes === 0) throw notFound('Dietary need');
    res.status(204).end();
  });

  return router;
}
