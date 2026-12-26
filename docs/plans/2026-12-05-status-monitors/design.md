# Status monitors

Date: 2026-12-05. Stacked on PR #122 (Discord webhooks).

A project tool that checks services on a schedule and alerts by email and Discord when one goes down, again while
it stays down, and when it recovers. Internal only in v1; the public status page (#225) came later, see `docs/status-monitors.md`.

## Decisions (from the exploration)

| Topic            | Decision                                                                                                                                                                                                                       |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Scope            | Per project tool, `statusEnabled` in `lib/modules.ts` (default off). Dashboard at `/dashboard/status`.                                                                                                                         |
| Public page      | Not in v1. Bare `/status` stays free for it (same reason Changelog lives under `/dashboard`).                                                                                                                                  |
| v1 monitor types | HTTP(S) + keyword, heartbeat, provider status page (Atlassian Statuspage), SSL expiry, SMTP, IMAP, domain expiry, Veerify outbound mail                                                                                        |
| Later            | Email round trip (v2), TCP, DNS, RSS status feeds, in-app bell alerts, Slack/webhook channels                                                                                                                                  |
| Interval         | Per monitor: 1, 5, 15, 60 min, 6 h, 24 h. Scheduler ticks every minute.                                                                                                                                                        |
| Down after       | N failed checks in a row, 1-10 per monitor. Defaults: 3 (HTTP, SMTP, IMAP), 2 (provider status, SSL, domain); heartbeat and mail delivery are fixed at 1. With a threshold above 1, a first failure is re-checked after 1 min. |
| Location         | The Veerify server. If most network monitors fail in the same tick and public canaries (1.1.1.1, 8.8.8.8) are unreachable too, failures are not counted (we are the problem).                                                  |
| Watching Veerify | Coolify health checks (out of scope here).                                                                                                                                                                                     |
| Discord          | Existing project webhooks. New events `monitor_down` and `monitor_up`. Per-webhook `mentionOnDown` toggle adds `@here` to down alerts only.                                                                                    |
| Email            | Project members opt in per project ("Email me status alerts"). A monitor can be excluded with `emailAlerts: false`.                                                                                                            |
| Reminders        | Discord every 30 min while down. Email once on down and once on recovery. Acknowledging an incident stops reminders.                                                                                                           |
| Maintenance      | Pause switch per monitor. Pausing closes an open incident without a recovery alert.                                                                                                                                            |
| Retention        | Raw checks 7 days, hourly rollups and resolved incidents 90 days.                                                                                                                                                              |
| Limits           | No plan limits. An enforced cap of 200 monitors per project (409 beyond it) guards against runaway scripts.                                                                                                                    |
| API / MCP        | Full CRUD, check now, acknowledge, pause. Documented with `@openapi`, so MCP `search_api`/`call_api` reach it.                                                                                                                 |

## Data model (`server/database/schema/status.ts`)

- `status_monitor`: project, name, `type`, `config` (jsonb, validated per type), `intervalSeconds`,
  `failureThreshold`, `paused`, `emailAlerts`, state (`status` pending/up/down/paused, `consecutiveFailures`,
  `lastCheckedAt`, `nextCheckAt`, `lastResult`, `statusChangedAt`), heartbeat (`heartbeatToken` unique,
  `lastHeartbeatAt`), `claimedUntil` (lease so two ticks never run the same monitor).
- `status_check`: one row per check (monitor, time, ok, latency, message). 7 days.
- `status_check_hourly`: rollup per monitor and hour (checks, failures, latency sum). Uptime numbers read this. 90 days.
- `status_incident`: monitor, project, started/resolved, `resolution`, cause, `lastNotifiedAt` (down alert and
  reminders sent), `recoveryNotifiedAt` (recovery alert sent), acknowledged by/at.
- `status_alert_subscriber`: (project, user) email opt-in.
- `discord_webhook.mention_on_down` boolean.

## Checks (`server/services/status/`)

Each checker returns `{ ok, message, latencyMs, statusCode?, networkError? }` and never throws.

- **http**: GET or HEAD, expected status (default any 2xx/3xx), optional keyword that must (or must not) appear in
  the first 1 MiB, timeout 1-30 s. Redirects are not followed.
- **provider_status**: `<page>/api/v2/status.json`; fails at `minor` or `major` (configurable) indicator, names the
  current description.
- **ssl**: TLS handshake on host:port, fails on an invalid certificate or expiry within `warnDays` (default 14).
- **smtp** / **imap**: connect (plain or implicit TLS), expect `220` / `* OK` banner; SMTP can also EHLO + STARTTLS.
  No login in v1, so no stored credentials.
- **domain**: RDAP (`rdap.org`) expiration event, fails within `warnDays` (default 30).
- **heartbeat**: a job calls `GET|POST|HEAD /api/public/heartbeat/<token>`. Down when no ping arrives within the
  interval plus `graceSeconds` (config, default 300, 0-86400).
- **mail_delivery**: Veerify's own outgoing Inbox mail in the project over a window (default 60 min). Down when at
  least `minFailures` (3) messages failed or bounced and they are at least `failureRatePercent` (50) of the finished
  ones.

Outbound requests resolve DNS once, refuse private and local addresses and pin the connection to the checked
address (as `server/utils/webhook-url.ts` does). Self-hosters monitoring their own LAN set
`STATUS_MONITOR_ALLOW_PRIVATE=true`.

## Run loop

`status:checks` every minute (in-process Nitro task + `/api/cron/status-checks`):

1. Claim up to 200 due monitors in projects with the tool on (`FOR UPDATE SKIP LOCKED`, lease 3 min).
2. Run checks, 10 at a time, within a 50 s budget.
3. Network guard: with 4+ network checks in the tick, 80%+ of them failing with a network error, and neither public
   canary (1.1.1.1, 8.8.8.8) reachable over TCP, skip counting.
4. Apply each result with the pure state machine (`state.ts`): record check + hourly rollup, open or resolve
   incidents, schedule the next check.
5. Alerts, after all results are recorded: down (Discord + email), recovery (Discord + email), reminders (Discord,
   30 min, until acknowledged). The incident row is the outbox; each alert is claimed atomically before sending.

`status:retention` hourly prunes old checks, rollups and incidents.

## API (`/api/status/projects/[projectId]/...`)

Any project member with the tool on reads; project admins change monitors.

| Route                                                   | Purpose                                                  |
| ------------------------------------------------------- | -------------------------------------------------------- |
| `GET monitors`                                          | List with state, 24 h / 30 d uptime, recent bars         |
| `POST monitors`                                         | Create (admin)                                           |
| `GET monitors/[monitorId]`                              | Detail: rollups, recent checks, incidents                |
| `PATCH monitors/[monitorId]`                            | Update, pause/resume (admin)                             |
| `DELETE monitors/[monitorId]`                           | Delete (admin)                                           |
| `POST monitors/[monitorId]/check`                       | Check now (admin, 6/min per monitor)                     |
| `GET incidents`                                         | Recent incidents                                         |
| `POST incidents/[incidentId]/acknowledge`               | Stop reminders (member)                                  |
| `PUT subscription`                                      | Email opt-in for the caller (state is in `GET monitors`) |
| `GET`, `POST` or `HEAD` `/api/public/heartbeat/[token]` | Heartbeat ping, public, 30/min per URL                   |

## UI

- `/dashboard/status`: open incidents banner, monitor list (status pill, uptime bars for 30 days, 24 h uptime,
  last check), add/edit dialog with type-specific fields, check now, pause, delete, "Email me status alerts".
- `/dashboard/status/[id]`: response times, daily uptime, recent checks, incidents, heartbeat URL.
- Project settings, Integrations: the two new Discord events and the `@here` toggle.

## Build order

1. Module key, schema, migration.
2. Checkers + state machine + unit tests.
3. Runner, alerts (Discord payload/mentions, email template), scheduler tasks, retention.
4. API routes + heartbeat endpoint, OpenAPI regeneration.
5. UI pages, sidebar, Integrations changes.
6. Docs (`docs/status-monitors.md`, `.agents/CLAUDE.md`, `.env.example`), lint, typecheck, tests.
