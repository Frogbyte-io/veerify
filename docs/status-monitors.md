# Status monitors

The **Status** tool checks things a project depends on and alerts by email and Discord when one goes down, again
while it stays down, and when it recovers. Switch it on per project under Project settings → Tools. The dashboard is
at `/dashboard/status`; its settings (Alerts: who gets emails, which Discord webhooks post) are at
`/dashboard/status/settings`. Design notes: `docs/plans/2026-12-05-status-monitors/design.md`.

## Monitor types

| Type              | What is checked                                                                   | Down when                                                                                          |
| ----------------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `http`            | GET or HEAD a URL (redirects are not followed)                                    | Wrong status (default: anything but 2xx/3xx), keyword rule fails                                   |
| `provider_status` | An Atlassian Statuspage `…/api/v2/status.json` (Postmark, Mailgun, GitHub, …)     | Indicator `minor` or worse (or `major` or worse, configurable)                                     |
| `smtp`            | Connect, read the `220` greeting; with `starttls`, EHLO + STARTTLS + trusted cert | No answer, wrong greeting, no STARTTLS, untrusted certificate                                      |
| `imap`            | Connect (TLS or plain), read the `* OK` greeting                                  | No answer, wrong greeting, untrusted certificate                                                   |
| `ssl`             | TLS handshake on host:port                                                        | Untrusted, expired, or expiring within `warnDays` (default 14)                                     |
| `domain`          | RDAP expiry date via rdap.org                                                     | Expiring within `warnDays` (default 30), or no published date                                      |
| `heartbeat`       | A job calls `GET`/`POST`/`HEAD /api/public/heartbeat/<token>` when it finishes    | No ping within the interval plus `graceSeconds`                                                    |
| `mail_delivery`   | This project's outgoing Inbox mail over a window (default 60 min)                 | At least `minFailures` (3) failed or bounced and ≥ `failureRatePercent` (50%) of finished messages |

No check logs in anywhere, so monitors store no credentials. Do not put tokens in a monitored URL: members who are
not admins see URLs without their query string, but admins see them in full. A heartbeat's ping URL is its only secret: only project
admins see it, and it can be replaced (`POST …/monitors/[id]/heartbeat-token`).

## When a monitor counts as down

- Each monitor has an interval (1, 5, 15 min, 1 h, 6 h, 1 day; heartbeats also 1 week) and a failure threshold
  (1-10 failed checks in a row). With a threshold above 1, a first failure is checked again within a minute to
  confirm; with a threshold of 1 the first failure marks it down and checks continue at the normal interval.
- Heartbeat and mail delivery monitors confirm on a single failed check.
- If most network checks in one minute fail with network errors (4 or more checks, 80% failing) and well-known public
  canary addresses cannot be reached either, Veerify assumes its own connection is the problem and does not count
  those failures. A shared upstream outage with the internet still reachable alerts as usual. The canaries are
  `STATUS_NETWORK_CANARIES` (default `1.1.1.1:443,8.8.8.8:443`; `off` disables the guard, so failures always count);
  set reachable ones if the server's egress blocks the defaults.
- Veerify cannot receive pings while it is down (a deploy, an outage). A check ends such downtime when the heartbeat
  was last checked before the running process started, or over 2.5 minutes ago, and its ping fell due after that
  last check (`status_monitor.heartbeat_resumed_at`). That ping is not counted: the job gets a full interval plus
  grace from then. A ping already overdue at the last check never gets this grace, and a monitor already down stays
  down. So a planned deploy sends no down or recovery alerts for heartbeats.
- Every network check finishes within 45 s (DNS, redirects and slow bodies included).
- Pausing stops checks and closes an open incident without a recovery alert. Editing what is checked restarts the
  failure count.

## Alerts

| Channel | Down           | While down                                               | Recovered    |
| ------- | -------------- | -------------------------------------------------------- | ------------ |
| Discord | `monitor_down` | `monitor_down` reminder every 30 min, until acknowledged | `monitor_up` |
| Email   | Once           | No                                                       | Once         |

- Discord: Project settings → Integrations, tick **Monitor down** / **Monitor back up** on a webhook. **Mention @here
  on monitor down alerts** makes down alerts and reminders ping the channel. See `docs/discord.md`.
- Email: each member turns on **Email me alerts** on the Status page or in Status settings
  (`status_alert_subscriber`; API `GET`/`PUT /api/status/projects/{projectId}/subscription`, where project admins also
  see every current project member who subscribed). Only members who can still open the project are emailed. A monitor with **Send alert emails** off never emails.
- Any member can acknowledge an open incident, which stops the Discord reminders.
- Alerts are sent after the tick has recorded its results. The incident row says what is still to be sent
  (`last_notified_at`, `recovery_notified_at`), and each alert is claimed atomically before it is sent, so concurrent
  ticks never send one twice and a crash delays an alert rather than losing it. A recovery alert is dropped when it is
  more than an hour late. A failed email is retried twice for that recipient.
- Alert links carry `?project=<id>`, so they open while the reader has another project active.

## Public status page

