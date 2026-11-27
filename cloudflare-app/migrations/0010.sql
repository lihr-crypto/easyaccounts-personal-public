-- Budget membership is independent of accounting category archival.
-- Existing limits and historical transactions are retained when excluded.
ALTER TABLE category_budget_policies ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN(0,1));
ALTER TABLE category_budget_policies ADD COLUMN revision INTEGER NOT NULL DEFAULT 0 CHECK(revision>=0);
