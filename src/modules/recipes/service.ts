import { randomUUID } from 'node:crypto';
import type { Db } from '../../db/index.js';
import { categorize, type Category } from '../../lib/categories.js';
import { nowIso } from '../../lib/dates.js';
import { effectiveTags, normalizeDiet } from '../../lib/diet.js';

export interface Ingredient {
  id: string;
  name: string;
  quantity: number | null;
  unit: string | null;
  category: Category;
  note: string | null;
}

export interface Recipe {
  id: string;
  householdId: string;
  title: string;
  description: string | null;
  instructions: string | null;
  servings: number;
  prepMinutes: number | null;
  cookMinutes: number | null;
  /** Null when neither time is known. */
  totalMinutes: number | null;
  declaredDietTags: string[];
  /** Inferred plus declared, minus contradicted. */
  dietTags: string[];
  sourceUrl: string | null;
  imageUrl: string | null;
  externalId: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  ingredients: Ingredient[];
}

export interface IngredientInput {
  name: string;
  quantity?: number | null;
  unit?: string | null;
  category?: Category;
  note?: string | null;
}

export interface RecipeInput {
  title: string;
  description?: string | null;
  instructions?: string | null;
  servings: number;
  prepMinutes?: number | null;
  cookMinutes?: number | null;
  dietTags?: string[];
  sourceUrl?: string | null;
  imageUrl?: string | null;
  externalId?: string | null;
  ingredients: IngredientInput[];
}

type RecipeRow = Omit<Recipe, 'totalMinutes' | 'declaredDietTags' | 'dietTags' | 'ingredients'> & {
  declared: string;
};

const SELECT = `SELECT id, household_id AS householdId, title, description, instructions, servings,
  prep_minutes AS prepMinutes, cook_minutes AS cookMinutes, diet_tags AS declared,
  source_url AS sourceUrl, image_url AS imageUrl, external_id AS externalId,
  created_by AS createdBy, created_at AS createdAt, updated_at AS updatedAt FROM recipes`;

export const ingredientNames = (recipe: Recipe): string[] =>
  recipe.ingredients.map((ingredient) => ingredient.name);

function hydrate(row: RecipeRow, ingredients: Ingredient[]): Recipe {
  const { declared, ...recipe } = row;
  const declaredDietTags = JSON.parse(declared) as string[];
  const { prepMinutes, cookMinutes } = recipe;
  return {
    ...recipe,
    totalMinutes:
      prepMinutes === null && cookMinutes === null ? null : (prepMinutes ?? 0) + (cookMinutes ?? 0),
    declaredDietTags,
    dietTags: effectiveTags(ingredients.map((ingredient) => ingredient.name), declaredDietTags),
    ingredients,
  };
}

/** All of a household's recipes, newest first. */
export function listRecipes(db: Db, householdId: string): Recipe[] {
  const byRecipe = new Map<string, Ingredient[]>();
  const rows = db
    .prepare<[string], Ingredient & { recipeId: string }>(
      `SELECT i.id, i.recipe_id AS recipeId, i.name, i.quantity, i.unit, i.category, i.note
       FROM recipe_ingredients i JOIN recipes r ON r.id = i.recipe_id
       WHERE r.household_id = ? ORDER BY i.recipe_id, i.position`,
    )
    .all(householdId);
  for (const { recipeId, ...ingredient } of rows) {
    const existing = byRecipe.get(recipeId);
    if (existing) existing.push(ingredient);
    else byRecipe.set(recipeId, [ingredient]);
  }
  return db
    .prepare<[string], RecipeRow>(`${SELECT} WHERE household_id = ? ORDER BY created_at DESC, rowid DESC`)
    .all(householdId)
    .map((row) => hydrate(row, byRecipe.get(row.id) ?? []));
}

export function findRecipe(db: Db, householdId: string, recipeId: string): Recipe | undefined {
  const row = db
    .prepare<[string, string], RecipeRow>(`${SELECT} WHERE id = ? AND household_id = ?`)
    .get(recipeId, householdId);
  if (!row) return undefined;
  const ingredients = db
    .prepare<[string], Ingredient>(
      `SELECT id, name, quantity, unit, category, note FROM recipe_ingredients
       WHERE recipe_id = ? ORDER BY position`,
    )
    .all(recipeId);
  return hydrate(row, ingredients);
}

export function findRecipeByExternalId(
  db: Db, householdId: string, externalId: string,
): Recipe | undefined {
  const row = db
    .prepare<[string, string], { id: string }>(
      'SELECT id FROM recipes WHERE household_id = ? AND external_id = ?',
    )
    .get(householdId, externalId);
  return row && findRecipe(db, householdId, row.id);
}

function replaceIngredients(db: Db, recipeId: string, ingredients: IngredientInput[]): void {
  db.prepare('DELETE FROM recipe_ingredients WHERE recipe_id = ?').run(recipeId);
  const insert = db.prepare(
    `INSERT INTO recipe_ingredients (id, recipe_id, name, quantity, unit, category, note, position)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  ingredients.forEach((ingredient, position) => {
    insert.run(
      randomUUID(), recipeId, ingredient.name, ingredient.quantity ?? null, ingredient.unit ?? null,
      ingredient.category ?? categorize(ingredient.name), ingredient.note || null, position,
    );
  });
}

const toColumns = (input: RecipeInput) => ({
  title: input.title,
  description: input.description || null,
  instructions: input.instructions || null,
  servings: input.servings,
  prepMinutes: input.prepMinutes ?? null,
  cookMinutes: input.cookMinutes ?? null,
  dietTags: JSON.stringify([...new Set((input.dietTags ?? []).map(normalizeDiet).filter(Boolean))]),
  sourceUrl: input.sourceUrl ?? null,
  imageUrl: input.imageUrl ?? null,
});

export function createRecipe(db: Db, householdId: string, userId: string, input: RecipeInput): Recipe {
  const id = randomUUID();
  db.transaction(() => {
    db.prepare(
      `INSERT INTO recipes (id, household_id, title, description, instructions, servings, prep_minutes,
         cook_minutes, diet_tags, source_url, image_url, external_id, created_by, created_at, updated_at)
       VALUES (@id, @householdId, @title, @description, @instructions, @servings, @prepMinutes,
         @cookMinutes, @dietTags, @sourceUrl, @imageUrl, @externalId, @userId, @now, @now)`,
    ).run({
      ...toColumns(input), id, householdId, userId, externalId: input.externalId ?? null, now: nowIso(),
    });
    replaceIngredients(db, id, input.ingredients);
  })();
  return findRecipe(db, householdId, id)!;
}

export function updateRecipe(db: Db, recipe: Recipe, changes: Partial<RecipeInput>): Recipe {
  const merged: RecipeInput = { ...recipe, dietTags: recipe.declaredDietTags };
  for (const [key, value] of Object.entries(changes)) {
    if (value !== undefined) Object.assign(merged, { [key]: value });
  }
  db.transaction(() => {
    db.prepare(
      `UPDATE recipes SET title = @title, description = @description, instructions = @instructions,
         servings = @servings, prep_minutes = @prepMinutes, cook_minutes = @cookMinutes,
         diet_tags = @dietTags, source_url = @sourceUrl, image_url = @imageUrl, updated_at = @now
       WHERE id = @id`,
    ).run({ ...toColumns(merged), id: recipe.id, now: nowIso() });
    if (changes.ingredients) replaceIngredients(db, recipe.id, changes.ingredients);
  })();
  return findRecipe(db, recipe.householdId, recipe.id)!;
}
