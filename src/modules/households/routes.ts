import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { currentUser, findMembership, membershipOf, requireMember, requireOwner } from '../../lib/auth.js';
import { nowIso } from '../../lib/dates.js';
import { badRequest, conflict, forbidden, notFound, param, parse } from '../../lib/http.js';
import { nameField } from '../../lib/schemas.js';
import { listMemberNeeds, listMembers, removeMember } from './service.js';

interface HouseholdRow {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

const householdSchema = z.object({ name: nameField(80) });

export function householdRoutes(ctx: AppContext): Router {
  const { db } = ctx;
  const router = Router();
  router.use('/:id', requireMember(ctx));

  const getHousehold = (id: string) => {
    const row = db
      .prepare<[string], HouseholdRow>(
        'SELECT id, name, created_at AS createdAt, updated_at AS updatedAt FROM households WHERE id = ?',
      )
      .get(id);
    if (!row) throw notFound('Household');
    return { ...row, members: listMembers(db, id) };
  };

  router.get('/', (req, res) => {
    const households = db
      .prepare<[string]>(
        `SELECT h.id, h.name, m.role, h.created_at AS createdAt, h.updated_at AS updatedAt,
           (SELECT COUNT(*) FROM household_members c WHERE c.household_id = h.id) AS memberCount
         FROM households h JOIN household_members m ON m.household_id = h.id
         WHERE m.user_id = ? ORDER BY h.name COLLATE NOCASE, h.id`,
      )
      .all(currentUser(req).id);
    res.json({ households });
  });

  router.post('/', (req, res) => {
    const { name } = parse(householdSchema, req.body);
    const id = randomUUID();
    const now = nowIso();
    db.transaction(() => {
      db.prepare('INSERT INTO households (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(
        id, name, now, now,
      );
      db.prepare(
        "INSERT INTO household_members (household_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)",
      ).run(id, currentUser(req).id, now);
    })();
    res.status(201).json({ household: getHousehold(id) });
  });

  router.get('/:id', (req, res) => {
    res.json({ household: getHousehold(param(req, 'id')) });
  });

  router.patch('/:id', requireOwner, (req, res) => {
    const { name } = parse(householdSchema, req.body);
    const id = param(req, 'id');
    db.prepare('UPDATE households SET name = ?, updated_at = ? WHERE id = ?').run(name, nowIso(), id);
    res.json({ household: getHousehold(id) });
  });

  router.delete('/:id', requireOwner, (req, res) => {
    db.prepare('DELETE FROM households WHERE id = ?').run(param(req, 'id'));
    res.status(204).end();
  });

  router.delete('/:id/members/:userId', (req, res) => {
    const householdId = param(req, 'id');
    const targetId = param(req, 'userId');
    const isSelf = targetId === currentUser(req).id;
    const { role } = membershipOf(req);

    if (!isSelf && role !== 'owner') throw forbidden('Only the household owner can remove members');
    if (!findMembership(db, householdId, targetId)) throw notFound('Member');

    if (isSelf && role === 'owner') {
      if (listMembers(db, householdId).length > 1) {
        throw conflict('Transfer ownership before leaving the household');
      }
      db.prepare('DELETE FROM households WHERE id = ?').run(householdId);
    } else {
      removeMember(db, householdId, targetId, nowIso());
    }
    res.status(204).end();
  });

  router.post('/:id/transfer-ownership', requireOwner, (req, res) => {
    const householdId = param(req, 'id');
    const { userId } = parse(z.object({ userId: z.string() }), req.body);
    if (userId === currentUser(req).id) throw badRequest('You already own this household');
    if (!findMembership(db, householdId, userId)) throw notFound('Member');
    const setRole = db.prepare(
      'UPDATE household_members SET role = ? WHERE household_id = ? AND user_id = ?',
    );
    db.transaction(() => {
      // Demote first: a unique index allows only one owner at a time.
      setRole.run('member', householdId, currentUser(req).id);
      setRole.run('owner', householdId, userId);
    })();
    res.json({ household: getHousehold(householdId) });
  });

  router.get('/:id/dietary-needs', (req, res) => {
    const householdId = param(req, 'id');
    const needs = listMemberNeeds(db, householdId);
    res.json({
      members: listMembers(db, householdId).map(({ userId, name }) => ({
        userId,
        name,
        dietaryNeeds: needs
          .filter((need) => need.userId === userId)
          .map((need) => ({ type: need.type, name: need.name })),
      })),
    });
  });

  return router;
}
