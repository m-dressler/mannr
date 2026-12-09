-- "Log out everywhere": sessions issued before `sessions_valid_after` (epoch
-- ms) are rejected by the middleware. NULL = never logged out everywhere.
ALTER TABLE users ADD COLUMN sessions_valid_after INTEGER;
