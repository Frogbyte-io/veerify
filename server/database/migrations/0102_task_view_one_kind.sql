-- Stage 11: saved task views become one kind (lib/task-view-config.ts, migrateLegacyViewConfig is the same mapping).
-- Every row keeps its id, owner, visibility and name. A project view gets its project as the project filter; "me"
-- becomes "mine" and "anyone" no filter; every old view shows any status (only My tasks had a status filter);
-- All projects views keep grouping by project; epics and labels stay on project views only.
-- A My tasks view filtered to one project keeps it as its project filter, moves to that project's workspace (the
-- old My tasks spanned workspaces) and records it in project_id, so it stays visible only to people who can open it.
UPDATE "task_view" SET "config" = jsonb_build_object(
  'layout', COALESCE("config"->'layout', '"list"'::jsonb),
  'grouping', CASE WHEN "scope" = 'all' THEN '"project"'::jsonb ELSE COALESCE("config"->'grouping', '"none"'::jsonb) END,
  'sort', '"updated"'::jsonb,
  'filters',
    (CASE WHEN "scope" = 'project'
      THEN COALESCE("config"->'filters', '{}'::jsonb)
      ELSE COALESCE("config"->'filters', '{}'::jsonb) - 'epic' - 'labels'
    END)
    || jsonb_build_object(
      'assignee', CASE COALESCE("config"->'filters'->>'assignee', '')
        WHEN 'me' THEN 'mine'
        WHEN 'anyone' THEN ''
        ELSE COALESCE("config"->'filters'->>'assignee', '')
      END,
      'status', CASE WHEN "scope" = 'mine' THEN COALESCE("config"->'filters'->>'status', '') ELSE '' END,
      'project', CASE "scope"
        WHEN 'project' THEN COALESCE("project_id", '')
        WHEN 'all' THEN ''
        ELSE COALESCE("config"->'filters'->>'project', '')
      END
    ),
  'properties', COALESCE("config"->'properties', '[]'::jsonb),
  'timeline', COALESCE("config"->'timeline', '{}'::jsonb)
);
--> statement-breakpoint
UPDATE "task_view" AS v SET "project_id" = p."id", "organization_id" = p."organization_id"
FROM "project" AS p
WHERE v."scope" = 'mine' AND p."id" = v."config"->'filters'->>'project';
--> statement-breakpoint
-- A My tasks view filtered to a project that no longer exists shows any project, as reading it would anyway.
UPDATE "task_view" SET "config" = jsonb_set("config", '{filters,project}', '""'::jsonb)
WHERE "scope" = 'mine' AND "project_id" IS NULL
  AND COALESCE("config"->'filters'->>'project', '') NOT IN ('', 'personal', 'none');
--> statement-breakpoint
-- One list per workspace: My tasks views first, then All projects, then project views by project name, each in
-- their old order.
UPDATE "task_view" AS v SET "position" = ordered."n"
FROM (
  SELECT tv."id", row_number() OVER (
    PARTITION BY tv."organization_id"
    ORDER BY CASE tv."scope" WHEN 'mine' THEN 0 WHEN 'all' THEN 1 ELSE 2 END,
      CASE WHEN tv."scope" = 'project' THEN p."name" END NULLS FIRST,
      tv."position", tv."created_at", tv."id"
  ) AS "n"
  FROM "task_view" AS tv
  LEFT JOIN "project" AS p ON p."id" = tv."project_id"
) AS ordered
WHERE v."id" = ordered."id";
