-- Idempotent transaction creation: the create form sends a key generated
-- client-side, and a retried submit with the same key returns the
-- transaction it already created instead of creating another. Keys are per
-- creator, so one user's key can neither block nor reveal another's
-- transaction. NULL for transactions created otherwise (streak payouts,
-- older rows).
ALTER TABLE transactions ADD COLUMN client_key TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_transactions_client_key
  ON transactions(created_by_user_id, client_key) WHERE client_key IS NOT NULL;
