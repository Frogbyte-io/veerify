import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { db } from '../../server/database/drizzle'
import { member, organization } from '../../server/database/schema/auth'
import { project } from '../../server/database/schema/feedback'
import { migrateLegacyViewConfig, parseViewConfig, type LegacyViewScope } from '../../lib/task-view-config'
import { taskFixture } from './task-fixtures'

/**
 * Runs the Stage 11 data migration (`0102_task_view_one_kind.sql`) on Stage 04 shaped rows in a scratch copy of
 * `task_view` (with its old `scope` column), and checks it against `migrateLegacyViewConfig`, the TypeScript twin.
 */
const f = taskFixture('task_view_mig')
const suffix = randomUUID().replace(/-/g, '').slice(0, 12)
const table = `task_view_mig_${suffix}`
const elsewhereOrg = `task_view_mig_else_${suffix}`
const elsewhereProject = `task_view_mig_else_p_${suffix}`

type Row = {
  id: string
  org: string
  projectId: string | null
  scope: LegacyViewScope
  position: number
  config: object
  visibility?: 'private' | 'workspace'
  owner?: string
}

const legacy = (layout: string, grouping: string, filters: Record<string, string>, lanes = 'project') => ({
  layout,
  grouping,
  filters,
  properties: ['key'],
  timeline: { scale: 'month', lanes },
})

