/**
 * Move every project still on the old GitHub integration to the GitHub App (Stage 07C2,
 * docs/plans/2026-12-06-tasks-module/stage-07-github-sync.md "Legacy migration").
 *
 * Usage:
 *   yarn github:legacy-migrate            # migrate what can be migrated, then print the report
 *   yarn github:legacy-migrate --report   # only print the report
 *
 * Needs the GitHub App configured (GITHUB_APP_*). A project whose workspace has no installation, or whose repository
 * no installation reaches, keeps working on the old integration and is listed with the reason. Safe to repeat.
 */
import 'dotenv/config'
import { pathToFileURL } from 'node:url'
import { eq } from 'drizzle-orm'
import { db } from '../server/database/drizzle'
import { organization } from '../server/database/schema/auth'
import { githubIntegration, project } from '../server/database/schema/feedback'
import { readGithubAppConfig } from '../server/services/github/config'
import { legacyReport, migrateLegacyGithubIntegration } from '../server/services/github/legacy-migration'
import { safeErrorFields } from '../server/utils/safe-error'

export async function run(argv: string[]): Promise<number> {
  // Anything else (a typo, a `--dry-run`) must not run the live migration.
  const unknown = argv.filter((arg) => arg !== '--report')
  if (unknown.length) {
    console.error(`Unknown option ${unknown.join(' ')}. Use --report or no option.`)
    return 1
  }
  const reportOnly = argv.includes('--report')
  if (!reportOnly) {
    const config = readGithubAppConfig()
    if (!config) {
      console.error('The GitHub App is not configured (GITHUB_APP_*): nothing can be migrated.')
      return 1
    }
    const rows = await db.select({ projectId: githubIntegration.projectId }).from(githubIntegration)
    for (const row of rows) {
      try {
        await migrateLegacyGithubIntegration(config, row.projectId)
      } catch (error) {
        // Name and SQLSTATE only: a database error's message carries the query's values.
        const { errorName, code } = safeErrorFields(error)
        console.error(`Project ${row.projectId}: ${errorName}${code ? ` (${code})` : ''}`)
      }
    }
  }
  const report = await legacyReport()
  const workspaces = new Map(
    (
      await db
        .select({ projectId: project.id, workspace: organization.slug })
        .from(project)
        .innerJoin(organization, eq(organization.id, project.organizationId))
    ).map((row) => [row.projectId, row.workspace])
  )
  if (!report.length) {
    console.log('No project uses the old GitHub integration.')
    return 0
  }
  for (const row of report) {
    const detail =
      row.status === 'migrated'
        ? `${row.linked} links moved${row.missing ? `, ${row.missing} links not moved (issue gone, in another repository, a pull request or linked elsewhere)` : ''}`
        : (row.reason ??
          (row.status === 'not_tried' ? 'not tried yet' : 'the old integration changed during the move; run again'))
    console.log(
      `${workspaces.get(row.projectId) ?? '?'} / ${row.projectName} (${row.repository}): ${row.status} — ${detail}`
    )
  }
  return report.every((row) => row.status === 'migrated') ? 0 : 2
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  run(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(error instanceof Error ? error.message : error)
      process.exit(1)
    }
  )
}
