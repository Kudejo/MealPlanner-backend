# Meal planner API

REST API for roommates who plan meals together. Members record their dietary needs, share recipes,
plan a weekly menu and generate one shopping list from it.

Node 20.12+, TypeScript, Express 5, Zod and SQLite (better-sqlite3).

> **Dietary checks are keyword heuristics, not an allergen guarantee.** Always read the label.

## Setup

```sh
npm install
cp .env.example .env   # optional in development
npm run seed           # optional demo household
npm run dev            # http://localhost:3000
```

The seed creates `maya@example.com` (vegetarian, owner), `leo@example.com` (peanut allergy) and
`sam@example.com` (dislikes mushrooms), all with the password `demo-password`.

| Script | Purpose |
| --- | --- |
| `npm run dev` | Run from source and restart on changes |
| `npm run build` / `npm start` | Compile to `dist/` / run the compiled server |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | Unit and integration tests against an in-memory database |
| `npm run seed` | Create the demo household (does nothing if it already exists) |

Migrations run at startup. To change the schema, append to `src/db/migrations.ts`.

If `npm install` cannot download better-sqlite3's prebuilt binary, it compiles one, which needs Python
and a C++ compiler. On recent Node 24 releases a compiled binary can crash when a prepared statement is
garbage-collected. `src/db/index.ts` avoids this by caching every statement, so keep SQL strings constant.

## Environment variables

`.env` is loaded if present; real environment variables take precedence.

| Variable | Default | Notes |
| --- | --- | --- |
| `NODE_ENV` | `development` | Set to `production` when deployed |
| `PORT` | `3000` | |
| `JWT_SECRET` | insecure development value | **Required in production**, at least 32 characters |
| `DATABASE_PATH` | `./data/meal-planner.db` | The directory is created if needed |
| `APP_URL` | `http://localhost:5173` | Frontend URL; invite links are `${APP_URL}/join/${code}` |
| `CORS_ORIGIN` | `*` | Or a comma-separated list of origins |
| `MEALDB_BASE_URL` | `https://www.themealdb.com/api/json/v1/1` | `1` is TheMealDB's public test key |

## Conventions

- Every path below starts with `/api`. Send `Authorization: Bearer <token>` everywhere except
  `/auth/*` and `GET /invites/:code`. Tokens last 7 days.
- Errors are `{ "error": { "message": "...", "details": ... } }`. Validation failures are `400`, with
  Zod issues in `details`.
- Households you do not belong to answer `404`, as if they did not exist. `403` means you are a
  member but may not do that.
- Dates are `YYYY-MM-DD`. Weeks start on Monday, and any date in a week selects it.
- `PATCH` changes only the fields you send. Deletes answer `204`.
- `GET /health` (no `/api`) is an unauthenticated liveness check.

## Endpoints

### Auth and profile

| Method | Path | Body / notes |
| --- | --- | --- |
| POST | `/auth/register` | `{ email, name, password }`, password 8+ characters → `{ token, user }` |
| POST | `/auth/login` | `{ email, password }` → `{ token, user }` |
| GET, PATCH | `/me` | PATCH `{ name }` |
| GET, POST | `/me/dietary-needs` | POST `{ type: diet\|allergy\|dislike, name }` |
| PUT | `/me/dietary-needs` | `{ dietaryNeeds: [{ type, name }] }` replaces them all |
| DELETE | `/me/dietary-needs/:needId` | |

```sh
API=http://localhost:3000/api
TOKEN=$(curl -s $API/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"maya@example.com","password":"demo-password"}' | jq -r .token)
AUTH="Authorization: Bearer $TOKEN"
HOME_ID=$(curl -s $API/households -H "$AUTH" | jq -r '.households[0].id')
```

### Households

