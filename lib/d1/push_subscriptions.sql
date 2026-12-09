DROP TABLE IF EXISTS push_subscriptions;

-- One row per device a user turned notifications on for. `endpoint` is the
-- browser's push service URL; `p256dh` and `auth` encrypt messages to it.
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  endpoint TEXT UNIQUE NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  -- Epoch ms of the latest (re)subscription
  created_at INTEGER NOT NULL,

  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions(user_id);
