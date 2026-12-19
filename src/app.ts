import cors from 'cors';
import express, { Router, type Express } from 'express';
import helmet from 'helmet';
import type { AppContext } from './context.js';
import { requireAuth } from './lib/auth.js';
import { errorHandler, routeNotFound } from './lib/http.js';
import { authRoutes } from './modules/auth/routes.js';
import { householdRoutes } from './modules/households/routes.js';
import { householdInviteRoutes, inviteRoutes } from './modules/invites/routes.js';
import { meRoutes } from './modules/me/routes.js';
import { menuRoutes } from './modules/menu/routes.js';
import { externalRecipeRoutes, householdRecipeRoutes } from './modules/recipes/routes.js';
import { householdShoppingRoutes, shoppingListRoutes } from './modules/shopping/routes.js';

export function createApp(ctx: AppContext): Express {
  const app = express();
  app.use(helmet());
  app.use(cors({ origin: ctx.config.corsOrigin }));
  app.use(express.json({ limit: '200kb' }));

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  const auth = requireAuth(ctx);
  const api = Router();
  api.use('/auth', authRoutes(ctx));
  api.use('/invites', inviteRoutes(ctx, auth));

  // Everything below needs a token.
  api.use(auth);
  api.use('/me', meRoutes(ctx));
  api.use('/recipes', externalRecipeRoutes(ctx));
  api.use('/households/:id/invites', householdInviteRoutes(ctx));
  api.use('/households/:id/recipes', householdRecipeRoutes(ctx));
  api.use('/households/:id/menu', menuRoutes(ctx));
  api.use('/households/:id/shopping-lists', householdShoppingRoutes(ctx));
  api.use('/households', householdRoutes(ctx));
  api.use('/shopping-lists', shoppingListRoutes(ctx));

  app.use('/api', api);
  app.use(routeNotFound);
  app.use(errorHandler);
  return app;
}
