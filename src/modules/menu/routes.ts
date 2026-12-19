import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { requireMember } from '../../lib/auth.js';
import { addDays, mondayOf, nowIso, today, weekDates } from '../../lib/dates.js';
import { checkCompatibility, type DietIssue, type MemberNeed } from '../../lib/diet.js';
import { badRequest, hasChanges, NO_CHANGES, notFound, param, parse } from '../../lib/http.js';
import { dateField, nameField, servingsField, textField } from '../../lib/schemas.js';
import { assertMembers, listMemberNeeds, listMembers, type Member } from '../households/service.js';
import { findRecipe, ingredientNames, type Recipe } from '../recipes/service.js';

const MEAL_TYPES = ['breakfast', 'lunch', 'dinner', 'snack'] as const;

interface EntryRow {
  id: string;
  householdId: string;
  date: string;
  mealType: (typeof MEAL_TYPES)[number];
  recipeId: string | null;
  title: string;
  servings: number;
  cookId: string | null;
  attendeeIds: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

const SELECT = `SELECT id, household_id AS householdId, date, meal_type AS mealType, recipe_id AS recipeId,
  title, servings, cook_id AS cookId, attendee_ids AS attendeeIds, notes, created_at AS createdAt,
  updated_at AS updatedAt FROM menu_entries`;

const entrySchema = z.object({
  date: dateField,
  mealType: z.enum(MEAL_TYPES),
  recipeId: z.string().nullable().optional(),
  title: nameField(200).optional(),
  servings: servingsField.optional(),
  cookId: z.string().nullable().optional(),
  // Null or omitted means everyone in the household.
  attendeeIds: z
    .array(z.string())
    .min(1)
    .max(100)
    .transform((ids) => [...new Set(ids)])
    .nullable()
    .optional(),
  notes: textField(1000).optional(),
});

const createSchema = entrySchema.refine((body) => body.recipeId || body.title, {
  path: ['title'],
  message: 'Either recipeId or title is required',
});

/** Mounted at /households/:id/menu. */
export function menuRoutes(ctx: AppContext): Router {
  const { db } = ctx;
  const router = Router({ mergeParams: true });
  router.use(requireMember(ctx));

  const getEntry = (householdId: string, entryId: string): EntryRow => {
    const row = db
      .prepare<[string, string], EntryRow>(`${SELECT} WHERE id = ? AND household_id = ?`)
      .get(entryId, householdId);
    if (!row) throw notFound('Menu entry');
    return row;
  };

  /** Presents a household's entries, loading members, needs and each recipe only once. */
  const createPresenter = (householdId: string) => {
    const members: Member[] = listMembers(db, householdId);
    const needs: MemberNeed[] = listMemberNeeds(db, householdId);
    const recipes = new Map<string, Recipe | undefined>();
    const person = (id: string) => {
      const member = members.find((candidate) => candidate.userId === id);
      return member ? { userId: member.userId, name: member.name } : null;
    };

    return (row: EntryRow) => {
      const { householdId: _householdId, recipeId, cookId, ...entry } = row;
      if (recipeId && !recipes.has(recipeId)) recipes.set(recipeId, findRecipe(db, householdId, recipeId));
      const recipe = recipeId ? recipes.get(recipeId) : undefined;
      const attendeeIds = row.attendeeIds ? (JSON.parse(row.attendeeIds) as string[]) : null;

      let dietaryIssues: DietIssue[] = [];
      if (recipe) {
        const relevant = needs.filter((need) => !attendeeIds || attendeeIds.includes(need.userId));
        dietaryIssues = checkCompatibility(
          ingredientNames(recipe), recipe.declaredDietTags, relevant,
        ).issues;
      }
      return {
        ...entry,
        recipeId,
        cookId,
        cook: cookId ? person(cookId) : null,
        attendeeIds,
        attendees: (attendeeIds ?? members.map((member) => member.userId)).map(person).filter(Boolean),
        recipe: recipe
          ? {
              id: recipe.id, title: recipe.title, servings: recipe.servings,
              totalMinutes: recipe.totalMinutes, dietTags: recipe.dietTags, imageUrl: recipe.imageUrl,
            }
          : null,
        dietaryIssues,
      };
    };
  };

  const loadRecipe = (householdId: string, recipeId: string): Recipe => {
    const recipe = findRecipe(db, householdId, recipeId);
    if (!recipe) throw badRequest('recipeId must be a recipe in this household', { field: 'recipeId' });
    return recipe;
  };

  const validatePeople = (
    householdId: string, body: { cookId?: string | null; attendeeIds?: string[] | null },
  ) => {
    if (body.cookId) assertMembers(db, householdId, [body.cookId], 'cookId');
    if (body.attendeeIds) assertMembers(db, householdId, body.attendeeIds, 'attendeeIds');
  };

  const headcount = (householdId: string, attendeeIds: string[] | null): number =>
    Math.max(1, attendeeIds ? attendeeIds.length : listMembers(db, householdId).length);

  router.get('/', (req, res) => {
    const householdId = param(req, 'id');
    const { week } = parse(z.object({ week: dateField.optional() }), req.query);
    const weekStart = mondayOf(week ?? today());
    const weekEnd = addDays(weekStart, 6);
    const present = createPresenter(householdId);
    const entries = db
      .prepare<[string, string, string], EntryRow>(
        `${SELECT} WHERE household_id = ? AND date BETWEEN ? AND ? ORDER BY created_at, rowid`,
      )
      .all(householdId, weekStart, weekEnd)
      .sort((a, b) => MEAL_TYPES.indexOf(a.mealType) - MEAL_TYPES.indexOf(b.mealType))
      .map(present);
    res.json({
      weekStart,
      weekEnd,
      days: weekDates(weekStart).map((date) => ({
        date,
        entries: entries.filter((entry) => entry.date === date),
      })),
    });
  });

  router.post('/', (req, res) => {
    const householdId = param(req, 'id');
    const body = parse(createSchema, req.body);
    validatePeople(householdId, body);
    const recipe = body.recipeId ? loadRecipe(householdId, body.recipeId) : undefined;
    const attendeeIds = body.attendeeIds ?? null;
    const id = randomUUID();
    db.prepare(
      `INSERT INTO menu_entries (id, household_id, date, meal_type, recipe_id, title, servings, cook_id,
         attendee_ids, notes, created_at, updated_at)
       VALUES (@id, @householdId, @date, @mealType, @recipeId, @title, @servings, @cookId,
         @attendeeIds, @notes, @now, @now)`,
    ).run({
      id,
      householdId,
      date: body.date,
      mealType: body.mealType,
      recipeId: recipe?.id ?? null,
      title: body.title ?? recipe?.title,
      servings: body.servings ?? headcount(householdId, attendeeIds),
      cookId: body.cookId ?? null,
      attendeeIds: attendeeIds && JSON.stringify(attendeeIds),
      notes: body.notes || null,
      now: nowIso(),
    });
    res.status(201).json({ entry: createPresenter(householdId)(getEntry(householdId, id)) });
  });

  router.patch('/:entryId', (req, res) => {
    const householdId = param(req, 'id');
    const entry = getEntry(householdId, param(req, 'entryId'));
    const body = parse(entrySchema.partial().refine(hasChanges, NO_CHANGES), req.body);
    validatePeople(householdId, body);

    const next = { ...entry };
    if (body.date !== undefined) next.date = body.date;
    if (body.mealType !== undefined) next.mealType = body.mealType;
    if (body.cookId !== undefined) next.cookId = body.cookId;
    if (body.notes !== undefined) next.notes = body.notes || null;
    if (body.recipeId !== undefined) {
      next.recipeId = body.recipeId;
      if (body.recipeId) next.title = loadRecipe(householdId, body.recipeId).title;
    }
    if (body.title !== undefined) next.title = body.title;
    if (body.attendeeIds !== undefined) {
      const before = entry.attendeeIds ? (JSON.parse(entry.attendeeIds) as string[]) : null;
      next.attendeeIds = body.attendeeIds && JSON.stringify(body.attendeeIds);
      // Servings that simply followed the headcount keep following it.
      if (entry.servings === headcount(householdId, before)) {
        next.servings = headcount(householdId, body.attendeeIds);
      }
    }
    if (body.servings !== undefined) next.servings = body.servings;

    db.prepare(
      `UPDATE menu_entries SET date = @date, meal_type = @mealType, recipe_id = @recipeId, title = @title,
         servings = @servings, cook_id = @cookId, attendee_ids = @attendeeIds, notes = @notes,
         updated_at = @now WHERE id = @id`,
    ).run({ ...next, now: nowIso() });
    res.json({ entry: createPresenter(householdId)(getEntry(householdId, entry.id)) });
  });

  router.delete('/:entryId', (req, res) => {
    const entry = getEntry(param(req, 'id'), param(req, 'entryId'));
    db.prepare('DELETE FROM menu_entries WHERE id = ?').run(entry.id);
    res.status(204).end();
  });

  return router;
}
