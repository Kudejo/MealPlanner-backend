import { randomUUID } from 'node:crypto';
import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { currentUser, findMembership, membershipOf, requireMember } from '../../lib/auth.js';
import { categorize } from '../../lib/categories.js';
import { mondayOf, nowIso } from '../../lib/dates.js';
import { conflict, hasChanges, NO_CHANGES, notFound, param, parse } from '../../lib/http.js';
import {
  categoryField, dateField, nameField, quantityField, textField, unitField,
} from '../../lib/schemas.js';
import { assertMembers } from '../households/service.js';
import {
  findItem, generateList, insertItem, LIST_COLUMNS, presentList, touchList, type ShoppingList,
} from './service.js';

const itemSchema = z.object({
  name: nameField(),
  quantity: quantityField.optional(),
  unit: unitField.optional(),
  category: categoryField.optional(),
  assignedTo: z.string().nullable().optional(),
  notes: textField(500).optional(),
});

const itemPatchSchema = itemSchema
  .partial()
  .extend({ checked: z.boolean().optional() })
  .refine(hasChanges, NO_CHANGES);

/** Mounted at /households/:id/shopping-lists. */
export function householdShoppingRoutes(ctx: AppContext): Router {
  const { db } = ctx;
  const router = Router({ mergeParams: true });
  router.use(requireMember(ctx));

  router.get('/', (req, res) => {
    const lists = db
      .prepare<[string]>(
        `SELECT ${LIST_COLUMNS},
           (SELECT COUNT(*) FROM shopping_items i WHERE i.list_id = l.id) AS itemCount,
           (SELECT COUNT(*) FROM shopping_items i WHERE i.list_id = l.id AND i.checked = 1) AS checkedCount
         FROM shopping_lists l WHERE household_id = ? ORDER BY created_at DESC, rowid DESC`,
      )
      .all(param(req, 'id'));
    res.json({ shoppingLists: lists });
  });

  router.post('/', (req, res) => {
    const body = parse(z.object({ name: nameField(), weekStart: dateField.nullish() }), req.body);
    const now = nowIso();
    const list: ShoppingList = {
      id: randomUUID(),
      householdId: param(req, 'id'),
      name: body.name,
      weekStart: body.weekStart ? mondayOf(body.weekStart) : null,
      createdAt: now,
      updatedAt: now,
    };
    const { changes } = db
      .prepare(
        `INSERT INTO shopping_lists (id, household_id, name, week_start, created_at, updated_at)
         VALUES (@id, @householdId, @name, @weekStart, @createdAt, @updatedAt) ON CONFLICT DO NOTHING`,
      )
      .run(list);
    if (changes === 0) throw conflict('This week already has a shopping list');
    res.status(201).json({ shoppingList: presentList(db, list) });
  });

  router.post('/generate', (req, res) => {
    const { week } = parse(z.object({ week: dateField }), req.body);
    const { list, created, summary } = generateList(db, param(req, 'id'), mondayOf(week));
    res.status(created ? 201 : 200).json({ shoppingList: presentList(db, list), summary });
  });

  return router;
}

