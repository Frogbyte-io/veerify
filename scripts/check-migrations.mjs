// Checks the Drizzle migration journal before a branch merges (CI, Lint job; locally `yarn db:check-migrations`).
//
// Parallel branches each run `db:generate` and take the same next number. Git then sees a conflict in _journal.json,
// and a careless resolution can leave two migrations with one number, or a renumbered migration whose `when` is older
// than one already on main. Drizzle's migrator applies only entries whose `when` is newer than the last applied one,
// so such a migration is skipped in production without an error. This script fails when:
//   - main's migrations are not, unchanged, the start of this branch's journal (rebase on main and regenerate);
//   - an index, tag number or `when` is out of order or duplicated, or a new migration lacks its SQL file or snapshot;
//   - a snapshot's prevId does not point at the snapshot before it (a renamed instead of regenerated migration).
//
// Usage: node scripts/check-migrations.mjs [baseRef]   (baseRef defaults to origin/main)

import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const MIGRATIONS_DIR = 'server/database/migrations'
const JOURNAL_PATH = `${MIGRATIONS_DIR}/meta/_journal.json`
const FIX_HINT =
  'Rebase on main, delete this branch’s migration files and journal entries, and run `yarn db:generate` again.'

const pad = (idx) => String(idx).padStart(4, '0')

/**
 * @param {{
 *   baseEntries: Array<{ idx: number, tag: string, when: number }> | null,
 *   entries: Array<{ idx: number, tag: string, when: number }>,
 *   sqlTags: string[],
 *   snapshots: Map<number, { id: string, prevId: string }>,
 *   baseSqlTags?: string[] | null,
 *   baseSnapshotIdxs?: number[] | null,
 * }} input
 * @returns {string[]} problems, empty when the branch is fine
 */
export function findMigrationProblems({
  baseEntries,
  entries,
  sqlTags,
  snapshots,
  baseSqlTags = null,
  baseSnapshotIdxs = null,
}) {
  const problems = []

  if (baseEntries) {
    for (let i = 0; i < baseEntries.length; i++) {
      const base = baseEntries[i]
      const head = entries[i]
      if (!head) {
        problems.push(`Main has migration ${base.tag} that this branch does not. ${FIX_HINT}`)
        break
      }
      if (head.tag !== base.tag || head.when !== base.when || head.idx !== base.idx) {
        problems.push(`Migration ${pad(base.idx)} is ${base.tag} on main but ${head.tag} on this branch. ${FIX_HINT}`)
      }
    }
  }

  const seenTags = new Set()
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    if (entry.idx !== i) problems.push(`Journal entry ${i} (${entry.tag}) has idx ${entry.idx}.`)
    const match = /^(\d{4})_/.exec(entry.tag)
    if (!match || Number(match[1]) !== entry.idx) {
      problems.push(`Migration ${entry.tag} does not start with its index ${pad(entry.idx)}_.`)
    }
    if (seenTags.has(entry.tag)) problems.push(`Migration ${entry.tag} is in the journal twice.`)
    seenTags.add(entry.tag)
    const prev = entries[i - 1]
    if (prev && !(entry.when > prev.when)) {
      problems.push(
        `Migration ${entry.tag} has \`when\` ${entry.when}, not later than ${prev.tag} (${prev.when}). ` +
          `Drizzle would skip it on any database that already has ${prev.tag}. ${FIX_HINT}`
      )
    }
  }

  // Main's own history has a few old irregularities (a stray 0009 file, no 0005/0006 snapshots). Files that exist on
  // main are only required to still exist; everything else is checked as new.
  const firstNew = baseEntries ? baseEntries.length : 0
  const newEntries = entries.filter((entry) => entry.idx >= firstNew)
  const journalTags = new Set(entries.map((entry) => entry.tag))
  const sqlTagSet = new Set(sqlTags)
  const baseSqlSet = new Set(baseSqlTags ?? [])
  for (const tag of baseSqlSet) {
    if (!sqlTagSet.has(tag)) {
      problems.push(`${MIGRATIONS_DIR}/${tag}.sql is on main but not on this branch (deleted or renamed).`)
    }
  }
  for (const idx of baseSnapshotIdxs ?? []) {
    if (!snapshots.has(idx)) problems.push(`meta/${pad(idx)}_snapshot.json is on main but not on this branch.`)
  }
  const newSqlTags = sqlTags.filter((tag) => !baseSqlSet.has(tag))
  for (const tag of newSqlTags) {
    if (!journalTags.has(tag)) problems.push(`${MIGRATIONS_DIR}/${tag}.sql is not in the journal.`)
    const other = sqlTags.find((candidate) => candidate !== tag && candidate.slice(0, 4) === tag.slice(0, 4))
    if (other && (baseSqlSet.has(other) || other < tag)) {
      problems.push(`Two migration files share number ${tag.slice(0, 4)}: ${other}.sql and ${tag}.sql.`)
    }
  }
  for (const entry of newEntries) {
    if (!sqlTagSet.has(entry.tag)) problems.push(`Journal entry ${entry.tag} has no ${entry.tag}.sql file.`)
  }

  for (const entry of newEntries) {
    const snapshot = snapshots.get(entry.idx)
    if (!snapshot) {
      problems.push(`Migration ${entry.tag} has no meta/${pad(entry.idx)}_snapshot.json.`)
      continue
    }
    const prevSnapshot = entry.idx > 0 ? snapshots.get(entry.idx - 1) : null
    if (entry.idx > 0 && !prevSnapshot) {
      problems.push(`Migration ${entry.tag} follows a migration with no meta/${pad(entry.idx - 1)}_snapshot.json.`)
    } else if (prevSnapshot && snapshot.prevId !== prevSnapshot.id) {
      problems.push(
        `meta/${pad(entry.idx)}_snapshot.json does not follow meta/${pad(entry.idx - 1)}_snapshot.json ` +
          `(prevId ${snapshot.prevId}, expected ${prevSnapshot.id}). ${FIX_HINT}`
      )
    }
  }
  const baseSnapshotSet = new Set(baseSnapshotIdxs ?? [])
  for (const idx of snapshots.keys()) {
    if (!baseSnapshotSet.has(idx) && !entries.some((entry) => entry.idx === idx)) {
      problems.push(`meta/${pad(idx)}_snapshot.json has no journal entry.`)
    }
  }

  return problems
}