describe('saved views migrate to one kind (real Postgres)', () => {
  let rows: Row[] = []

  beforeAll(async () => {
    await f.setup()
    await db.insert(organization).values({ id: elsewhereOrg, name: 'Elsewhere', slug: `else-${suffix}` })
    await db.insert(project).values({
      id: elsewhereProject,
      organizationId: elsewhereOrg,
      name: 'Elsewhere project',
      slug: `else-p-${suffix}`,
      settings: { tasksEnabled: true },
    })
    // The owner of the views is in the other workspace too (the member is not).
    await db
      .insert(member)
      .values({ id: randomUUID(), organizationId: elsewhereOrg, userId: f.ownerId, role: 'member' })
    await db.execute(sql.raw(`create table "${table}" (like "task_view" including defaults)`))
    await db.execute(sql.raw(`alter table "${table}" add column "scope" text not null default 'project'`))
    rows = [
      // Project views: Veerify (two, in order) and Other.
      {
        id: 'p-veer-2',
        org: f.orgId,
        projectId: f.proj.id,
        scope: 'project',
        position: 2,
        config: legacy('board', 'label', { assignee: 'me', type: 'bug', epic: 'e1', labels: 'l2,l1' }, 'epic'),
      },
      {
        id: 'p-veer-1',
        org: f.orgId,
        projectId: f.proj.id,
        scope: 'project',
        position: 1,
        config: legacy('list', 'none', { assignee: 'none' }),
      },
      {
        id: 'p-other',
        org: f.orgId,
        projectId: f.other.id,
        scope: 'project',
        position: 1,
        config: legacy('timeline', 'none', { assignee: '' }),
      },
      {
        id: 'all-1',
        org: f.orgId,
        projectId: null,
        scope: 'all',
        position: 1,
        config: legacy('list', 'project', { assignee: 'u2', due: 'next7' }, 'assignee'),
      },
      {
        id: 'mine-1',
        org: f.orgId,
        projectId: null,
        scope: 'mine',
        position: 1,
        config: legacy('list', 'status', { assignee: 'me', project: 'personal', status: 'in_progress' }),
      },
      {
        id: 'mine-2',
        org: f.orgId,
        projectId: null,
        scope: 'mine',
        position: 2,
        visibility: 'workspace',
        config: legacy('board', 'project', { assignee: 'anyone', project: f.other.id, status: '' }),
      },
      // The old My tasks spanned workspaces: a view filtered to another workspace's project moves there.
      {
        id: 'mine-else',
        org: f.orgId,
        projectId: null,
        scope: 'mine',
        position: 3,
        // Shared with workspace A; workspace B is another audience, so it becomes private.
        visibility: 'workspace',
        config: legacy('list', 'project', { assignee: 'me', project: elsewhereProject }),
      },
      // Its owner can no longer open the other workspace's project: it stays, showing any project.
      {
        id: 'mine-lost',
        org: f.orgId,
        projectId: null,
        scope: 'mine',
        position: 5,
        owner: f.memberId,
        config: legacy('list', 'project', { assignee: 'me', project: elsewhereProject }),
      },
      {
        id: 'mine-gone',
        org: f.orgId,
        projectId: null,
        scope: 'mine',
        position: 4,
        config: legacy('list', 'project', { assignee: 'none', project: 'deleted-project' }),
      },
      // Stored configs of the wrong JSON shape count as missing, never an error.
      {
        id: 'all-bad',
        org: f.orgId,
        projectId: null,
        scope: 'all',
        position: 2,
        config: { layout: 'board', filters: 'oops', properties: 3, timeline: ['x'] },
      },
      {
        id: 'p-bad',
        org: f.orgId,
        projectId: f.proj.id,
        scope: 'project',
        position: 3,
        config: { filters: [1, 2] },
      },
    ]
    for (const row of rows) {
      await db.execute(
        sql.raw(
          `insert into "${table}" (id, organization_id, project_id, scope, owner_user_id, visibility, name, config, position, created_at, updated_at)
           values ('${row.id}', '${row.org}', ${row.projectId ? `'${row.projectId}'` : 'null'}, '${row.scope}', '${row.owner ?? f.ownerId}',
             '${row.visibility ?? 'private'}', '${row.id}', '${JSON.stringify(row.config)}'::jsonb, ${row.position}, now(), now())`
        )
      )
    }
    const migration = readFileSync(
      resolve(__dirname, '../../server/database/migrations/0102_task_view_one_kind.sql'),
      'utf8'
    ).replace(/"task_view"/g, `"${table}"`)
    for (const statement of migration.split('--> statement-breakpoint')) {
      if (statement.trim()) await db.execute(sql.raw(statement))
    }
  })
  afterAll(async () => {
    await db.execute(sql.raw(`drop table if exists "${table}"`))
    await db.delete(organization).where(sql`${organization.id} = ${elsewhereOrg}`)
    await f.teardown()
  })

  async function migrated() {
    const result = await db.execute<{
      id: string
      organization_id: string
      project_id: string | null
      position: number
      visibility: string
      config: unknown
    }>(sql.raw(`select id, organization_id, project_id, position, visibility, config from "${table}"`))
    return new Map(result.rows.map((row) => [row.id, row]))
  }

  it('keeps every row and maps each config the same way as migrateLegacyViewConfig', async () => {
    const after = await migrated()
    expect([...after.keys()].sort()).toEqual(rows.map((r) => r.id).sort())
    for (const row of rows) {
      if (row.id === 'mine-gone' || row.id === 'mine-else' || row.id === 'mine-lost') continue
      expect(parseViewConfig(after.get(row.id)!.config), row.id).toEqual(
        migrateLegacyViewConfig(row.scope, row.projectId, row.config)
      )
    }
  })

  it('project views get their project; My tasks views keep theirs and move to its workspace', async () => {
    const after = await migrated()
    expect(parseViewConfig(after.get('p-veer-2')!.config).filters).toMatchObject({
      project: f.proj.id,
      assignee: 'mine',
      status: '',
      epic: 'e1',
      labels: 'l1,l2',
    })
    expect(after.get('mine-2')!.project_id).toBe(f.other.id)
    expect(after.get('mine-1')!.project_id).toBeNull()
    expect(after.get('mine-else')).toMatchObject({ project_id: elsewhereProject, organization_id: elsewhereOrg })
    expect(parseViewConfig(after.get('mine-gone')!.config).filters).toMatchObject({ project: '', assignee: 'none' })
  })

  it("a view whose owner cannot open the other workspace's project stays in its workspace", async () => {
    const after = await migrated()
    expect(after.get('mine-lost')).toMatchObject({ organization_id: f.orgId, project_id: null })
    expect(parseViewConfig(after.get('mine-lost')!.config).filters).toMatchObject({ project: '', assignee: 'mine' })
  })

  it('a shared view that moves to another workspace becomes private; one that stays keeps its sharing', async () => {
    const after = await migrated()
    expect(after.get('mine-else')!.visibility).toBe('private')
    expect(after.get('mine-2')!.visibility).toBe('workspace')
  })

  it('malformed stored configs migrate as if the bad parts were missing', async () => {
    const after = await migrated()
    const bad = after.get('all-bad')!.config as Record<string, unknown>
    expect(bad).toMatchObject({ layout: 'board', grouping: 'project', properties: [], timeline: {} })
    expect(parseViewConfig(bad).filters).toMatchObject({ project: '', assignee: '', status: '' })
    expect(parseViewConfig(after.get('p-bad')!.config).filters).toMatchObject({ project: f.proj.id })
  })

  it('renumbers one list per workspace: My tasks, All projects, then project views by project name', async () => {
    const after = await migrated()
    const order = [...after.values()]
      .filter((row) => row.organization_id === f.orgId)
      .sort((a, b) => a.position - b.position)
      .map((row) => row.id)
    // `Other` sorts before `Veerify`.
    expect(order).toEqual([
      'mine-1',
      'mine-2',
      'mine-gone',
      'mine-lost',
      'all-1',
      'all-bad',
      'p-other',
      'p-veer-1',
      'p-veer-2',
      'p-bad',
    ])
  })
})
