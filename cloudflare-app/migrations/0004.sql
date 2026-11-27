CREATE TABLE category_preferences(category_id INTEGER PRIMARY KEY REFERENCES categories(id),name TEXT NOT NULL CHECK(length(name)>0 AND length(name)<=50),icon TEXT NOT NULL,position INTEGER NOT NULL,revision INTEGER NOT NULL);
CREATE TRIGGER category_preference_insert AFTER INSERT ON category_preferences BEGIN
  UPDATE categories SET name=NEW.name WHERE id=NEW.category_id;
END;
CREATE TRIGGER category_preference_update AFTER UPDATE OF name ON category_preferences BEGIN
  UPDATE categories SET name=NEW.name WHERE id=NEW.category_id;
END;
CREATE TRIGGER category_name_revision AFTER UPDATE OF name ON categories WHEN EXISTS(SELECT 1 FROM category_preferences WHERE category_id=NEW.id AND name<>NEW.name) BEGIN
  UPDATE category_preferences SET name=NEW.name,revision=revision+1 WHERE category_id=NEW.id;
END;
CREATE TABLE asset_snapshots(day TEXT PRIMARY KEY,assets INTEGER NOT NULL,liabilities INTEGER NOT NULL,exempt_amount INTEGER NOT NULL,net_assets INTEGER NOT NULL,updated INTEGER NOT NULL);
-- Snapshots record only observed changes from now onward; no past balances are invented.
CREATE TRIGGER account_insert_snapshot AFTER INSERT ON accounts BEGIN
  INSERT INTO asset_snapshots(day,assets,liabilities,exempt_amount,net_assets,updated)
    SELECT date('now','+9 hours'),COALESCE(SUM(MAX(money,0)),0),-COALESCE(SUM(MIN(money,0)),0),COALESCE(SUM(exempt_money),0),COALESCE(SUM(money-exempt_money),0),unixepoch()*1000 FROM accounts WHERE disabled=0
    ON CONFLICT(day) DO UPDATE SET assets=excluded.assets,liabilities=excluded.liabilities,exempt_amount=excluded.exempt_amount,net_assets=excluded.net_assets,updated=excluded.updated;
END;
CREATE TRIGGER account_update_snapshot AFTER UPDATE OF money,exempt_money,disabled ON accounts BEGIN
  INSERT INTO asset_snapshots(day,assets,liabilities,exempt_amount,net_assets,updated)
    SELECT date('now','+9 hours'),COALESCE(SUM(MAX(money,0)),0),-COALESCE(SUM(MIN(money,0)),0),COALESCE(SUM(exempt_money),0),COALESCE(SUM(money-exempt_money),0),unixepoch()*1000 FROM accounts WHERE disabled=0
    ON CONFLICT(day) DO UPDATE SET assets=excluded.assets,liabilities=excluded.liabilities,exempt_amount=excluded.exempt_amount,net_assets=excluded.net_assets,updated=excluded.updated;
END;
CREATE TRIGGER account_delete_snapshot AFTER DELETE ON accounts BEGIN
  INSERT INTO asset_snapshots(day,assets,liabilities,exempt_amount,net_assets,updated)
    SELECT date('now','+9 hours'),COALESCE(SUM(MAX(money,0)),0),-COALESCE(SUM(MIN(money,0)),0),COALESCE(SUM(exempt_money),0),COALESCE(SUM(money-exempt_money),0),unixepoch()*1000 FROM accounts WHERE disabled=0
    ON CONFLICT(day) DO UPDATE SET assets=excluded.assets,liabilities=excluded.liabilities,exempt_amount=excluded.exempt_amount,net_assets=excluded.net_assets,updated=excluded.updated;
END;