| Method | Path | Notes |
| --- | --- | --- |
| GET, POST | `/households` | POST `{ name }`; you become the owner |
| GET, PATCH, DELETE | `/households/:id` | PATCH `{ name }`. Rename and delete are owner-only |
| DELETE | `/households/:id/members/:userId` | The owner removes others; anyone may remove themselves |
| POST | `/households/:id/transfer-ownership` | `{ userId }`, owner-only |
| GET | `/households/:id/dietary-needs` | Needs grouped by member |

An owner must transfer ownership before leaving (`409`). If they are the last member, leaving deletes
the household. When someone leaves, their cooking duties, attendance and item assignments are cleared
and the invites they created are revoked.

### Invites

| Method | Path | Notes |
| --- | --- | --- |
| GET, POST | `/households/:id/invites` | POST `{ email?, maxUses?, expiresInDays? }` |
| DELETE | `/households/:id/invites/:inviteId` | Revokes it; owner or creator only |
| GET | `/invites/:code` | Public preview |
| POST | `/invites/:code/accept` | `{ householdId, alreadyMember }` |

Invites last 7 days by default and allow 10 uses, or 1 if locked to an email. Accepting answers `410`
if the invite is expired, revoked or used up, and `403` if it is for another email address.

```sh
curl -s $API/households/$HOME_ID/invites -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"email":"friend@example.com","expiresInDays":3}'
```

### Recipes

| Method | Path | Notes |
| --- | --- | --- |
| GET, POST | `/households/:id/recipes` | Search / create |
| GET, PATCH, DELETE | `/households/:id/recipes/:recipeId` | `ingredients`, if sent, replaces the whole list |
| GET | `/recipes/external?q=` | Search TheMealDB |
| POST | `/households/:id/recipes/import` | `{ externalId, servings? }` |

```sh
curl -s $API/households/$HOME_ID/recipes -H "$AUTH" -H 'Content-Type: application/json' -d '{
  "title": "Lentil soup", "servings": 4, "prepMinutes": 10, "cookMinutes": 30, "dietTags": ["halal"],
  "ingredients": [
    { "name": "red lentils", "quantity": 250, "unit": "g" },
    { "name": "onion", "quantity": 1, "note": "diced" },
    { "name": "salt" }
  ]
}'
```

Also accepted: `description`, `instructions`, `sourceUrl`, `imageUrl`, and a `category` per ingredient
(guessed if omitted).

Search parameters, all optional and combined with AND:

| Parameter | Meaning |
| --- | --- |
| `q` | Every word appears in the title, description or an ingredient |
| `ingredient`, `excludeIngredient` | Comma-separated. Must contain all / none of them (whole words) |
| `tags` | Comma-separated diet tags the recipe must have |
| `maxTotalMinutes` | Prep plus cook time. Recipes with no times are left out |
| `compatibleFor` | `household`, or comma-separated user ids. Adds `compatibility` to each result and **drops recipes with conflicts** |
| `includeIncompatible` | `true` keeps the conflicting ones, with their issues |
| `sort` | `title` (default), `recent`, `quickest` |
| `limit`, `offset` | Default 20 (maximum 100) and 0. The response includes `total` |

```sh
curl -s "$API/households/$HOME_ID/recipes?compatibleFor=household&maxTotalMinutes=40&sort=quickest" \
  -H "$AUTH"
```

Imports parse measures such as `1 1/2 cups`, `200g` and `½ tsp`; anything unreadable goes into the
ingredient's `note`. TheMealDB gives no serving size, so imports assume 4 unless you pass `servings`.
Importing the same recipe twice returns the first copy.

### Menu

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/households/:id/menu?week=` | Seven days of entries; defaults to this week (UTC) |
| POST | `/households/:id/menu` | `{ date, mealType, recipeId or title, servings?, cookId?, attendeeIds?, notes? }` |
| PATCH, DELETE | `/households/:id/menu/:entryId` | |

`mealType` is `breakfast`, `lunch`, `dinner` or `snack`. Leaving out `attendeeIds`, or sending `null`,
means everyone. `servings` defaults to the number of attendees. `dietaryIssues` covers attendees only.
An entry keeps its title if its recipe is deleted.

```sh
curl -s $API/households/$HOME_ID/menu -H "$AUTH" -H 'Content-Type: application/json' \
  -d '{"date":"2025-06-04","mealType":"dinner","title":"Pizza night","servings":3}'
