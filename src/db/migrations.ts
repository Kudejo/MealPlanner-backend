/**
 * Ordered schema migrations. Migration N (1-based) moves PRAGMA user_version
 * from N-1 to N. Never edit a released migration; append a new one.
 */
export const migrations: readonly string[] = [
  `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE dietary_needs (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type TEXT NOT NULL CHECK (type IN ('diet', 'allergy', 'dislike')),
    name TEXT NOT NULL COLLATE NOCASE,
    created_at TEXT NOT NULL,
    UNIQUE (user_id, type, name)
  );

  CREATE TABLE households (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE household_members (
    household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
    joined_at TEXT NOT NULL,
    PRIMARY KEY (household_id, user_id)
  );
  CREATE INDEX idx_members_user ON household_members(user_id);
  CREATE UNIQUE INDEX idx_one_owner ON household_members(household_id) WHERE role = 'owner';

  CREATE TABLE invites (
    id TEXT PRIMARY KEY,
    household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    code TEXT NOT NULL UNIQUE,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    email TEXT COLLATE NOCASE,
    max_uses INTEGER NOT NULL CHECK (max_uses > 0),
    uses INTEGER NOT NULL DEFAULT 0,
    expires_at TEXT NOT NULL,
    revoked_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX idx_invites_household ON invites(household_id);

  CREATE TABLE recipes (
    id TEXT PRIMARY KEY,
    household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT,
    instructions TEXT,
    servings INTEGER NOT NULL CHECK (servings > 0),
    prep_minutes INTEGER,
    cook_minutes INTEGER,
    diet_tags TEXT NOT NULL DEFAULT '[]',
    source_url TEXT,
    image_url TEXT,
    external_id TEXT,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX idx_recipes_household ON recipes(household_id);
  CREATE UNIQUE INDEX idx_recipes_external ON recipes(household_id, external_id)
    WHERE external_id IS NOT NULL;

  CREATE TABLE recipe_ingredients (
    id TEXT PRIMARY KEY,
    recipe_id TEXT NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    quantity REAL,
    unit TEXT,
    category TEXT NOT NULL,
    note TEXT,
    position INTEGER NOT NULL
  );
  CREATE INDEX idx_ingredients_recipe ON recipe_ingredients(recipe_id);

  CREATE TABLE menu_entries (
    id TEXT PRIMARY KEY,
    household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    date TEXT NOT NULL,
    meal_type TEXT NOT NULL CHECK (meal_type IN ('breakfast', 'lunch', 'dinner', 'snack')),
    recipe_id TEXT REFERENCES recipes(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    servings INTEGER NOT NULL CHECK (servings > 0),
    cook_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    attendee_ids TEXT,
    notes TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX idx_menu_household_date ON menu_entries(household_id, date);
  CREATE INDEX idx_menu_recipe ON menu_entries(recipe_id);

  CREATE TABLE shopping_lists (
    id TEXT PRIMARY KEY,
    household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    week_start TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX idx_lists_week ON shopping_lists(household_id, week_start)
    WHERE week_start IS NOT NULL;
  CREATE INDEX idx_lists_household ON shopping_lists(household_id);

  CREATE TABLE shopping_items (
    id TEXT PRIMARY KEY,
    list_id TEXT NOT NULL REFERENCES shopping_lists(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    quantity REAL,
    unit TEXT,
    category TEXT NOT NULL,
    checked INTEGER NOT NULL DEFAULT 0,
    checked_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    assigned_to TEXT REFERENCES users(id) ON DELETE SET NULL,
    notes TEXT,
    source TEXT NOT NULL CHECK (source IN ('generated', 'manual')),
    gen_key TEXT,
    edited INTEGER NOT NULL DEFAULT 0,
    recipe_ids TEXT NOT NULL DEFAULT '[]',
    position INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX idx_items_list ON shopping_items(list_id);
  CREATE UNIQUE INDEX idx_items_gen_key ON shopping_items(list_id, gen_key)
    WHERE gen_key IS NOT NULL;
  `,
];