/** Mounted at /shopping-lists. Membership is checked through the list's household. */
export function shoppingListRoutes({ db }: AppContext): Router {
  const router = Router();

  const getList = (id: string): ShoppingList => {
    const list = db
      .prepare<[string], ShoppingList>(`SELECT ${LIST_COLUMNS} FROM shopping_lists WHERE id = ?`)
      .get(id);
    if (!list) throw notFound('Shopping list');
    return list;
  };

  const requireListMember: RequestHandler = (req, _res, next) => {
    const list = getList(param(req, 'listId'));
    const membership = findMembership(db, list.householdId, currentUser(req).id);
    if (!membership) throw notFound('Shopping list');
    req.membership = membership;
    next();
  };
  router.use('/:listId', requireListMember);

  const getItem = (listId: string, itemId: string) => {
    const item = findItem(db, listId, itemId);
    if (!item) throw notFound('Shopping item');
    return item;
  };

  router.get('/:listId', (req, res) => {
    res.json({ shoppingList: presentList(db, getList(param(req, 'listId'))) });
  });

  router.patch('/:listId', (req, res) => {
    const listId = param(req, 'listId');
    const { name } = parse(z.object({ name: nameField() }), req.body);
    db.prepare('UPDATE shopping_lists SET name = ?, updated_at = ? WHERE id = ?').run(
      name, nowIso(), listId,
    );
    res.json({ shoppingList: presentList(db, getList(listId)) });
  });

  router.delete('/:listId', (req, res) => {
    db.prepare('DELETE FROM shopping_lists WHERE id = ?').run(param(req, 'listId'));
    res.status(204).end();
  });

  router.post('/:listId/clear-checked', (req, res) => {
    const listId = param(req, 'listId');
    const { changes } = db
      .prepare('DELETE FROM shopping_items WHERE list_id = ? AND checked = 1')
      .run(listId);
    if (changes > 0) touchList(db, listId);
    res.json({ removed: changes });
  });

  router.post('/:listId/items', (req, res) => {
    const listId = param(req, 'listId');
    const body = parse(itemSchema, req.body);
    if (body.assignedTo) {
      assertMembers(db, membershipOf(req).householdId, [body.assignedTo], 'assignedTo');
    }
    const id = insertItem(db, listId, {
      ...body,
      quantity: body.quantity ?? null,
      unit: body.unit ?? null,
      category: body.category ?? categorize(body.name),
    });
    touchList(db, listId);
    res.status(201).json({ item: getItem(listId, id) });
  });

  router.get('/:listId/items/:itemId', (req, res) => {
    res.json({ item: getItem(param(req, 'listId'), param(req, 'itemId')) });
  });

  router.patch('/:listId/items/:itemId', (req, res) => {
    const listId = param(req, 'listId');
    const item = getItem(listId, param(req, 'itemId'));
    const body = parse(itemPatchSchema, req.body);
    if (body.assignedTo) {
      assertMembers(db, membershipOf(req).householdId, [body.assignedTo], 'assignedTo');
    }

    const next = { ...item };
    if (body.name !== undefined) next.name = body.name;
    if (body.quantity !== undefined) next.quantity = body.quantity;
    if (body.unit !== undefined) next.unit = body.unit;
    if (body.category !== undefined) next.category = body.category;
    if (body.notes !== undefined) next.notes = body.notes || null;
    if (body.assignedTo !== undefined) next.assignedTo = body.assignedTo;
    if (body.checked !== undefined && body.checked !== item.checked) {
      next.checked = body.checked;
      next.checkedBy = body.checked ? currentUser(req).id : null;
    }
    // Ticking off or assigning an item does not protect it from regeneration; changing it does.
    const isContentChange = (['name', 'quantity', 'unit', 'category', 'notes'] as const).some(
      (field) => next[field] !== item[field],
    );
    next.edited = item.edited || (item.source === 'generated' && isContentChange);

    db.prepare(
      `UPDATE shopping_items SET name = @name, quantity = @quantity, unit = @unit, category = @category,
         notes = @notes, assigned_to = @assignedTo, checked = @checked, checked_by = @checkedBy,
         edited = @edited, updated_at = @now WHERE id = @id`,
    ).run({
      id: item.id,
      name: next.name,
      quantity: next.quantity,
      unit: next.unit,
      category: next.category,
      notes: next.notes,
      assignedTo: next.assignedTo,
      checked: Number(next.checked),
      checkedBy: next.checkedBy,
      edited: Number(next.edited),
      now: nowIso(),
    });
    touchList(db, listId);
    res.json({ item: getItem(listId, item.id) });
  });

  router.delete('/:listId/items/:itemId', (req, res) => {
    const listId = param(req, 'listId');
    const item = getItem(listId, param(req, 'itemId'));
    db.prepare('DELETE FROM shopping_items WHERE id = ?').run(item.id);
    touchList(db, listId);
    res.status(204).end();
  });

  return router;
}
