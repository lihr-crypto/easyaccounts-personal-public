ALTER TABLE flows ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
CREATE TRIGGER flow_update_validate BEFORE UPDATE OF money,fdate,account_id,account_to_id,action_id,type_id,handle,exempt,exempt_mode ON flows WHEN NEW.disabled=0 BEGIN
  SELECT RAISE(ABORT,'invalid source account') WHERE NOT EXISTS(SELECT 1 FROM accounts WHERE id=NEW.account_id AND disabled=0);
  SELECT RAISE(ABORT,'invalid destination account') WHERE NEW.handle=2 AND NOT EXISTS(SELECT 1 FROM accounts WHERE id=NEW.account_to_id AND disabled=0);
  SELECT RAISE(ABORT,'action changed') WHERE NOT EXISTS(SELECT 1 FROM actions WHERE id=NEW.action_id AND disabled=0 AND handle=NEW.handle AND exempt=NEW.exempt AND exempt_mode=NEW.exempt_mode);
  SELECT RAISE(ABORT,'invalid category') WHERE NOT EXISTS(SELECT 1 FROM categories c LEFT JOIN categories p ON p.id=c.parent WHERE c.id=NEW.type_id AND c.disabled=0 AND c.archived=0 AND COALESCE(c.action_id,p.action_id)=NEW.action_id);
  SELECT RAISE(ABORT,'category is group') WHERE EXISTS(SELECT 1 FROM categories WHERE parent=NEW.type_id AND disabled=0 AND archived=0);
END;
-- Reverse the old entry and apply the replacement inside the same SQLite transaction.
CREATE TRIGGER flow_update_balance AFTER UPDATE OF money,account_id,account_to_id,handle,exempt,exempt_mode ON flows WHEN OLD.disabled=0 AND NEW.disabled=0 BEGIN
  UPDATE accounts SET money=money-OLD.money WHERE OLD.handle=0 AND id=OLD.account_id;
  UPDATE accounts SET money=money+OLD.money WHERE OLD.handle IN(1,2) AND id=OLD.account_id;
  UPDATE accounts SET money=money-OLD.money WHERE OLD.handle=2 AND id=OLD.account_to_id;
  UPDATE accounts SET exempt_money=exempt_money-OLD.money WHERE OLD.handle=0 AND OLD.exempt=1 AND id=OLD.account_id;
  UPDATE accounts SET exempt_money=exempt_money+OLD.money WHERE OLD.handle=1 AND OLD.exempt=1 AND id=OLD.account_id;
  UPDATE accounts SET exempt_money=exempt_money+OLD.money WHERE OLD.handle=2 AND OLD.exempt_mode IN(1,3) AND id=OLD.account_id;
  UPDATE accounts SET exempt_money=exempt_money-OLD.money WHERE OLD.handle=2 AND OLD.exempt_mode IN(2,3) AND id=OLD.account_to_id;
  UPDATE accounts SET money=money+NEW.money WHERE NEW.handle=0 AND id=NEW.account_id;
  UPDATE accounts SET money=money-NEW.money WHERE NEW.handle IN(1,2) AND id=NEW.account_id;
  UPDATE accounts SET money=money+NEW.money WHERE NEW.handle=2 AND id=NEW.account_to_id;
  UPDATE accounts SET exempt_money=exempt_money+NEW.money WHERE NEW.handle=0 AND NEW.exempt=1 AND id=NEW.account_id;
  UPDATE accounts SET exempt_money=exempt_money-NEW.money WHERE NEW.handle=1 AND NEW.exempt=1 AND id=NEW.account_id;
  UPDATE accounts SET exempt_money=exempt_money-NEW.money WHERE NEW.handle=2 AND NEW.exempt_mode IN(1,3) AND id=NEW.account_id;
  UPDATE accounts SET exempt_money=exempt_money+NEW.money WHERE NEW.handle=2 AND NEW.exempt_mode IN(2,3) AND id=NEW.account_to_id;
END;
