# Stage 12K: AI summary of long task descriptions

Issue #290. Stacked on #275 (12A UI, which put the description under the title, clamped with Show more). User
feedback on the task panel: "this area takes a lot of space. Description should be visible. Maybe AI written summary
for each if the description is long?"

## Goal

A task whose description is long shows a one or two sentence **Summary** (small AI mark) above the clamped
description in the task panel, the phone sheet and the task page. The full description stays one click away (Show
more). Written with the workspace's own AI key; without a key nothing changes (only the clamp).

## Rule: when a description gets a summary

`lib/task-summary.ts` (shared by server and client):

- `descriptionWantsSummary(text)`: more than `TASK_SUMMARY_MIN_CHARS` (600) characters after trimming, or more than
  `TASK_SUMMARY_MIN_LINES` (8) non-blank lines.
- `TASK_SUMMARY_MAX` (300): the longest summary stored (the model is asked for two sentences; longer answers are cut
  at a word with "…").

## Data model (`server/database/schema/tasks.ts`, `task`, additive)

| Column                           | Type       | Meaning                                                   |
| -------------------------------- | ---------- | --------------------------------------------------------- |
| `description_summary`            | text, null | The summary text                                          |
| `description_summary_hash`       | text, null | SHA-256 (hex) of the description it was written from      |
| `description_summary_at`         | timestamp  | When it was written                                       |
| `description_summary_tried_hash` | text, null | The description hash of the last attempt (success or not) |
| `description_summary_tried_at`   | timestamp  | When that attempt ran                                     |

The hash is computed the same way in Postgres (`encode(sha256(convert_to(description, 'UTF8')), 'hex')`) and in Node
(`createHash('sha256')` over the UTF-8 string), so the job can pick stale rows in SQL and reads can check freshness in
the DTO mapper. Migration via `corepack yarn db:generate`.

## Generation (`server/services/tasks/summary.ts`, job `tasks:summaries`, every minute)

- One pass per minute (`server/services/scheduler/tasks/task-summaries.ts`, `server/tasks/tasks/summaries.ts`,
  `server/api/cron/tasks-summaries.get.ts`, `nuxt.config.ts`). One `UPDATE … FOR UPDATE SKIP LOCKED` claims at most 10
  project tasks and records the attempt: Tasks on, in a workspace with a usable Anthropic / OpenAI / Gemini key, not
  deleted, a description that wants a summary, a stored hash that differs from the description's, not tried for this
  description in the last 6 hours, last changed more than 30 seconds ago (the debounce: someone still typing is not
  summarised after every save). Newest change first. Overlapping runs (external cron, a second replica) skip claimed
  rows, so no summary is paid for twice. Cutoffs are compared as naive UTC like the other jobs.
- Per workspace, `callOrgLlm` with the task title and description (first 6,000 characters), JSON schema
  `{ summary }`, providers Anthropic / OpenAI / Gemini (no search model), usage metric `tasks:summaries`, 15 s timeout,
  at most 3 calls at a time. Same budget guard as every workspace AI call.
- The answer is cleaned (one paragraph, no wrapping quotes, cut at `TASK_SUMMARY_MAX`) and stored only while the
  description is still the text it was made from (an edit meanwhile waits for the next run); `updated_at` is not
  touched (sorting, GitHub sync and the debounce ignore it). Each project with new summaries is told once to read
  again (realtime, best effort).
- Budget reached, provider error, timeout, empty answer: only the claimed attempt stays, so the row is tried again
  after 6 hours or when the description changes.
- Descriptions and summaries are never logged; failures log the task id and the error kind only.

## Reads

- Task DTO (`toTaskDtos`): `summary: { text, generatedAt } | null`, set only when the stored hash matches the current
  description and the description still wants a summary. A stale summary is never shown.
- MCP: personal-key tools return the DTO (so `summary` is there); the OAuth connection's `get_task` returns
  `summary` (text or null) next to `description`. Agent prompts keep the full description (12C builds the prompt from
  `description`, unchanged).
- `docs/mcp.md` and the task GET route's OpenAPI text mention `summary`.

## UI

- `TaskDescriptionSummary` (new): a small "Summary" label with a sparkles icon and the text, muted background, no
  border; `title` says it was written by AI from the description.
- Panel and phone sheet (`TaskDetailPanel`): under the title, the summary when there is one, then the description
  clamped to 3 lines (6 without a summary) with Show more.
- Task page (`TaskFullView`): the summary above the description; with a summary the rendered description is clamped
  to 6 lines (Show more); the editor is unchanged.

## Tests

- Unit (`tests/task-summary.test.ts`): the length rule, `cleanSummary`, staleness (`summaryOf`: matching hash,
  changed description, short description).
- Integration (`tests/integration/task-summaries.test.ts`): `runTaskSummaries` with a stubbed `call`: writes the
  summary for a long description, skips short ones and fresh ones, keeps `updated_at`, records a failed attempt and
  does not retry it within 6 hours, regenerates after a description change, DTO hides the stale summary.
- Playwright (`tests/e2e/tasks-summary.spec.ts`, desktop and phone): the task read stubbed with a summary shows it
  above the clamped description in the panel and on the task page.

## Decisions made without the user

1. **A per-minute job, not a hook on every write.** Descriptions change through the routes, bulk edits, GitHub issue
   sync, imports and moves; the job reads the description's hash in SQL, so every path is covered without touching
   them, and the 30-second debounce comes for free from `updated_at`. Cost: one indexed-free scan of long descriptions
   per minute (filtered by length first), fine at today's task counts; a partial index can come later if needed.
2. **SHA-256 over UTF-8, computed in Postgres and Node**, so stale rows are picked in SQL and staleness is checked on
   read without another query.
3. **15-second timeout instead of the title suggestion's 3 seconds.** Nobody waits on it, and a 3-second limit cut
   off most summaries of long descriptions in practice. Same budget guard, providers and key as every workspace AI
   call; no separate switch (no key means no summary).
4. **Workspaces without a usable key are never picked** (filtered in SQL, like Tasks-off projects), so they cost
   nothing and do not crowd the batch; adding a key summarises existing tasks over the next minutes. Failed calls are
   retried after 6 hours (or at once when the description changes).
5. **Project tasks only.** A personal task belongs to no workspace, so there is no workspace key to use; personal
   tasks get the clamp only.
6. **Summary writes leave `updated_at` alone** (no re-sort, no GitHub push, no debounce loop) and tell the project's
   Tasks space to read again, so an open list or panel picks it up.
7. **Three lines of description under a summary in the panel, six without.** On the task page the description is
   clamped only when a summary is shown (it is the page for reading it), and the summary hides while the description
   is being edited.
8. **The summary is plain text**, never rendered as markdown (it is model output).
9. **Agent prompts are unchanged**: 12C builds them from `description`, so agents keep the full text; `docs/mcp.md`
   says to read the description before acting.
10. **Review leftovers, kept on purpose:** the DTO hashes a description only when the task has a stored summary
    (microseconds per task; list reads stay cheap); the clamp hides overflow visually, so links further down a long
    description stay in the tab order (the alternative, `inert`, would also take the visible links out); the deadline
    code is close to the title suggestion's but differs on purpose (no caller signal, the deadline reads as "no
    summary").
