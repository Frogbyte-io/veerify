import { readFileSync } from 'node:fs'
import { Client } from 'pg'
import { createDatabaseConnectionConfig } from '../../../server/database/connection-config'

/**
 * Scratch databases for integration suites that need a database of their own (#201). Only the database name changes:
 * host, port and credentials stay whatever the environment points at, so a run never reaches a server it was not
 * given. Prepare one with `createdb <name>` (or `create database`) and `PGDATABASE=<name> yarn db:migrate`.
 */

/** Points `PGDATABASE` (and `DATABASE_URL`, when set) at `name` on the same server. Call before the db module loads. */
export function useScratchDatabase(name: string) {
  const url = process.env.DATABASE_URL?.trim()
  if (url) {
    if (url.startsWith('/')) {
      // A Unix socket path, optionally followed by a space and the database name.
      process.env.DATABASE_URL = `${url.split(' ', 1)[0]} ${name}`
    } else {
      const parsed = new URL(url)
      parsed.pathname = `/${encodeURIComponent(name)}`
      process.env.DATABASE_URL = parsed.toString()
    }
  }
  process.env.PGDATABASE = name
}

function migrationCount(): number {
  const journal = JSON.parse(
    readFileSync(new URL('../../../server/database/migrations/meta/_journal.json', import.meta.url), 'utf8')
  ) as { entries: unknown[] }
  return journal.entries.length
}

/**
 * Why the scratch database cannot be used right now (absent, unreachable, or behind the migrations), or null when it
 * is ready. Suites skip with this reason instead of failing on a missing table.
 */
export async function scratchDatabaseProblem(name: string): Promise<string | null> {
  const prepare = `prepare it with: createdb ${name} && PGDATABASE=${name} yarn db:migrate`
  const client = new Client({ ...createDatabaseConnectionConfig(process.env), connectionTimeoutMillis: 2_000 })
  try {
    await client.connect()
  } catch (error) {
    const code = (error as { code?: string }).code
    return code === '3D000'
      ? `scratch database ${name} does not exist; ${prepare}`
      : `scratch database ${name} is unreachable (${code ?? 'connection failed'})`
  }
  try {
    const { rows } = await client.query<{ n: number }>(`select count(*)::int as n from drizzle.__drizzle_migrations`)
    const applied = rows[0]?.n ?? 0
    const expected = migrationCount()
    return applied < expected
      ? `scratch database ${name} has ${applied} of ${expected} migrations; run PGDATABASE=${name} yarn db:migrate`
      : null
  } catch {
    return `scratch database ${name} is not migrated; ${prepare}`
  } finally {
    await client.end().catch(() => {})
  }
}

/** Logs why a suite is skipped (vitest shows skips without a reason). */
export function reportScratchSkip(file: string, problem: string | null) {
  if (problem) console.warn(`[${file}] skipped: ${problem}`)
}
