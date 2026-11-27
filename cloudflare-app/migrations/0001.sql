PRAGMA foreign_keys=ON;
CREATE TABLE ledger_profile (id INTEGER PRIMARY KEY CHECK(id=1), currency TEXT NOT NULL CHECK(currency='JPY'));
INSERT INTO ledger_profile VALUES(1,'JPY');
CREATE TABLE users (id INTEGER PRIMARY KEY CHECK(id=1),username TEXT NOT NULL UNIQUE, salt TEXT NOT NULL, password_hash TEXT NOT NULL);
CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, username TEXT NOT NULL REFERENCES users(username), expires INTEGER NOT NULL);
CREATE TABLE login_limits (bucket TEXT PRIMARY KEY, attempts INTEGER NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE accounts (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, money INTEGER NOT NULL DEFAULT 0 CHECK(typeof(money)='integer'), exempt_money INTEGER NOT NULL DEFAULT 0 CHECK(typeof(exempt_money)='integer'), account_type INTEGER NOT NULL DEFAULT 0 CHECK(account_type IN(0,1)), note TEXT NOT NULL DEFAULT '', card TEXT NOT NULL DEFAULT '', disabled INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE actions (id INTEGER PRIMARY KEY, name TEXT NOT NULL, handle INTEGER NOT NULL CHECK(handle IN(0,1,2)), exempt INTEGER NOT NULL DEFAULT 0, exempt_mode INTEGER NOT NULL DEFAULT 0 CHECK(exempt_mode IN(0,1,2,3)), disabled INTEGER NOT NULL DEFAULT 0);
CREATE TABLE categories (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, action_id INTEGER REFERENCES actions(id), parent INTEGER NOT NULL DEFAULT -1, archived INTEGER NOT NULL DEFAULT 0, disabled INTEGER NOT NULL DEFAULT 0, analysis_disabled INTEGER NOT NULL DEFAULT 0);
CREATE TABLE drafts (id TEXT PRIMARY KEY, state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN('pending','saved','cancelled')), created_at INTEGER NOT NULL, legacy_json TEXT, expires INTEGER);
CREATE TABLE flows (id INTEGER PRIMARY KEY AUTOINCREMENT, request_id TEXT NOT NULL UNIQUE, payload_hash TEXT NOT NULL, money INTEGER NOT NULL CHECK(typeof(money)='integer' AND money>0), fdate TEXT NOT NULL, account_id INTEGER NOT NULL REFERENCES accounts(id), account_to_id INTEGER REFERENCES accounts(id), action_id INTEGER NOT NULL REFERENCES actions(id), type_id INTEGER NOT NULL REFERENCES categories(id), handle INTEGER NOT NULL CHECK(handle IN(0,1,2)), exempt INTEGER NOT NULL, exempt_mode INTEGER NOT NULL, note TEXT NOT NULL DEFAULT '', collect INTEGER NOT NULL DEFAULT 0, disabled INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL DEFAULT 'manual', CHECK(handle<>2 OR (account_to_id IS NOT NULL AND account_to_id<>account_id)));
CREATE INDEX flows_month ON flows(fdate,disabled);
CREATE TABLE budgets(month TEXT PRIMARY KEY,revision INTEGER NOT NULL,data TEXT NOT NULL,updated INTEGER NOT NULL);
CREATE TABLE tags(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,color TEXT NOT NULL DEFAULT '#5f806b');
CREATE TABLE templates(id INTEGER PRIMARY KEY AUTOINCREMENT,data TEXT NOT NULL);
CREATE TRIGGER flow_validate BEFORE INSERT ON flows BEGIN
  SELECT RAISE(ABORT,'invalid source account') WHERE NOT EXISTS(SELECT 1 FROM accounts WHERE id=NEW.account_id AND disabled=0);
  SELECT RAISE(ABORT,'invalid destination account') WHERE NEW.handle=2 AND NOT EXISTS(SELECT 1 FROM accounts WHERE id=NEW.account_to_id AND disabled=0);
  SELECT RAISE(ABORT,'action changed') WHERE NOT EXISTS(SELECT 1 FROM actions WHERE id=NEW.action_id AND disabled=0 AND handle=NEW.handle AND exempt=NEW.exempt AND exempt_mode=NEW.exempt_mode);
  SELECT RAISE(ABORT,'invalid category') WHERE NOT EXISTS(SELECT 1 FROM categories c LEFT JOIN categories p ON p.id=c.parent WHERE c.id=NEW.type_id AND c.disabled=0 AND c.archived=0 AND COALESCE(c.action_id,p.action_id)=NEW.action_id);
  SELECT RAISE(ABORT,'category is group') WHERE EXISTS(SELECT 1 FROM categories WHERE parent=NEW.type_id AND disabled=0 AND archived=0);
END;
-- Balance and exemption changes share the INSERT transaction; replaying a request never fires them twice.
CREATE TRIGGER flow_insert_balance AFTER INSERT ON flows WHEN NEW.disabled=0 BEGIN
  UPDATE accounts SET money=money+NEW.money WHERE NEW.handle=0 AND id=NEW.account_id;
  UPDATE accounts SET money=money-NEW.money WHERE NEW.handle IN(1,2) AND id=NEW.account_id;
  UPDATE accounts SET money=money+NEW.money WHERE NEW.handle=2 AND id=NEW.account_to_id;
  UPDATE accounts SET exempt_money=exempt_money+NEW.money WHERE NEW.handle=0 AND NEW.exempt=1 AND id=NEW.account_id;
  UPDATE accounts SET exempt_money=exempt_money-NEW.money WHERE NEW.handle=1 AND NEW.exempt=1 AND id=NEW.account_id;
  UPDATE accounts SET exempt_money=exempt_money-NEW.money WHERE NEW.handle=2 AND NEW.exempt_mode IN(1,3) AND id=NEW.account_id;
  UPDATE accounts SET exempt_money=exempt_money+NEW.money WHERE NEW.handle=2 AND NEW.exempt_mode IN(2,3) AND id=NEW.account_to_id;
END;
CREATE TRIGGER flow_disable_balance AFTER UPDATE OF disabled ON flows WHEN OLD.disabled=0 AND NEW.disabled=1 BEGIN
  UPDATE accounts SET money=money-OLD.money WHERE OLD.handle=0 AND id=OLD.account_id;
  UPDATE accounts SET money=money+OLD.money WHERE OLD.handle IN(1,2) AND id=OLD.account_id;
  UPDATE accounts SET money=money-OLD.money WHERE OLD.handle=2 AND id=OLD.account_to_id;
  UPDATE accounts SET exempt_money=exempt_money-OLD.money WHERE OLD.handle=0 AND OLD.exempt=1 AND id=OLD.account_id;
  UPDATE accounts SET exempt_money=exempt_money+OLD.money WHERE OLD.handle=1 AND OLD.exempt=1 AND id=OLD.account_id;
  UPDATE accounts SET exempt_money=exempt_money+OLD.money WHERE OLD.handle=2 AND OLD.exempt_mode IN(1,3) AND id=OLD.account_id;
  UPDATE accounts SET exempt_money=exempt_money-OLD.money WHERE OLD.handle=2 AND OLD.exempt_mode IN(2,3) AND id=OLD.account_to_id;
END;
