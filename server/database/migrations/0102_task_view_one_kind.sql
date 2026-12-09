-- Stage 11: saved task views become one kind (lib/task-view-config.ts, migrateLegacyViewConfig is the same mapping).
-- Every row keeps its id, owner, visibility and name. A project view gets its project as the project filter; "me"
-- becomes "mine" and "anyone" no filter; every old view shows any status (only My tasks had a status filter);
-- All projects views keep grouping by project; epics and labels stay on project views only.
-- A My tasks view filtered to one project keeps it as its project filter, moves to that project's workspace (the
-- old My tasks spanned workspaces; then private) and records it in project_id, so it stays visible only to people who can
-- open it.
-- Stored configs are not trusted to be well formed: a filters/timeline/properties value of the wrong JSON type is
-- treated as missing (as parseViewConfig does on read), never an error.
UPDATE "task_view" AS v SET "config" = jsonb_build_object(
  'layout', COALESCE(v."config"->'layout', '"list"'::jsonb),
  'grouping', CASE WHEN v."scope" = 'all' THEN '"project"'::jsonb ELSE COALESCE(v."config"->'grouping', '"none"'::jsonb) END,
  'sort', '"updated"'::jsonb,
  'filters',
    (CASE WHEN v."scope" = 'project' THEN s."filters" ELSE s."filters" - 'epic' - 'labels' END)
    || jsonb_build_object(
      'assignee', CASE COALESCE(s."filters"->>'assignee', '')
        WHEN 'me' THEN 'mine'
        WHEN 'anyone' THEN ''
        ELSE COALESCE(s."filters"->>'assignee', '')
      END,
      'status', CASE WHEN v."scope" = 'mine' THEN COALESCE(s."filters"->>'status', '') ELSE '' END,
      'project', CASE v."scope"
        WHEN 'project' THEN COALESCE(v."project_id", '')
        WHEN 'all' THEN ''
        ELSE COALESCE(s."filters"->>'project', '')
      END
    ),
  'properties', CASE WHEN jsonb_typeof(v."config"->'properties') = 'array' THEN v."config"->'properties' ELSE '[]'::jsonb END,
  'timeline', CASE WHEN jsonb_typeof(v."config"->'timeline') = 'object' THEN v."config"->'timeline' ELSE '{}'::jsonb END
)
FROM (
  SELECT "id", CASE WHEN jsonb_typeof("config"->'filters') = 'object' THEN "config"->'filters' ELSE '{}'::jsonb END AS "filters"
  FROM "task_view"
) AS s
WHERE s."id" = v."id";
--> statement-breakpoint
-- One that moves to another workspace becomes private: its old audience (workspace A) is not the new one (B), so only
-- its owner sees it until they share it again. It moves only when its owner can open that project (a member of its
-- workspace, and of the project when it is restricted, or a workspace owner/admin); otherwise it stays where it is
-- and shows any project (next statement), so its owner never loses it.
UPDATE "task_view" AS v SET
  "project_id" = p."id",
  "organization_id" = p."organization_id",
  "visibility" = CASE WHEN v."organization_id" <> p."organization_id" THEN 'private' ELSE v."visibility" END
FROM "project" AS p
WHERE v."scope" = 'mine' AND p."id" = v."config"->'filters'->>'project'
  AND EXISTS (
    SELECT 1 FROM "member" AS m
    WHERE m."organization_id" = p."organization_id" AND m."user_id" = v."owner_user_id"
      AND (
        p."access_mode" = 'workspace'
        OR m."role" IN ('owner', 'admin')
        OR EXISTS (
          SELECT 1 FROM "project_member" AS pm WHERE pm."project_id" = p."id" AND pm."user_id" = v."owner_user_id"
        )
      )
  );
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
