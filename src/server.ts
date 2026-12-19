import { existsSync } from 'node:fs';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { openDatabase } from './db/index.js';
import { TheMealDbProvider } from './modules/recipes/provider.js';

if (existsSync('.env')) process.loadEnvFile('.env');

const config = loadConfig();
const db = openDatabase(config.databasePath);
const app = createApp({ db, config, recipeProvider: new TheMealDbProvider(config.mealDbBaseUrl) });

const server = app.listen(config.port, (error) => {
  if (error) throw error;
  console.log(`Meal planner API listening on port ${config.port}`);
});

function shutdown(): void {
  server.close(() => {
    db.close();
    process.exit(0);
  });
  // Do not let a stuck connection block the exit forever.
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
