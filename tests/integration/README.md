# Integration tests

`yarn test:integration` runs `tests/integration/**` against a real Postgres (and Valkey/Redis for the Redis suites).
The database comes from the environment: `DATABASE_URL`, or `PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE`
(defaults: `localhost:5432`, `veerify` / `veerifypassword`, `veerifydb`). Migrate it first with `yarn db:migrate`.

## Scratch databases

A few suites need a database of their own on the same server, so their rows never mix with the others'. They change only
the database name (`tests/integration/helpers/scratch-db.ts`); host, port and credentials stay what the environment
says. When a scratch database is missing or behind the migrations, the suite is skipped and prints how to prepare it.

| Suite                              | Database                 |
| ---------------------------------- | ------------------------ |
| `backfill-sending-domains.test.ts` | `veerify_backfill`       |
| `domain-status-refresh.test.ts`    | `veerify_domain_refresh` |

Prepare one (on the server your `PG*` / `DATABASE_URL` point at):

```bash
createdb veerify_backfill && PGDATABASE=veerify_backfill yarn db:migrate
```

Run `PGDATABASE=<name> yarn db:migrate` again after pulling new migrations.
