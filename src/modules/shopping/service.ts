import { randomUUID } from 'node:crypto';
import type { Db } from '../../db/index.js';
import { CATEGORIES, type Category } from '../../lib/categories.js';
import { addDays, nowIso } from '../../lib/dates.js';
import { aggregate, type Amount } from '../../lib/units.js';

export interface ShoppingList {
  id: string;
  householdId: string;
  name: string;
  weekStart: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ShoppingItem {
  id: string;
  listId: string;
  name: string;
  quantity: number | null;
  unit: string | null;
  category: Category;
  checked: boolean;
  checkedBy: string | null;
  assignedTo: string | null;
  notes: string | null;
  source: 'generated' | 'manual';
  edited: boolean;
  recipeIds: string[];
  createdAt: string;
  updatedAt: string;
}

interface ItemRow extends Omit<ShoppingItem, 'checked' | 'edited' | 'recipeIds'> {
  checked: number;
  edited: number;
  recipeIds: string;
  genKey: string | null;
}

export const LIST_COLUMNS = `id, household_id AS householdId, name, week_start AS weekStart,
  created_at AS createdAt, updated_at AS updatedAt`;

const ITEM_SELECT = `SELECT id, list_id AS listId, name, quantity, unit, category, checked,
  checked_by AS checkedBy, assigned_to AS assignedTo, notes, source, edited, recipe_ids AS recipeIds,
  gen_key AS genKey, created_at AS createdAt, updated_at AS updatedAt FROM shopping_items`;

function toItem({ genKey: _genKey, ...row }: ItemRow): ShoppingItem {
  return {
    ...row,
    checked: row.checked === 1,
    edited: row.edited === 1,
    recipeIds: JSON.parse(row.recipeIds) as string[],
  };
}

export function findItem(db: Db, listId: string, itemId: string): ShoppingItem | undefined {
  const row = db
    .prepare<[string, string], ItemRow>(`${ITEM_SELECT} WHERE id = ? AND list_id = ?`)
    .get(itemId, listId);
  return row && toItem(row);
}

/** A list with its items grouped by category, in aisle order. Empty categories are left out. */
export function presentList(db: Db, list: ShoppingList) {
  const items = db
    .prepare<[string], ItemRow>(`${ITEM_SELECT} WHERE list_id = ? ORDER BY position, rowid`)
    .all(list.id)
    .map(toItem);
  return {
    ...list,
    itemCount: items.length,
    checkedCount: items.filter((item) => item.checked).length,
    categories: CATEGORIES.map((category) => ({
      category,
      items: items.filter((item) => item.category === category),
    })).filter((section) => section.items.length > 0),
  };
}

export function touchList(db: Db, listId: string): void {
  db.prepare('UPDATE shopping_lists SET updated_at = ? WHERE id = ?').run(nowIso(), listId);
}

export interface NewItem {
  name: string;
  quantity: number | null;
  unit: string | null;
  category: string;
  assignedTo?: string | null;
  notes?: string | null;
  genKey?: string;
  recipeIds?: string[];
}

/** Adds an item to the end of a list. Items with a genKey count as generated. */
export function insertItem(db: Db, listId: string, item: NewItem): string {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO shopping_items (id, list_id, name, quantity, unit, category, assigned_to, notes, source,
       gen_key, recipe_ids, position, created_at, updated_at)
     VALUES (@id, @listId, @name, @quantity, @unit, @category, @assignedTo, @notes, @source, @genKey,
       @recipeIds, (SELECT COALESCE(MAX(position), -1) + 1 FROM shopping_items WHERE list_id = @listId),
       @now, @now)`,
  ).run({
    id,
    listId,
    name: item.name,
    quantity: item.quantity,
    unit: item.unit,
    category: item.category,
    assignedTo: item.assignedTo ?? null,
    notes: item.notes || null,
    source: item.genKey ? 'generated' : 'manual',
    genKey: item.genKey ?? null,
    recipeIds: JSON.stringify(item.recipeIds ?? []),
    now: nowIso(),
  });
  return id;
}

/** Every ingredient planned for a week, scaled to each menu entry's servings. */
function plannedAmounts(db: Db, householdId: string, weekStart: string): Amount[] {
  return db
    .prepare<[string, string, string], Amount & { scale: number }>(
      `SELECT i.name, i.quantity, i.unit, i.category, r.id AS recipeId,
         CAST(e.servings AS REAL) / r.servings AS scale
       FROM menu_entries e
       JOIN recipes r ON r.id = e.recipe_id
       JOIN recipe_ingredients i ON i.recipe_id = r.id
       WHERE e.household_id = ? AND e.date BETWEEN ? AND ?
       ORDER BY e.date, e.created_at, e.rowid, i.position`,
    )
    .all(householdId, weekStart, addDays(weekStart, 6))
    .map(({ scale, ...amount }) => ({
      ...amount,
      quantity: amount.quantity === null ? null : amount.quantity * scale,
    }));
}

export interface GenerateSummary {
  added: number;
  updated: number;
  removed: number;
  /** Items left alone because someone edited them. */
  keptEdited: number;
}

/** Brings a week's list in line with its menu. See "Shopping lists" in the README. */
export function generateList(
  db: Db, householdId: string, weekStart: string,
): { list: ShoppingList; created: boolean; summary: GenerateSummary } {
  return db
    .transaction(() => {
      const findList = db.prepare<[string, string], ShoppingList>(
        `SELECT ${LIST_COLUMNS} FROM shopping_lists WHERE household_id = ? AND week_start = ?`,
      );
      let list = findList.get(householdId, weekStart);
      const created = !list;
      if (!list) {
        const now = nowIso();
        db.prepare(
          `INSERT INTO shopping_lists (id, household_id, name, week_start, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        ).run(randomUUID(), householdId, `Week of ${weekStart}`, weekStart, now, now);
        list = findList.get(householdId, weekStart)!;
      }