A project can show chosen monitors to its customers at `/<project>/status` on the workspace subdomain, or `/status` on
its custom domain. Set it up in Status settings → Status page (project admins): give a monitor a public name and
switch it on. The page is a tab of the public site and uses the project's branding.

- It can have a domain of its own (Status settings → Status page → Custom domain), next to the project's custom domain:
  a subdomain such as `status.example.com` that shows only the status page, at `/`. Add the DNS records shown, then
  Check DNS; with Cloudflare for SaaS the refresh job (`domains:status-refresh`) follows it too and emails the
  workspace's owners and admins the first time it goes live. While it is active it is the canonical address: the
  sitemap, the Status tab, llms.txt, "Open page" and the badge link use it, and `/<project>/status` keeps working with a canonical
  link to it. It is a `domain` row of kind `status_page` (`server/services/domains/status-domain.ts`).
- It exists while Status is on, the project is public and at least one monitor is published. A private project can
  prepare the page; visitors get nothing until the project is made public (Project settings → General).
- Visitors see the public name, the current state, one uptime bar per UTC day for 90 days and the outages of those
  days, including days before the monitor was published. They never see the internal name, type, address, config,
  failure messages or who acknowledged an outage (`server/services/status/public-page.ts` selects only safe columns).
- Overall state: `operational`, `partial_outage` (some down), `major_outage` (all down), `unknown` (a monitor has no
  verdict, or was up but its next check is over 15 minutes late) or `paused`. Paused monitors do not count while others are active.
- An outage that ended because checks were paused reads "monitoring paused", not "resolved".
- Uptime counts checks, so a single failed check below the threshold lowers it without an outage in the list.
  It is rounded down.
- `GET /api/public/o/{workspace}/{project}/status` is the same data as JSON (CORS open), `…/status/badge.svg` a badge
  for the whole page or, with `?component=<id>`, one monitor. Markdown is at `/<project>/status.md`.
- Answers are reused for up to 30 seconds; a change to a monitor through the app or API shows at once on that server.
  The markdown version can be up to 90 seconds behind.
- The page is served by Veerify itself, so it is down when Veerify is.

## Running

- `status:checks` runs every minute (Nitro's in-process scheduler, or `GET /api/cron/status-checks` with
  `CRON_SECRET`). It leases up to 200 due monitors with `FOR UPDATE SKIP LOCKED`, runs 10 at a time within 50 s, and
  leaves the rest for the next minute.
- `status:retention` runs hourly: raw checks are kept 7 days, hourly rollups and resolved incidents 90 days.
- Targets that resolve to private or local addresses are refused, so a project cannot probe the server's own network.
  A self-hosted install that should watch its own LAN sets `STATUS_MONITOR_ALLOW_PRIVATE=true`.
- Veerify cannot report its own outage. Watch the Veerify host from outside (for example Coolify's health checks).

## API and MCP

Per-project routes are under `/api/status/projects/[projectId]` (the All projects list is `GET /api/status/combined`,
below). All work with personal API keys, so agents can use them through MCP `search_api` / `call_api`. Members read; project admins change monitors.

| Method   | Path                                   | Purpose                                                                                     |
| -------- | -------------------------------------- | ------------------------------------------------------------------------------------------- |
| `GET`    | `monitors`                             | List with status, uptime (24 h, 30 d), daily bars, open incident                            |
| `POST`   | `monitors`                             | Create `{ name, type, config, intervalSeconds?, failureThreshold?, emailAlerts?, paused? }` |
| `GET`    | `monitors/[monitorId]`                 | Detail: 90 days, hourly response times, checks, incidents                                   |
| `PATCH`  | `monitors/[monitorId]`                 | Update, `paused: true/false`, `publicVisible` + `publicName` (status page)                  |
| `DELETE` | `monitors/[monitorId]`                 | Delete, with its checks and incidents                                                       |
| `POST`   | `monitors/[monitorId]/check`           | Check now (6/min per monitor)                                                               |
| `POST`   | `monitors/[monitorId]/heartbeat-token` | New ping URL                                                                                |
| `GET`    | `domain`                               | The status page's own domain and its DNS records, or `null`                                 |
| `PUT`    | `domain`                               | Connect `{ hostname }`, replacing the current one                                           |
| `DELETE` | `domain`                               | Remove it                                                                                   |
| `POST`   | `domain/verify`                        | Check DNS now                                                                               |
| `GET`    | `incidents`                            | Latest 50 incidents                                                                         |
| `POST`   | `incidents/[incidentId]/acknowledge`   | Stop reminders                                                                              |
| `GET`    | `subscription`                         | `{ subscribed, canManage, subscribers }`; `subscribers` (current members only) for admins   |
| `PUT`    | `subscription`                         | `{ subscribed }` alert emails for the caller                                                |

In All projects the Status page lists every project with Status on, one card per project (projects with a monitor
down first), with the project filter chips. It reads `GET /api/status/combined?projects=id1,id2`: the same monitor
shape plus `projectId`, the projects in view with `canManage`, and monitor counts per project for the chips. Configs
are redacted in projects the caller does not administer. Monitor links carry `?project=<id>`, so the detail page
opens without switching project.
