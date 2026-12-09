-- "Log out everywhere": every token carries the `session_version` it was
-- minted at, and logging out everywhere bumps it, voiding all of them.
ALTER TABLE users ADD COLUMN session_version INTEGER NOT NULL DEFAULT 0;
