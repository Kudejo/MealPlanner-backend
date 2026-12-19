import { Router } from 'express';
import { z } from 'zod';
import type { AppContext } from '../../context.js';
import { currentUser, requireMember } from '../../lib/auth.js';
import { checkCompatibility, normalizeDiet } from '../../lib/diet.js';
import { hasChanges, HttpError, NO_CHANGES, notFound, param, parse } from '../../lib/http.js';
import {
  categoryField, csvField, nameField, quantityField, servingsField, textField, unitField, webUrlField,
} from '../../lib/schemas.js';
import { containsPhrase, simplify, toMatchable } from '../../lib/text.js';
import { parseMeasure } from '../../lib/units.js';
import { assertMembers, listMemberNeeds } from '../households/service.js';
import {
  createRecipe, findRecipe, findRecipeByExternalId, ingredientNames, listRecipes, updateRecipe,
  type Recipe,
} from './service.js';

const ingredientSchema = z.object({
  name: nameField(),
  quantity: quantityField.optional(),
  unit: unitField.optional(),
  category: categoryField.optional(),
  note: textField(200).optional(),
});

const minutesField = z.number().int().min(0).max(10_000).nullable();

// No defaults here: they would overwrite stored values when used for PATCH.
const recipeSchema = z.object({
  title: nameField(200),
  description: textField(2000).optional(),
  instructions: textField(20_000).optional(),
  servings: servingsField,
  prepMinutes: minutesField.optional(),
  cookMinutes: minutesField.optional(),
  dietTags: z.array(nameField(40)).max(30).optional(),
  sourceUrl: webUrlField.optional(),
  imageUrl: webUrlField.optional(),
  ingredients: z.array(ingredientSchema).min(1).max(100),
});

