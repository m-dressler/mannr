DROP TABLE IF EXISTS transaction_vouches;

CREATE TABLE IF NOT EXISTS transaction_vouches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  transaction_id INTEGER NOT NULL,
  voucher_user_id INTEGER NOT NULL,
  vouched_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),

  -- Global version (`bank_meta.version`) at which the row last changed,
  -- stamped by the triggers in versioning.sql: clients sync rows past theirs
  version INTEGER NOT NULL DEFAULT 0,

  FOREIGN KEY (transaction_id) REFERENCES transactions(id),
  FOREIGN KEY (voucher_user_id) REFERENCES users(id),

  UNIQUE(transaction_id, voucher_user_id)
);

-- Indexes for performance
CREATE INDEX IF NOT EXISTS idx_vouches_transaction ON transaction_vouches(transaction_id);
CREATE INDEX IF NOT EXISTS idx_vouches_version ON transaction_vouches(version);
