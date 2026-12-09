-- Versioning for sync: clients keep a copy of the bank and fetch only rows
-- whose `version` is past the global version they last saw.
--
-- This file must run after users.sql, transactions.sql and
-- transaction_vouches.sql: its triggers span those tables and it stamps
-- their seeds. `cat lib/d1/*.sql` runs files alphabetically, and "v" sorts
-- after "u". DROP TABLE on those tables drops their triggers along with them.
DROP TABLE IF EXISTS bank_meta;

-- The global version of synced data: the latest version any synced row
-- (users, transactions, transaction_vouches) was stamped with
CREATE TABLE IF NOT EXISTS bank_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  version INTEGER NOT NULL
);

-- The seeds count as written at version 1, as the migration counts existing
-- rows, so a client syncing from 0 fetches everything
INSERT INTO bank_meta (id, version) VALUES (1, 1);
UPDATE users SET version = 1;
UPDATE transactions SET version = 1;
UPDATE transaction_vouches SET version = 1;

-- Every insert or update of a synced row bumps the global version by one
-- and stamps the row with it. The stamp is the only write that changes
-- `version` (always upwards, as the global version is at least every row's),
-- so an update stamps whenever it leaves `version` as it was: that covers
-- every column, later ones included, and the stamp never fires itself.
-- Writing `version` by hand skips the stamp: leave it to these triggers.
CREATE TRIGGER users_versioned_insert AFTER INSERT ON users
BEGIN
  UPDATE bank_meta SET version = version + 1 WHERE id = 1;
  UPDATE users SET version = (SELECT version FROM bank_meta WHERE id = 1)
   WHERE id = NEW.id;
END;

CREATE TRIGGER users_versioned_update AFTER UPDATE ON users
  WHEN NEW.version IS OLD.version
BEGIN
  UPDATE bank_meta SET version = version + 1 WHERE id = 1;
  UPDATE users SET version = (SELECT version FROM bank_meta WHERE id = 1)
   WHERE id = NEW.id;
END;

CREATE TRIGGER transactions_versioned_insert AFTER INSERT ON transactions
BEGIN
  UPDATE bank_meta SET version = version + 1 WHERE id = 1;
  UPDATE transactions SET version = (SELECT version FROM bank_meta WHERE id = 1)
   WHERE id = NEW.id;
END;

CREATE TRIGGER transactions_versioned_update AFTER UPDATE ON transactions
  WHEN NEW.version IS OLD.version
BEGIN
  UPDATE bank_meta SET version = version + 1 WHERE id = 1;
  UPDATE transactions SET version = (SELECT version FROM bank_meta WHERE id = 1)
   WHERE id = NEW.id;
END;

-- A vouch is stamped, then recounted into its transaction's `vouch_count`,
-- whose update stamps the transaction after it
CREATE TRIGGER transaction_vouches_versioned_insert
  AFTER INSERT ON transaction_vouches
BEGIN
  UPDATE bank_meta SET version = version + 1 WHERE id = 1;
  UPDATE transaction_vouches SET version = (SELECT version FROM bank_meta WHERE id = 1)
   WHERE id = NEW.id;
  UPDATE transactions
     SET vouch_count = (SELECT COUNT(*) FROM transaction_vouches
                         WHERE transaction_id = NEW.transaction_id)
   WHERE id = NEW.transaction_id;
END;

-- Vouches are append-only, so `vouch_count` stays their count; only the
-- stamp, which changes `version`, may update one
CREATE TRIGGER transaction_vouches_never_updated
  BEFORE UPDATE ON transaction_vouches
  WHEN NEW.version IS OLD.version
BEGIN
  SELECT RAISE(ABORT, 'vouches are never updated: they are append-only');
END;

-- Synced rows are never deleted: bans and revocations change a status
CREATE TRIGGER users_never_deleted BEFORE DELETE ON users
BEGIN
  SELECT RAISE(ABORT, 'users are never deleted, so sync needs no tombstones: ban instead');
END;

CREATE TRIGGER transactions_never_deleted BEFORE DELETE ON transactions
BEGIN
  SELECT RAISE(ABORT, 'transactions are never deleted, so sync needs no tombstones: revoke instead');
END;

CREATE TRIGGER transaction_vouches_never_deleted BEFORE DELETE ON transaction_vouches
BEGIN
  SELECT RAISE(ABORT, 'vouches are never deleted, so sync needs no tombstones');
END;
