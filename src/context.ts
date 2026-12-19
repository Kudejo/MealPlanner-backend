import type { Config } from './config.js';
import type { Db } from './db/index.js';
import type { RecipeProvider } from './modules/recipes/provider.js';

/** Everything the app depends on, injected so that tests can replace it. */
export interface AppContext {
  db: Db;
  config: Config;
  recipeProvider: RecipeProvider;
}
