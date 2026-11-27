-- User-selected existing projects use annual budgets only. Stable IDs keep
-- the policy intact when their names, icons, or positions are edited.
CREATE TABLE category_budget_policies (
  category_id INTEGER PRIMARY KEY REFERENCES categories(id),
  period TEXT NOT NULL CHECK(period IN('month','year'))
);
INSERT INTO category_budget_policies(category_id,period) SELECT c.id,'year' FROM categories c LEFT JOIN categories p ON p.id=c.parent JOIN actions a ON a.id=COALESCE(c.action_id,p.action_id) WHERE c.id IN(102,103,104,122) AND a.handle=1 AND a.exempt=0;
