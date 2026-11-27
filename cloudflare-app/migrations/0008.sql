-- Household authentication is separate from the legacy single-owner users/sessions.
-- The member identity is initialized by the household setup flow, not by migration.
CREATE TABLE household_users (
  member_key TEXT PRIMARY KEY NOT NULL CHECK(member_key IN ('primary','partner')),
  username TEXT NOT NULL UNIQUE,
  salt TEXT NOT NULL,
  password_hash TEXT NOT NULL
);

CREATE TABLE household_sessions (
  token_hash TEXT PRIMARY KEY,
  member_key TEXT NOT NULL REFERENCES household_users(member_key),
  expires INTEGER NOT NULL
);

CREATE TABLE household_ledger (
  id INTEGER PRIMARY KEY CHECK(id=1),
  member_key TEXT NOT NULL UNIQUE CHECK(member_key IN ('primary','partner'))
);
