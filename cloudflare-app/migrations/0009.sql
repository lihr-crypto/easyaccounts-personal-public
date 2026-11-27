-- Per-ledger financial metadata. Authentication and immutable ledger ownership
-- live separately in 0008 and must never be restored from a financial backup.
CREATE TABLE family_categories (
  key TEXT PRIMARY KEY,
  category_id INTEGER NOT NULL UNIQUE REFERENCES categories(id),
  group_name TEXT NOT NULL CHECK(group_name IN('variable','fixed','income'))
);
CREATE TABLE family_category_aliases (
  source_id INTEGER PRIMARY KEY REFERENCES categories(id),
  target_id INTEGER NOT NULL REFERENCES categories(id),
  CHECK(source_id<>target_id)
);
CREATE TABLE family_funding (
  month TEXT PRIMARY KEY,
  revision INTEGER NOT NULL CHECK(revision>=1),
  salary_budget INTEGER NOT NULL CHECK(salary_budget>=0),
  nisa_budget INTEGER NOT NULL CHECK(nisa_budget>=0),
  nisa_actual INTEGER CHECK(nisa_actual IS NULL OR nisa_actual>=0)
);
CREATE TABLE family_plan_state (
  id INTEGER PRIMARY KEY CHECK(id=1),
  member_key TEXT NOT NULL CHECK(member_key IN('primary','partner')),
  year INTEGER NOT NULL,
  start_month TEXT NOT NULL,
  guard INTEGER NOT NULL CHECK(guard=1)
);