const searchSchema = z.object({
  q: z.string().max(200).optional(),
  ingredient: csvField.optional(),
  excludeIngredient: csvField.optional(),
  tags: csvField.optional(),
  maxTotalMinutes: z.coerce.number().int().min(0).optional(),
  // An empty value must fail: checking against nobody would call everything compatible.
  compatibleFor: csvField
    .refine((ids) => ids.length > 0, "Expected 'household' or user ids")
    .optional(),
  includeIncompatible: z.enum(['true', 'false']).default('false'),
  sort: z.enum(['title', 'recent', 'quickest']).default('title'),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

const IMPORT_SERVINGS = 4;
const importSchema = z.object({
  externalId: z.string().trim().regex(/^[\w-]{1,64}$/, 'Invalid external id'),
  servings: servingsField.default(IMPORT_SERVINGS),
});

const byTitle = (a: Recipe, b: Recipe) => a.title.localeCompare(b.title, 'en', { sensitivity: 'base' });

/** Mounted at /households/:id/recipes. */
export function householdRecipeRoutes(ctx: AppContext): Router {
  const { db, recipeProvider } = ctx;
  const router = Router({ mergeParams: true });
  router.use(requireMember(ctx));

  const getRecipe = (householdId: string, recipeId: string): Recipe => {
    const recipe = findRecipe(db, householdId, recipeId);
    if (!recipe) throw notFound('Recipe');
    return recipe;
  };

  router.get('/', (req, res) => {
    const query = parse(searchSchema, req.query);
    const householdId = param(req, 'id');

    // A household has at most a few hundred recipes, and the dietary rules live in
    // code, so filtering in memory is simpler than splitting the work with SQL.
    const words = simplify(query.q ?? '').split(' ').filter(Boolean);
    const include = (query.ingredient ?? []).map(toMatchable);
    const exclude = (query.excludeIngredient ?? []).map(toMatchable);
    const tags = (query.tags ?? []).map(normalizeDiet);

    let recipes = listRecipes(db, householdId).filter((recipe) => {
      const names = ingredientNames(recipe);
      const matchable = names.map(toMatchable);
      const uses = (phrase: string) => matchable.some((name) => containsPhrase(name, phrase));
      const haystack = simplify([recipe.title, recipe.description ?? '', ...names].join(' '));
      return (
        words.every((word) => haystack.includes(word)) &&
        include.every(uses) &&
        !exclude.some(uses) &&
        tags.every((tag) => recipe.dietTags.includes(tag)) &&
        (query.maxTotalMinutes === undefined ||
          (recipe.totalMinutes !== null && recipe.totalMinutes <= query.maxTotalMinutes))
      );
    });

    // listRecipes returns newest first, which is the 'recent' order.
    if (query.sort === 'title') recipes.sort(byTitle);
    if (query.sort === 'quickest') {
      const minutes = (recipe: Recipe) => recipe.totalMinutes ?? Number.MAX_SAFE_INTEGER;
      recipes.sort((a, b) => minutes(a) - minutes(b) || byTitle(a, b));
    }

    let results: (Recipe & { compatibility?: ReturnType<typeof checkCompatibility> })[] = recipes;
    if (query.compatibleFor) {
      const ids = query.compatibleFor;
      const everyone = ids.length === 1 && ids[0] === 'household';
      if (!everyone) assertMembers(db, householdId, ids, 'compatibleFor');
      const needs = listMemberNeeds(db, householdId).filter(
        (need) => everyone || ids.includes(need.userId),
      );
      results = recipes
        .map((recipe) => ({
          ...recipe,
          compatibility: checkCompatibility(ingredientNames(recipe), recipe.declaredDietTags, needs),
        }))
        .filter(
          (recipe) => query.includeIncompatible === 'true' || recipe.compatibility.compatible,
        );
    }

    const { limit, offset } = query;
    res.json({ recipes: results.slice(offset, offset + limit), total: results.length, limit, offset });
  });

  router.post('/', (req, res) => {
    const body = parse(recipeSchema, req.body);
    res.status(201).json({ recipe: createRecipe(db, param(req, 'id'), currentUser(req).id, body) });
  });

  router.post('/import', async (req, res) => {
    const householdId = param(req, 'id');
    const { externalId, servings } = parse(importSchema, req.body);

    const existing = findRecipeByExternalId(db, householdId, externalId);
    if (existing) {
      res.json({ recipe: existing, alreadyImported: true });
      return;
    }
    const external = await recipeProvider.getById(externalId);
    if (!external) throw notFound('External recipe');
    if (external.ingredients.length === 0) {
      throw new HttpError(422, 'The external recipe has no ingredients');
    }
    // Someone else may have imported it while we waited for the provider.
    const raced = findRecipeByExternalId(db, householdId, externalId);
    if (raced) {
      res.json({ recipe: raced, alreadyImported: true });
      return;
    }

    const category = normalizeDiet(external.category ?? '');
    const recipe = createRecipe(db, householdId, currentUser(req).id, {
      title: external.title,
      instructions: external.instructions,
      servings,
      dietTags: ['vegetarian', 'vegan'].includes(category) ? [category] : [],
      sourceUrl: external.sourceUrl,
      imageUrl: external.imageUrl,
      externalId,
      ingredients: external.ingredients.map(({ name, measure }) => ({ name, ...parseMeasure(measure) })),
    });
    res.status(201).json({ recipe, alreadyImported: false });
  });

  router.get('/:recipeId', (req, res) => {
    res.json({ recipe: getRecipe(param(req, 'id'), param(req, 'recipeId')) });
  });

  router.patch('/:recipeId', (req, res) => {
    const recipe = getRecipe(param(req, 'id'), param(req, 'recipeId'));
    const changes = parse(recipeSchema.partial().refine(hasChanges, NO_CHANGES), req.body);
    res.json({ recipe: updateRecipe(db, recipe, changes) });
  });

  router.delete('/:recipeId', (req, res) => {
    const recipe = getRecipe(param(req, 'id'), param(req, 'recipeId'));
    db.prepare('DELETE FROM recipes WHERE id = ?').run(recipe.id);
    res.status(204).end();
  });

  return router;
}

/** Mounted at /recipes. */
export function externalRecipeRoutes({ recipeProvider }: AppContext): Router {
  const router = Router();
  router.get('/external', async (req, res) => {
    const { q } = parse(z.object({ q: nameField(100) }), req.query);
    res.json({ recipes: await recipeProvider.search(q) });
  });
  return router;
}
