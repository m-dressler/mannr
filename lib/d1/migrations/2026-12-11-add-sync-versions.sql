-- Versioning for sync: clients keep a copy of the bank and fetch only rows
-- whose `version` is past the global version they last saw. Every synced
-- row carries the global version it last changed at, which triggers stamp
-- on every insert and update, synced rows can no longer be deleted, and
-- vouches no longer updated.
-- `vouch_count` replaces counting a transaction's vouches on every read.
--
-- Existing rows count as written at version 1, so a client syncing from 0
-- fetches everything. Mirrors lib/d1/versioning.sql and the `version` and
-- `vouch_count` columns of the table files; runs once. A second run fails
-- on the `bank_meta` insert, before changing anything, and a failed run is
-- rolled back by D1, so retrying one is safe.
-- The global version of synced data: the latest version any synced row
-- (users, transactions, transaction_vouches) was stamped with
CREATE TABLE IF NOT EXISTS bank_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  version INTEGER NOT NULL
);

INSERT INTO bank_meta (id, version) VALUES (1, 1);

ALTER TABLE users ADD COLUMN version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE transactions ADD COLUMN vouch_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE transactions ADD COLUMN version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE transaction_vouches ADD COLUMN version INTEGER NOT NULL DEFAULT 0;

-- Backfills run before the triggers exist, so they stamp nothing themselves
UPDATE users SET version = 1;
UPDATE transactions
   SET version = 1,
       vouch_count = (SELECT COUNT(*) FROM transaction_vouches
                       WHERE transaction_id = transactions.id);
UPDATE transaction_vouches SET version = 1;

CREATE INDEX IF NOT EXISTS idx_users_version ON users(version);
CREATE INDEX IF NOT EXISTS idx_transactions_version ON transactions(version);
CREATE INDEX IF NOT EXISTS idx_vouches_version ON transaction_vouches(version);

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