function readWorkingTree(root) {
  const dir = join(root, MIGRATIONS_DIR)
  const entries = JSON.parse(readFileSync(join(root, JOURNAL_PATH), 'utf8')).entries
  const sqlTags = readdirSync(dir)
    .filter((name) => name.endsWith('.sql'))
    .map((name) => name.slice(0, -'.sql'.length))
    .sort()
  const snapshots = new Map()
  for (const name of readdirSync(join(dir, 'meta'))) {
    const match = /^(\d{4})_snapshot\.json$/.exec(name)
    if (!match) continue
    const { id, prevId } = JSON.parse(readFileSync(join(dir, 'meta', name), 'utf8'))
    snapshots.set(Number(match[1]), { id, prevId })
  }
  return { entries, sqlTags, snapshots }
}

function readBase(root, baseRef) {
  const git = (args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  try {
    const baseEntries = JSON.parse(git(['show', `${baseRef}:${JOURNAL_PATH}`])).entries
    const files = git(['ls-tree', '-r', '--name-only', baseRef, '--', `${MIGRATIONS_DIR}/`])
      .split('\n')
      .filter(Boolean)
      .map((path) => path.slice(MIGRATIONS_DIR.length + 1))
    const baseSqlTags = files.filter((name) => /^[^/]+\.sql$/.test(name)).map((name) => name.slice(0, -'.sql'.length))
    const baseSnapshotIdxs = files
      .map((name) => /^meta\/(\d{4})_snapshot\.json$/.exec(name))
      .filter(Boolean)
      .map((match) => Number(match[1]))
    return { baseEntries, baseSqlTags, baseSnapshotIdxs }
  } catch (error) {
    throw new Error(
      `Could not read ${JOURNAL_PATH} at ${baseRef} (run \`git fetch origin main\` first): ${error.stderr || error.message}`
    )
  }
}

function main() {
  const root = resolve(fileURLToPath(import.meta.url), '../..')
  const baseRef = process.argv[2] || 'origin/main'
  if (!existsSync(join(root, JOURNAL_PATH))) {
    console.error(`No ${JOURNAL_PATH}.`)
    process.exit(1)
  }
  const head = readWorkingTree(root)
  const base = readBase(root, baseRef)
  const { baseEntries } = base
  const problems = findMigrationProblems({ ...base, ...head })
  if (problems.length) {
    console.error(`Migration check failed against ${baseRef}:`)
    for (const problem of problems) console.error(`  - ${problem}`)
    process.exit(1)
  }
  const added = head.entries.slice(baseEntries.length).map((entry) => entry.tag)
  console.log(
    `Migrations OK against ${baseRef}: ${head.entries.length} in the journal` +
      (added.length ? `, new on this branch: ${added.join(', ')}.` : ', none new on this branch.')
  )
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
