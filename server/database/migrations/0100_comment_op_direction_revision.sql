-- Stage 07C: comment ops queued before 0099 carry the direction revision their connection starts with (0), so a switch
-- to one-way and back before the worker runs them still ends them unsent.
UPDATE "github_sync_op" SET "direction_revision" = 0
WHERE "kind" IN ('comment_push', 'comment_delete') AND "direction_revision" IS NULL;
