# Discord notifications

A project can post its feedback, Inbox and Status events into Discord channels through Discord **incoming webhooks**.
There is no bot to host and no OAuth: a project admin pastes a channel's webhook URL into Veerify.

## Setup

1. In Discord: channel settings → Integrations → Webhooks → New Webhook → Copy Webhook URL.
2. In Veerify: Project settings → **Integrations** → Discord → Add webhook. Paste the URL, pick the events.
3. Click **Send test** on the webhook row.

The server needs `SECRETS_ENCRYPTION_KEY` (see `.env.example`), because webhook URLs are stored encrypted. Without
it, adding a webhook answers 503.

## Events

| Key                | Fires when                                                                          | Source                                                                                                          |
| ------------------ | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `new_feedback`     | Feedback is created (dashboard, public board, app key)                              | `server/api/feedback/index.post.ts`, `server/api/public/.../feedback.post.ts`, `server/api/v1/feedback.post.ts` |
| `new_comment`      | A public comment is added (internal notes are skipped)                              | `server/api/feedback/[id]/comments.post.ts`                                                                     |
| `status_change`    | A feedback item's status changes                                                    | `server/api/feedback/[id]/status.patch.ts`                                                                      |
| `new_conversation` | Inbound mail or a website form opens an Inbox conversation                          | `announceInboundMessage` in `server/utils/inbound-intake.ts`                                                    |
| `inbound_message`  | A customer replies on an existing conversation                                      | same                                                                                                            |
| `sla_breach`       | A Helpdesk conversation misses an SLA target                                        | `server/utils/sla-sweeper.ts`                                                                                   |
| `monitor_down`     | A status monitor goes down, and every 30 min while it stays down until acknowledged | `server/services/status/alerts.ts`                                                                              |
| `monitor_up`       | A status monitor recovers                                                           | `server/services/status/alerts.ts`                                                                              |

Spam and other quietly filed mail never reaches Discord. Imports never reach Discord: the import committer writes
records directly and calls none of these sites (a unit test guards this).

Each message is one embed: title, link to the item in the dashboard (`BETTER_AUTH_URL` is the base), a short snippet
(500 characters at most), the project's accent colour and the project name in the footer. `allowed_mentions` is
empty, so user text such as `@everyone` never pings anyone. The one exception: a webhook with **Mention @here on
monitor down alerts** (`mentionOnDown`) sends `monitor_down` messages whose content is exactly `@here`, with `allowed_mentions` set to the everyone group
(which covers `@here` and `@everyone`; the content only ever holds `@here`, and embeds never ping). Monitor messages keep their red and green colours instead of the project accent. Inbox embeds include the sender's name and email and a
snippet of their message, so only connect channels the whole audience may read.

## Delivery

Code: `server/services/discord/` (`url.ts` validation, `payload.ts` embeds, `client.ts` HTTP, `dispatch.ts` fan-out).

- Event sites call `queueDiscordEvent(projectId, event)`, which is fire-and-forget: it never throws and the request
  never waits on Discord. It is separate from the per-user in-app notifications (`server/utils/notifications.ts`).
- Each attempt times out after 5 s. A 429 is retried in place when `retry_after` is at most 5 s (3 attempts in all);
  longer waits fail the delivery. An empty bucket (`X-RateLimit-Remaining: 0`) makes the next send to that webhook
  wait briefly or skip.
- Every outcome is recorded on the `discord_webhook` row in one statement: `lastError`/`lastErrorAt`,
  `lastDeliveredAt` and `consecutiveFailures` (the current run of 401/404 answers; any other outcome resets it).
  The write only applies while the row still holds the URL that was used. Settings shows the last error when it is
  newer than the last delivery.
- After 3 consecutive 401/404 answers (webhook deleted in Discord) the webhook is switched off with
  `disabledReason = 'webhook_gone'`. Switching it back on, or saving a new URL, clears the failure count.
- Deliveries are not queued or retried later; a failed notification is dropped after it is logged.

## Security

- Only `https://discord.com/api/webhooks/<id>/<token>` (also `discordapp.com`, `ptb.` and `canary.`) is accepted. No
  credentials, non-default ports, query strings or extra path segments. The stored URL is rebuilt on `discord.com` from the
  parsed id and token, so a webhook can never point the server at another host (SSRF). Redirects are refused.
- The URL is encrypted with `server/utils/secrets.ts` (AAD `discord:<webhookId>`) and never returned by the API;
  responses carry `urlHint` (`discord.com/api/webhooks/<id>/…abcd`). The hourly secrets re-encryption sweep covers
  these rows too.
- Every route is project-admin only (`requireProjectBySlug(..., { admin: true })`); the test button is limited to
  5 sends per webhook per minute.

## API

| Method   | Path                                              | Purpose                                                         |
| -------- | ------------------------------------------------- | --------------------------------------------------------------- |
| `GET`    | `/api/projects/[slug]/discord-webhooks`           | List webhooks (masked)                                          |
| `POST`   | `/api/projects/[slug]/discord-webhooks`           | Add `{ name, url, events, mentionOnDown }` (max 10 per project) |
| `PATCH`  | `/api/projects/[slug]/discord-webhooks/[id]`      | Change `name`, `url`, `events`, `enabled`, `mentionOnDown`      |
| `DELETE` | `/api/projects/[slug]/discord-webhooks/[id]`      | Remove                                                          |
| `POST`   | `/api/projects/[slug]/discord-webhooks/[id]/test` | Send a test message: `{ delivered, error, webhook }`            |

## Not built (yet)

A Discord **bot** would allow richer behaviour (choosing channels from a list, threads per conversation, replying to
customers from Discord, slash commands), at the cost of hosting a gateway connection, an OAuth install flow and
per-guild permissions. Webhooks cover one-way notifications without any of that.
