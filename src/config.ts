import { z } from 'zod';

const DEV_SECRET = 'dev-only-insecure-secret';

const envSchema = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  JWT_SECRET: z.string().optional(),
  DATABASE_PATH: z.string().min(1).default('./data/meal-planner.db'),
  APP_URL: z.url({ protocol: /^https?$/ }).default('http://localhost:5173'),
  CORS_ORIGIN: z.string().min(1).default('*'),
  MEALDB_BASE_URL: z
    .url({ protocol: /^https?$/ })
    .default('https://www.themealdb.com/api/json/v1/1'),
});

export interface Config {
  port: number;
  jwtSecret: string;
  databasePath: string;
  /** Base URL of the frontend, without a trailing slash. */
  appUrl: string;
  corsOrigin: '*' | string[];
  mealDbBaseUrl: string;
  /** bcrypt cost factor. Not read from the environment; tests lower it. */
  bcryptRounds: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // Treat `FOO=` in an env file the same as FOO being unset.
  const present = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ''));
  const parsed = envSchema.safeParse(present);
  if (!parsed.success) {
    throw new Error(`Invalid configuration:\n${z.prettifyError(parsed.error)}`);
  }
  const values = parsed.data;

  if (values.NODE_ENV === 'production' && (values.JWT_SECRET ?? '').length < 32) {
    throw new Error('JWT_SECRET is required in production and must be at least 32 characters');
  }

  return {
    port: values.PORT,
    jwtSecret: values.JWT_SECRET ?? DEV_SECRET,
    databasePath: values.DATABASE_PATH,
    appUrl: values.APP_URL.replace(/\/+$/, ''),
    corsOrigin:
      values.CORS_ORIGIN === '*'
        ? '*'
        : values.CORS_ORIGIN.split(',').map((origin) => origin.trim()).filter(Boolean),
    mealDbBaseUrl: values.MEALDB_BASE_URL.replace(/\/+$/, ''),
    bcryptRounds: 12,
  };
}
