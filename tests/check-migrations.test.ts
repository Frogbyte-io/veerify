import { describe, expect, it } from 'vitest'

const { findMigrationProblems } = await import('../scripts/check-migrations.mjs')

type Entry = { idx: number; tag: string; when: number }

const main: Entry[] = [
  { idx: 0, tag: '0000_init', when: 100 },
  { idx: 1, tag: '0001_users', when: 200 },
  { idx: 2, tag: '0002_notification_email', when: 300 },
]

function snapshotsFor(entries: Entry[]) {
  return new Map(
    entries.map((entry) => [
      entry.idx,
      { id: `id-${entry.tag}`, prevId: entry.idx ? `id-${entries[entry.idx - 1].tag}` : '0' },
    ])
  )
}

function branch(entries: Entry[], overrides: Partial<Parameters<typeof findMigrationProblems>[0]> = {}) {
  return findMigrationProblems({
    baseEntries: main,
    entries,
    sqlTags: entries.map((entry) => entry.tag),
    snapshots: snapshotsFor(entries),
    ...overrides,
  })
}

describe('migration collision check', () => {
  it('accepts a branch without new migrations', () => {
    expect(branch(main)).toEqual([])
  })

  it('accepts a branch that adds the next migration after main', () => {
    expect(branch([...main, { idx: 3, tag: '0003_snooze', when: 400 }])).toEqual([])
  })

  it('refuses a branch whose migration took a number main already uses', () => {
    const entries = [...main.slice(0, 2), { idx: 2, tag: '0002_snooze', when: 250 }]
    const problems = branch(entries)
    expect(problems.join('\n')).toContain('Migration 0002 is 0002_notification_email on main but 0002_snooze')
  })

  it('refuses a branch that is behind main', () => {
    const problems = branch(main.slice(0, 2))
    expect(problems.join('\n')).toContain('Main has migration 0002_notification_email that this branch does not')
  })

  it('refuses a renumbered migration whose when is older than main’s last one', () => {
    const problems = branch([...main, { idx: 3, tag: '0003_snooze', when: 250 }])
    expect(problems.join('\n')).toContain('Drizzle would skip it')
  })

  it('refuses a renamed migration whose snapshot still follows the old parent', () => {
    const entries = [...main, { idx: 3, tag: '0003_snooze', when: 400 }]
    const snapshots = snapshotsFor(entries)
    snapshots.set(3, { id: 'id-0003_snooze', prevId: 'id-0001_users' })
    expect(branch(entries, { snapshots }).join('\n')).toContain('meta/0003_snapshot.json does not follow')
  })

  it('refuses two new migrations with one number and a tag that does not match its index', () => {
    const entries = [...main, { idx: 3, tag: '0003_snooze', when: 400 }, { idx: 4, tag: '0003_undo', when: 500 }]
    const problems = branch(entries).join('\n')
    expect(problems).toContain('0003_undo does not start with its index 0004_')
    expect(problems).toContain('Two migration files share number 0003')
  })

  it('refuses new migrations without their SQL file or snapshot, and stray new files', () => {
    const entries = [...main, { idx: 3, tag: '0003_snooze', when: 400 }]
    const snapshots = snapshotsFor(main)
    const problems = branch(entries, { sqlTags: [...main.map((e) => e.tag), '0004_orphan'], snapshots }).join('\n')
    expect(problems).toContain('Journal entry 0003_snooze has no 0003_snooze.sql file')
    expect(problems).toContain('0004_orphan.sql is not in the journal')
    expect(problems).toContain('Migration 0003_snooze has no meta/0003_snapshot.json')
  })

  it('leaves irregularities in main’s own history alone', () => {
    const snapshots = snapshotsFor(main)
    snapshots.delete(1)
    const sqlTags = [...main.map((e) => e.tag), '0001_legacy']
    expect(branch(main, { snapshots, sqlTags, baseSqlTags: sqlTags, baseSnapshotIdxs: [0, 2] })).toEqual([])
  })
})

describe('migration collision check against main’s files', () => {
  const baseFiles = { baseSqlTags: main.map((e) => e.tag), baseSnapshotIdxs: [0, 1, 2] }

  it('refuses a deleted or renamed migration file that main has', () => {
    const sqlTags = ['0000_init', '0001_users_renamed', '0002_notification_email']
    const problems = branch(main, { ...baseFiles, sqlTags }).join('\n')
    expect(problems).toContain('0001_users.sql is on main but not on this branch')
    expect(problems).toContain('0001_users_renamed.sql is not in the journal')
  })

  it('refuses an orphaned file that takes a number main already uses', () => {
    const problems = branch(main, { ...baseFiles, sqlTags: [...main.map((e) => e.tag), '0002_snooze'] }).join('\n')
    expect(problems).toContain('0002_snooze.sql is not in the journal')
    expect(problems).toContain('Two migration files share number 0002: 0002_notification_email.sql and 0002_snooze.sql')
  })

  it('refuses a deleted snapshot that main has', () => {
    const snapshots = snapshotsFor(main)
    snapshots.delete(1)
    expect(branch(main, { ...baseFiles, snapshots }).join('\n')).toContain('meta/0001_snapshot.json is on main')
  })
})
