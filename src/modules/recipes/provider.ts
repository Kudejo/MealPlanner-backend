import { z } from 'zod';
import { HttpError } from '../../lib/http.js';

export interface ExternalRecipeSummary {
  externalId: string;
  title: string;
  category: string | null;
  area: string | null;
  imageUrl: string | null;
}

export interface ExternalRecipe extends ExternalRecipeSummary {
  instructions: string | null;
  sourceUrl: string | null;
  ingredients: { name: string; measure: string }[];
}

/** Source of external recipes. Swap the implementation to use another service. */
export interface RecipeProvider {
  search(query: string): Promise<ExternalRecipeSummary[]>;
  getById(externalId: string): Promise<ExternalRecipe | null>;
}

const mealSchema = z
  .object({ idMeal: z.string(), strMeal: z.string() })
  .catchall(z.unknown());
// "No results" comes back as null, or on some endpoints as a string.
const responseSchema = z.object({ meals: z.union([z.array(mealSchema), z.null(), z.string()]) });

type Meal = z.output<typeof mealSchema>;

const text = (meal: Meal, key: string): string | null => {
  const value = meal[key];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
};

const webUrl = (value: string | null): string | null =>
  value && /^https?:\/\//i.test(value) && URL.canParse(value) ? value : null;

const toSummary = (meal: Meal): ExternalRecipeSummary => ({
  externalId: meal.idMeal,
  title: meal.strMeal.trim(),
  category: text(meal, 'strCategory'),
  area: text(meal, 'strArea'),
  imageUrl: webUrl(text(meal, 'strMealThumb')),
});

export class TheMealDbProvider implements RecipeProvider {
  constructor(
    private readonly baseUrl: string,
    private readonly timeoutMs = 8000,
  ) {}

  async search(query: string): Promise<ExternalRecipeSummary[]> {
    return (await this.fetchMeals('search.php', { s: query })).map(toSummary);
  }

  async getById(externalId: string): Promise<ExternalRecipe | null> {
    const [meal] = await this.fetchMeals('lookup.php', { i: externalId });
    if (!meal) return null;
    const ingredients: ExternalRecipe['ingredients'] = [];
    for (let i = 1; i <= 20; i++) {
      const name = text(meal, `strIngredient${i}`);
      if (name) ingredients.push({ name, measure: text(meal, `strMeasure${i}`) ?? '' });
    }
    return {
      ...toSummary(meal),
      instructions: text(meal, 'strInstructions'),
      sourceUrl: webUrl(text(meal, 'strSource')),
      ingredients,
    };
  }

  private async fetchMeals(path: string, query: Record<string, string>): Promise<Meal[]> {
    try {
      const response = await fetch(`${this.baseUrl}/${path}?${new URLSearchParams(query)}`, {
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const { meals } = responseSchema.parse(await response.json());
      return Array.isArray(meals) ? meals : [];
    } catch (error) {
      console.error('Recipe provider request failed:', error);
      throw new HttpError(502, 'The external recipe service is unavailable');
    }
  }
}
