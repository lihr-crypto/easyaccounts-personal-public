-- Idempotency records keep a category create request tied to exactly one category.
CREATE TABLE category_creation_requests (
  request_id TEXT PRIMARY KEY CHECK(length(request_id)>=12 AND length(request_id)<=100),
  direction TEXT NOT NULL CHECK(direction IN('expense','income')),
  name TEXT NOT NULL CHECK(length(name)>0 AND length(name)<=50),
  icon TEXT NOT NULL,
  category_id INTEGER REFERENCES categories(id)
);

-- D1 batches use the singleton row as a transactional assertion.  The CHECKs
-- make a stale or incomplete order fail the whole batch after CAS updates.
CREATE TABLE category_order_guards (
  id INTEGER PRIMARY KEY CHECK(id=1),
  expected_count INTEGER NOT NULL CHECK(expected_count>=0),
  changed_count INTEGER NOT NULL CHECK(changed_count>=0),
  expected_ids TEXT NOT NULL,
  actual_ids TEXT NOT NULL,
  CHECK(changed_count=expected_count),
  CHECK(expected_ids=actual_ids)
);
