CREATE TABLE annual_budgets (
  year INTEGER PRIMARY KEY CHECK(year BETWEEN 1900 AND 2099),
  revision INTEGER NOT NULL CHECK(revision >= 0),
  data TEXT NOT NULL,
  updated INTEGER NOT NULL
);