```

### Shopping lists

| Method | Path | Notes |
| --- | --- | --- |
| GET, POST | `/households/:id/shopping-lists` | POST `{ name, weekStart? }`; one list per week |
| POST | `/households/:id/shopping-lists/generate` | `{ week }` |
| GET, PATCH, DELETE | `/shopping-lists/:listId` | Items grouped by category in aisle order |
| POST | `/shopping-lists/:listId/items` | `{ name, quantity?, unit?, category?, assignedTo?, notes? }` |
| GET, PATCH, DELETE | `/shopping-lists/:listId/items/:itemId` | PATCH also takes `checked` |
| POST | `/shopping-lists/:listId/clear-checked` | `{ removed }` |

```sh
curl -s $API/households/$HOME_ID/shopping-lists/generate -H "$AUTH" \
  -H 'Content-Type: application/json' -d '{"week":"2025-06-04"}'
```

Generating scales each recipe to its entry's servings, then merges ingredients that share a name and a
kind of unit. Weights and volumes add up across units: if every recipe used the same unit it is kept,
otherwise the total is in g/kg or ml/l. Countable units such as cloves and cans only add up with
themselves, and weights never merge with volumes.

Generating again updates the same list:

- Manual items, and generated items whose name, quantity, unit, category or notes you changed, are left
  alone.
- Other generated items get new quantities but stay checked and assigned. If a checked item's quantity
  grows, it stays checked.
- Generated items no longer on the menu are removed, unless they are checked or edited.
- Generated items that you deleted or cleared come back if the menu still needs them.

## Dietary rules

- `vegetarian`, `vegan`, `pescatarian`, `gluten-free`, `dairy-free`, `nut-free` and `egg-free` are
  inferred from ingredient names. Exceptions cover names like coconut milk, nutmeg, eggplant and rice
  flour, and qualifiers like "vegan butter".
- `halal` and `kosher`, and any diet the engine does not know, count only if the recipe declares them.
  Pork and alcohol contradict halal; pork and shellfish contradict kosher.
- A recipe's `dietTags` are the inferred and declared tags, minus any its ingredients contradict.
- Common allergies (dairy, gluten, nuts, peanuts, egg, fish, shellfish, soy, sesame) match a whole
  group of ingredients. Anything else matches as whole words, so a "corn" allergy does not catch
  "cornstarch".
- Diets and allergies produce a `conflict`. Dislikes produce a `warning`, which does not make a recipe
  incompatible.

## Known limitations

- **Dietary checks are heuristic.** They read English ingredient names only. They ignore ingredient
  notes, brands, "may contain" warnings and cross-contamination, and do not check kosher's separation
  of meat and dairy or the source of meat and gelatin.
- **No rate limiting.** Put the API behind a proxy that limits `/api/auth/*` before exposing it.
- **No realtime sync.** Clients must poll, and the last write wins.
- **Emails are not verified**, so an email-locked invite only checks the address typed at sign-up.
- **Passwords cannot be changed or reset, and tokens cannot be revoked** before they expire.
- Units use US customary cups and spoons. Weight and volume are not converted into each other.
- SQLite suits a single server process, not several instances sharing one database.

## Layout

```
src/
  app.ts, server.ts     createApp(ctx) with injectable db, config and recipe provider; entry point
  config.ts, context.ts
  db/                   connection and versioned migrations
  lib/                  http, auth, schemas, dates, text, units, diet, categories
  modules/              auth, me, households, invites, recipes, menu, shopping
scripts/seed.ts
tests/
```