      const wanted = aggregate(plannedAmounts(db, householdId, weekStart));
      const existing = new Map(
        db
          .prepare<[string], ItemRow>(`${ITEM_SELECT} WHERE list_id = ? AND source = 'generated'`)
          .all(list.id)
          .map((row) => [row.genKey, row]),
      );
      const summary: GenerateSummary = { added: 0, updated: 0, removed: 0, keptEdited: 0 };
      // Leaves checked, checked_by, assigned_to and notes alone.
      const update = db.prepare(
        `UPDATE shopping_items SET name = @name, quantity = @quantity, unit = @unit, category = @category,
           recipe_ids = @recipeIds, updated_at = @now WHERE id = @id`,
      );

      for (const item of wanted) {
        const current = existing.get(item.genKey);
        existing.delete(item.genKey);
        if (!current) {
          insertItem(db, list.id, item);
          summary.added++;
          continue;
        }
        if (current.edited) {
          summary.keptEdited++;
          continue;
        }
        const recipeIds = JSON.stringify(item.recipeIds);
        const isSame =
          current.name === item.name && current.quantity === item.quantity &&
          current.unit === item.unit && current.category === item.category &&
          current.recipeIds === recipeIds;
        if (isSame) continue;
        const { name, quantity, unit, category } = item;
        update.run({ id: current.id, name, quantity, unit, category, recipeIds, now: nowIso() });
        summary.updated++;
      }

      // Whatever is left is no longer on the menu.
      const remove = db.prepare('DELETE FROM shopping_items WHERE id = ?');
      for (const stale of existing.values()) {
        if (stale.edited) summary.keptEdited++;
        else if (!stale.checked) {
          remove.run(stale.id);
          summary.removed++;
        }
      }
      if (summary.added + summary.updated + summary.removed > 0) touchList(db, list.id);
      return { list: findList.get(householdId, weekStart)!, created, summary };
    })
    .immediate();
}
