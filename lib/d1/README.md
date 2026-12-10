This directory contains the SQL commands for the D1 database to create the appropriate tables.

To set up locally, run

```sh
cat lib/d1/*.sql | sqlite3 .bindings.local/d1/a59a375a-31e2-4aba-8821-93dff13eb195.sqlite
```

`migrations/` holds non-destructive scripts to apply to an already-seeded
database (the top-level `.sql` files DROP TABLE on every run so they
should not be run against prod). Apply them in date order, each once, with
`wrangler d1 execute <database> --remote --file <migration>`. D1 rolls back
a file that fails, so a failed migration can be retried as is. SQLite can't
guard `ALTER TABLE … ADD COLUMN`, so a migration that adds columns can't run
twice: make its first write one a second run fails on (like a plain
`INSERT`), so it fails before changing anything.

`versioning.sql` must run after the table files (it sorts after `users.sql`):
it creates `bank_meta`, whose `version` every insert or update of a synced
row (users, transactions, transaction_vouches) bumps, and the triggers that
stamp each such row with it, so clients can sync only what changed. Synced
rows can't be deleted, nor vouches updated. Its tests are in `versioning.test.ts`.
