# Veerify connection for ChatGPT dots (and other OAuth MCP clients)

Issue: [#172](https://github.com/Frogbyte-io/veerify/issues/172). Status: built; confirmed with a personal dot on ChatGPT Plus (2026-12-25, `docs/mcp.md` §8).

## Goal

A ChatGPT dot (OpenAI's always-on agent inside ChatGPT) connects to Veerify without anyone pasting an API key
into chat, and can:

1. read feedback of the projects the user picked (read-only, issue #172's scope);
2. create tasks and manage them: list mine / due soon / search, get one, mark done, change status, comment;
3. set reminders (Veerify sends them; a dot is always on, so "due soon" + Veerify's own reminders are enough);
4. suggest tasks the dot could do by itself;
5. hand a task to a coding agent (for example a T3 Code webhook-triggered task).

When this was written it was not confirmed that a dot can use a custom MCP server at all (it can, see Status). Everything here is a
standard OAuth-protected remote MCP server, so it also works in ChatGPT workspaces with custom connectors, Claude and
any other MCP client that speaks the MCP authorization spec. The fallback without MCP is the dot-email path below.

## Sources

- MCP authorization, revision 2025-11-25: https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization
  (protected resource metadata RFC 9728 with `resource_metadata` in `WWW-Authenticate`; AS metadata RFC 8414 at
  `/.well-known/oauth-authorization-server`; PKCE S256 mandatory, clients refuse an AS without
  `code_challenge_methods_supported`; `resource` (RFC 8707) on authorize and token; audience check on the server;
  Client ID Metadata Documents (CIMD) preferred, dynamic client registration (DCR, RFC 7591) allowed; exact redirect
  matching; rotated refresh tokens for public clients; `insufficient_scope` challenges).
- OpenAI Apps SDK, authentication: https://developers.openai.com/apps-sdk/build/auth (ChatGPT prefers CIMD with
  `client_id` `https://chatgpt.com/oauth/client.json` and also supports DCR; the stable redirect URI
  `https://chatgpt.com/connector_platform_oauth_redirect` is used only when the AS advertises
  `authorization_response_iss_parameter_supported: true` and returns `iss` (RFC 9207) on every authorization
  response, otherwise a per-connection `https://chatgpt.com/connector/oauth/{callback_id}`; `token_endpoint_auth_methods_supported`
  may be just `none`; `resource` is sent on both requests; `_meta["mcp/www_authenticate"]` on a tool error asks
  ChatGPT to (re)link).
- OpenAI help, custom MCP servers in ChatGPT:
  https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt (Business / Enterprise / Edu,
  web; admins create and publish; `offline_access` must be in `scopes_supported` for refresh tokens).
- Nothing official was found on whether dots can use custom MCP apps. The user verifies this in their own dot.

## Decisions

### D1. One endpoint, two credential kinds

`/mcp` stays the URL. A `vfy_usr_` key keeps the existing server (all tools, `call_api`) byte-for-byte. A
`vfy_oat_` OAuth access token gets a **separate, small server** (the connection tools below; no `call_api`,
`search_api`, imports, mail, or support email). A request with no credential gets 401 with
`WWW-Authenticate: Bearer realm="veerify", resource_metadata="<base>/.well-known/oauth-protected-resource/mcp"`,
which is what lets ChatGPT discover OAuth. Clients that already send a key never see this.

OAuth access tokens are accepted **only** by `/mcp`. `requireAuth` never resolves them, so they cannot reach any
`/api/` route, even if leaked.

### D2. Our own small authorization server (not Better-Auth's `mcp`/`oidcProvider` plugin)

Reasons: grants must carry per-project lists and four separately consented scopes; tokens must be stored hashed like
personal keys; consent and revocation live in our UI; CIMD and RFC 9207 `iss` are required by ChatGPT. The plugin
covers none of the project limits and stores tokens in the clear.

Endpoints (all under the app host; `issuer` = `BETTER_AUTH_URL` without a trailing slash):

| Path                                                        | Purpose                                                        |
| ----------------------------------------------------------- | -------------------------------------------------------------- |
| `GET /.well-known/oauth-protected-resource[/mcp]`           | RFC 9728 metadata for the `/mcp` resource                      |
| `GET /.well-known/oauth-authorization-server`               | RFC 8414 metadata                                              |
| `POST /oauth/register`                                      | DCR (public clients only, `token_endpoint_auth_method: none`)  |
| `GET /oauth/authorize`                                      | Validates the request, stores it, sends the browser to consent |
| `/oauth/consent?request=<id>` (page)                        | Consent screen (signed-in user, picks scopes and projects)     |
| `GET/POST /api/oauth/requests/[id]` (+ `/approve`, `/deny`) | Consent data and decision; browser session, same origin        |
| `POST /oauth/token`                                         | `authorization_code` (PKCE) and `refresh_token`                |
| `POST /oauth/revoke`                                        | RFC 7009                                                       |
| `GET/DELETE /api/user/connected-apps[/id]`                  | Connected apps list and disconnect; browser session only       |

Metadata: `response_types_supported: [code]`, `grant_types_supported: [authorization_code, refresh_token]`,
`code_challenge_methods_supported: [S256]`, `token_endpoint_auth_methods_supported: [none]`,
`client_id_metadata_document_supported: true`, `authorization_response_iss_parameter_supported: true`,
`scopes_supported: [feedback:read, tasks:read, tasks:write, agents:handoff, inbox:read, inbox:draft, inbox:send, offline_access]`.

### D3. Clients: CIMD first, DCR too

- **CIMD:** a `client_id` that is an `https://` URL with a path is fetched (through the SSRF-safe fetcher used by
  status monitors: public addresses only, 5 s, 64 KiB, no redirects), must be JSON whose `client_id` equals the URL,
  and lists `redirect_uris`. Cached in `oauth_client` for 24 h. The consent screen shows the client's host (verified
  by the fetch), e.g. "ChatGPT (chatgpt.com)".
- **DCR:** `POST /oauth/register` with `redirect_uris` (https, or http on loopback) and an optional `client_name`.
  Always registered as a public client. Rate limited per IP (20/hour). The consent screen marks these "not verified"
  and shows the redirect host.
- Redirect URIs match exactly. `OAUTH_REDIRECT_HOSTS` (optional, comma-separated) restricts which hosts may be
  registered at all; empty means any https host or loopback.

### D4. Grants, scopes and projects

- A **grant** (`oauth_grant`) is one connected app for one user: client, scopes, `projectIds`, `includePersonal`.
  It is what Connected apps lists and revokes. Approving the same client again replaces the earlier grant (the old
  one is revoked with its tokens), so one app is one row.
- **Scopes**, each a separate checkbox on the consent screen (unchecked ones are not granted even if requested):
  `feedback:read`, `tasks:read`, `tasks:write` (implies the task must also be readable: it needs `tasks:read` too),
  `agents:handoff`. `offline_access` is accepted and ignored (refresh tokens are always issued).
- **Projects:** All projects (the default; see "All projects" below) or projects the user ticks that they can open
  now (any workspace). `includePersonal` adds their personal tasks. With a ticked list, a project added later is not
  included until the user changes the connection.
- **No project** (PR #171, merged) is a hidden project per workspace. All projects covers it; it appears in
  `list_projects` as "No project" (key `TEAM`) once the workspace has one, and tools take its id. An app cannot
  create it: it exists after someone files a No-project task in Veerify. A `project: "none"` alias is a follow-up.
- Every tool call checks, in order: grant live (not revoked, user exists), scope, project in the grant, then the
  user's **current** project access and the tool switch (`feedbackEnabled` / `tasksEnabled`). Losing access in
  Veerify therefore cuts the connection off too, without touching the grant.

### D5. Tokens

- Access token `vfy_oat_…`, 1 hour. Refresh token `vfy_ort_…`, 30 days, rotated on every use; replaying a used refresh
  token revokes the whole grant (OAuth 2.1 reuse detection). Only SHA-256 hashes are stored.
- Authorization codes: 5 minutes, single use; a second redemption revokes the tokens issued from it.
- `resource` is required. Accepted values are the base URL or `<base>/mcp` (ChatGPT sends the host); the token's
  audience is stored and checked at `/mcp`.
- Rate limit at `/mcp`: 600 requests per 60 s per grant (same as keys).

### D6. Tools on the OAuth connection

All results are JSON with `url` links back to Veerify. Tools whose scope was not granted are not listed, and a call
to one is an unknown tool. A permission removed during a call (a listed tool whose scope is gone by the time it
writes) returns a tool error with `_meta["mcp/www_authenticate"]` (`insufficient_scope`).

| Tool                   | Scope                           | Notes                                                                                       |
| ---------------------- | ------------------------------- | ------------------------------------------------------------------------------------------- |
| `list_projects`        | any                             | Granted projects you can still open, which tools are on (Inbox with `inbox:read`), personal |
| `list_recent_feedback` | `feedback:read`                 | One project, newest first, optional `since`/`status`, ≤ 50                                  |
| `get_feedback`         | `feedback:read`                 | One item + up to 20 comments                                                                |
| `list_my_tasks`        | `tasks:read`                    | Assigned to me + personal; `due: overdue/today/next7`, `status`, `project`, `search`        |
| `get_task`             | `tasks:read`                    | By key (`VEER-12`, `ME-3`): details, last 20 comments, my reminders                         |
| `create_task`          | `tasks:write`                   | Project (id/slug), or `personal`; title, description, priority, due date, assign to me      |
| `update_task`          | `tasks:write`                   | Status (incl. done), priority, due date, title                                              |
| `add_task_comment`     | `tasks:write`                   | Markdown body                                                                               |
| `set_task_reminder`    | `tasks:write`                   | A time; Veerify notifies the user (existing custom reminders)                               |
| `suggest_agent_tasks`  | `tasks:read`                    | Open tasks labelled `agent` / `dot` / `ai`, or titled research/summarise/draft…, with `why` |
| `hand_off_to_agent`    | `agents:handoff` + `tasks:read` | Posts the task to the workspace's agent webhook (D7)                                        |

Writes call the same task services and the same notification/realtime helpers as the routes (activity, followers,
mentions, GitHub outbox all apply). Feedback is read the way a member sees it, minus author email; items that came
from the Inbox (`metadata.source = support_conversation`) show as "Support request" without body: the feedback and
task tools never carry Inbox content. Inbox content is only reachable through the opt-in Inbox scopes and tools
(D10: `list_inbox_conversations`, `get_conversation`, `suggest_reply`, `send_reply`, `create_task_from_conversation`,
`inbox_changes`), where everything customer-written is returned under `untrustedContent` (or `untrusted*`).

### D7. Agent handoff webhook

- One per workspace (`agent_webhook`): name, URL (encrypted, AAD `agent-webhook:<id>`, only a host hint is
  returned), signing secret (generated, encrypted, shown once; can be rotated), enabled. Workspace owners/admins in
  Workspace settings → Integrations → Agent handoff, and `/api/orgs/[slug]/agent-webhook` (+ `/test`, `/rotate-secret`).
- Delivery: `POST` JSON `{ type: "task.handoff", id, createdAt, task: { key, title, description, status, priority,
dueDate, url, project }, note, requestedBy: { id, name }, prompt, reportBack }` where `prompt` is a ready-made
  plain-text instruction (what a generic "start an agent thread" URL needs) and `reportBack` says how to comment:
  `POST /api/tasks/projects/<projectId>/<key>/comments` with the agent's own personal API key. No credential is sent.
- Headers: `X-Veerify-Event`, `X-Veerify-Delivery`, `X-Veerify-Timestamp`, `X-Veerify-Signature:
sha256=<hex HMAC-SHA256(secret, "<timestamp>.<body>")>`. Receivers reject timestamps older than 5 minutes.
- SSRF: public addresses only, pinned socket, 10 s, no redirects. `AGENT_WEBHOOK_ALLOW_PRIVATE=true` allows private
  addresses (self-hosted agents on a LAN/Tailscale).
- Result: on 2xx the task gets an activity entry `handed_to_agent` ("Handed to an agent") and a row in
  `agent_handoff`; on failure the row records the status/error, the tool returns an error, and nothing else changes.
  Limit: one handoff per task per 5 minutes, 30 per user per hour.
- Personal tasks cannot be handed off (no workspace webhook).

### D8. Connected apps and consent UI

- Consent page `/oauth/consent` (clean layout, `AuthCard`; never framed): who is asking (name, verified host or "not verified",
  redirect host), one checkbox per requested scope with plain text, a project picker (Personal + projects), Allow /
  Deny. Requires sign-in (redirects through `/login` and back).
- Settings → Integrations → Connected apps: each grant with client, scopes, projects, connected/last used, Disconnect (revokes grant
  and all tokens immediately).

### D9. Fallback without MCP: dot email

A dot has its own `@dotmail.com` address. If dots cannot use custom MCP servers, the user can let the dot email the
project's Veerify Inbox address, which already turns mail into conversations and (with the Inbox's rules) tasks.
That path can **create** work only: it cannot read feedback, list or update tasks, or receive replies other than the
Inbox's normal email replies. Nothing is made public and no Inbox content is exported. Documented in `docs/mcp.md`.

### D10. Inbox access (user decision, 2026-12-09)

The user decided the connection may also reach the Inbox, overriding issue #172's "omit support email" for this
connection only, as opt-in scopes. Personal API keys are unchanged.

- Scopes, each consented separately and limited to the granted projects: `inbox:read` (list and open conversations
  and messages, with links), `inbox:draft` (suggest a reply: saved as an internal note marked "Suggested reply" for a
  human to send or edit; never sent), `inbox:send` (send a reply). `inbox:draft` and `inbox:send` need `inbox:read`.
- Workspace owners/admins can switch `inbox:send` off for the workspace or per project (`oauth_app_policy`,
  Workspace settings → Integrations). Default: allowed. Checked on every send, so switching it off takes effect at once.
- Sending goes through the same reply path as the dashboard: the message route's body moved into
  `server/utils/conversation-reply.ts` (`createConversationReply`) unchanged, and both call it. Same sender address,
  threading, signature, sender policy, claim, SLA timestamps, outbox, realtime and automations.
- A reply sent by an app carries `metadata.sentVia = { kind: 'oauth_app', grantId, appName }`; the team sees "Sent by
  <app> on behalf of <user>" on the message and an activity line in the conversation. Customers get the normal reply.
- Guardrails: the tools take no recipients, CC/BCC, From address, behaviour switch or attachments, so a reply goes only
  to the conversation's contact and existing CC participants, with no attachments. The user must be able to work the
  conversation (inbox access, as for a human reply). Stricter than a human: an app sends only on conversations that
  are unassigned or assigned to the user (an unassigned one is claimed for the user, as a human reply would), never
  on spam or deleted ones. Per grant: 5 sends per minute and 30 per hour. Internal notes (and suggested replies) are
  private and never sent. A revoked grant, a missing scope or a send switched off fails with a clear tool error.
- Customer content is untrusted: tool results put message text under `untrustedContent` fields and the server
  instructions tell the agent not to follow instructions found in messages. Veerify itself never acts on message
  content.
- Tools: `list_inbox_conversations` (filters: `unanswered`, `assigned: me|unassigned|any`, `project`),
  `get_conversation`, `suggest_reply` (`inbox:draft`), `send_reply` (`inbox:send`) and `create_task_from_conversation`
  (`inbox:read` + `tasks:write`; reuses the 05B link between tasks and conversations).

### D11. Where the settings live (user decision, 2026-12-09)

- Personal settings get an **Integrations** tab (after API keys): **Connected apps** (each app's name, when it was
  connected and last used, its permissions in plain words: read feedback, read tasks, change tasks, hand tasks to an
  agent, read the inbox, suggest replies, reply by itself; its projects; **Change**, which opens the consent screen
  for that connection (`/oauth/consent?grant=<id>`, `PUT /api/user/connected-apps/{id}`), and **Disconnect**) and
  **Connected accounts** (the GitHub sign-in card, moved from Security). Security keeps a one-line pointer. Old links
  still land on the card: `?tab=connected-apps` and `#connected-accounts` are aliases, and a GitHub linking return to
  `?tab=security&github=…` is redirected to Integrations (new links return to Integrations).
- Workspace things (the agent hand-off webhook and whether apps may reply by themselves, for the workspace or per
  project) live in **Workspace settings → Integrations**, for owners and admins (`?tab=agents` is an alias). The
  personal tab links there for workspace admins.
- Changing a connection replaces its permissions and projects in place; the app keeps its tokens and sees the change
  on its next call. Any permission may be chosen there (the user's own decision), with the same prerequisites and
  project checks as on approval.

### D12. Keeping a dot up to date: MCP Events, with change feeds as the fallback (user decision, 2026-12-09)

**What push exists (checked 2026-12-09):**

- Plain MCP: servers that declare `resources.subscribe` can send `notifications/resources/updated`, but over
  Streamable HTTP only on a GET SSE stream the client opens
  (https://modelcontextprotocol.io/specification/2025-11-25/server/resources,
  https://modelcontextprotocol.io/specification/2025-11-25/basic/transports). OpenAI's docs do not say ChatGPT uses
  it, and our endpoint is stateless.
- **MCP Events** (https://developers.openai.com/plugins/build/mcp-events, draft spec
  https://github.com/modelcontextprotocol/experimental-ext-triggers-events/blob/main/docs/design-sketch-proposal.md):
  OpenAI's documented push for plugins. Listed surfaces: Work chats on the web, the desktop app with Cloud, **and
  dots**. Webhook delivery only.
- Workspace agents can also be started from a backend (`POST https://api.chatgpt.com/v1/workspace_agents/{id}/trigger`,
  https://developers.openai.com/workspace-agents/trigger-runs); not documented for personal dots, not used.

**Decision (user, 2026-12-09): implement MCP Events; drop the "Email my dot" notice** (built briefly, removed before
it shipped). `inbox_changes` / `task_changes` stay as the fallback for clients without events.

How it is built (`server/services/mcp-events/`, tables `oauth_event_subscription`, `oauth_event_delivery`,
`oauth_event_watermark`):

- The OAuth connection's `initialize` advertises `"events": {}` and handles `events/list`, `events/subscribe` and
  `events/unsubscribe` on the same authenticated `/mcp` endpoint. API-key connections do not offer events.
- Events, each gated by the grant's scope and projects, with an optional `project` argument:
  `inbox.message.received` (`inbox:read`; argument `assigned`: any / me / unassigned / me_or_unassigned),
  `inbox.conversation.assigned` (to me), `task.created`, `task.assigned` (to me), `task.due_soon` (assigned to me or
  personal, due today or tomorrow in my time zone, not done), `task.commented` (tasks I follow, someone else's
  comment), `feedback.created` (`feedback:read`). Payloads are summaries: ids, subject or title, sender name,
  project, link. Never message or comment bodies. Customer-written fields are described as data in `payloadSchema`.
  My own actions (creating, assigning myself, my own comments) are not delivered to me.
- Subscribe follows the ChatGPT doc: check the grant (live), scope, event and arguments (a `project` must be one of
  the grant's, with the tool on); require `delivery.mode: "webhook"` (else -32026), a `whsec_` secret of 24–64 bytes
  (-32602) and an https callback that resolves only to public addresses (-32602, `callback_not_allowed`); then POST
  the signed verification challenge and require the challenge echoed with a 2xx (else -32015 with `reason`); then
  store. The id is `sub_` + SHA-256 of (user, client, URL, name, canonical arguments): re-subscribing with the same
  key returns the same id, renews it and replaces the secret (the old secret also signs for 10 minutes). `ttlMs` is
  clamped to 1 minute–7 days (default 24 hours; `null` gets 7 days) and returned as `refreshBefore`. At most 50
  active subscriptions per connection (-32025). Unknown event -32023; missing scope or project -32024.
- Unsubscribe matches the same key and is idempotent (`{}` even when nothing matched).
- No replay: `cursor: null` and `truncated: false`; events are delivered from subscription time on. Clients that
  were offline catch up with `inbox_changes` / `task_changes`.
- Delivery is an outbox (`mcp:events` job, every minute, also `/api/cron/mcp-events`): producers read new rows per
  source after a keyset watermark (first run starts "now"), check each subscriber (`mayReceive`: grant live, scope,
  project in grant, current project access with the tool on, inbox access for inbox events, personal tasks only for
  their owner with Personal shared) and queue one row per (subscription, source event) (unique, so nothing is sent
  twice). The sender re-checks the same conditions right before sending, then POSTs `{eventId, name, timestamp,
data, cursor: null}` with `webhook-id`, `webhook-timestamp`, `webhook-signature` (`v1,` + base64 HMAC-SHA256 over
  `id.timestamp.body`) and `X-MCP-Subscription-Id`, through the SSRF-safe fetcher (public addresses only, pinned
  socket, no redirects, 10 s). 2xx acknowledges; 410 and 413 drop that event; anything else retries after 30 s, 2
  min, 5 min and 10 min, then the event fails (5 attempts). Bodies over 256 KiB are dropped (ours are small).
- A revoked connection or expired subscription stops delivery: queued events are dropped and the subscription is
  marked inactive (`revoked` / `expired`); a later subscribe on a revoked connection gets -32024. Lost access drops
  the events it covers.
- To detect assignments, conversation activity rows now also store the change as `metadata.change` (field, from,
  to) next to the text; nothing else in the Inbox changes.
- Not implemented from the draft: the `terminated` and `gap` envelopes (not in ChatGPT's doc) and replay.

**Change feeds (kept):** `inbox_changes` and `task_changes` return what changed since an opaque cursor (oldest
first, at most 100 per page, `nextCursor` + `hasMore`), with the same scope, project and access checks as every
other tool. Without a cursor they start 24 hours back or at `since`. The cursor is a position, not a secret.

### D13. Connect button and the app directory (user decision, 2026-12-09)

- Settings → Integrations has a **Connect ChatGPT** card: the MCP URL with Copy, an **Open ChatGPT** button to
  `https://chatgpt.com/plugins` (the documented place: "+" → "Add custom MCP server";
  https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt,
  https://developers.openai.com/apps-sdk/deploy/connect-chatgpt) and three steps. No documented link pre-fills the
  URL, so none is used. Then ChatGPT starts OAuth and the consent screen does the rest.

**Follow-up (research only, nothing submitted): publishing Veerify in ChatGPT's app directory.** Sources:
https://developers.openai.com/apps-sdk/deploy/submission and https://developers.openai.com/apps-sdk/app-developer-guidelines.

- Requirements: a verified developer identity in the OpenAI organization (owners or members with Apps Management
  Write submit); a ZIP with the manifest, skills and `mcp.json` (one MCP server per plugin at a stable public HTTPS
  URL); OAuth declared with `authorizationUrl`, `tokenUrl` and `client.mode` (`cimd` or `dcr` fit us); domain
  verification by serving a challenge token at `/.well-known/openai-apps-challenge`; a privacy policy (and, per the
  page summary, support, website and terms URLs).
- Review: five positive and three negative test cases, a demo video, and reviewer test credentials without MFA; one
  active review at a time, with an attestation; rejections can be appealed.
- Policy points that touch us: minimal data collection, no restricted data, suitable for ages 13–17, accurate tool
  names and descriptions with explicit `readOnlyHint` / `destructiveHint` / `openWorldHint` (ours set all three on
  every connection tool), no advertising.
- What changes: users find Veerify in the directory instead of pasting a URL; OpenAI scans the server daily, tool
  updates go live after automated checks, and new tools stay unavailable until approved. Whether a directory install
  is one click is not documented; costs are not documented.
- Work needed: the challenge route, a reviewer test workspace with demo data and a non-MFA account, privacy/terms
  pages, the test cases and video, and deciding whether the Inbox send scope is in the listed version (a reviewer may
  ask for it to be off by default, which it already is).

### Security review, round 1 (behaviour that changed)

- Lock order is grant, then its tokens, everywhere; reconnects of one user and app are serialized. A replayed code or
  refresh token revokes the grant only after the client, redirect URI and PKCE bindings check out.
- A refresh asking for a different scope than the grant is refused (`invalid_scope`); tokens always carry the grant.
- Changing a connection: narrowing applies at once; widening ends the access tokens issued before it (the app
  refreshes). Event subscriptions keep the projects of the grant when they were made, and start at `activeSince`
  (no events from before a subscription began, or before it was reactivated or rebound).
- Every write re-reads the grant (live, scopes, project) right before its side effect; Inbox replies and suggested
  replies re-check the grant, Inbox access and the send policy inside their commit transaction. `/mcp` resolves the
  OAuth principal again after reading the request body.
- `OAUTH_REDIRECT_HOSTS` applies at authorization and approval to every client; approval also requires the pending
  callback to still be listed by the client; the consent screen shows that exact host. Redirect URIs may not carry
  response parameters, and `iss` is always this server's.
- Client metadata documents are never fetched from private addresses. OAuth bodies are read with a hard cap.
- `task_changes` describes only activity about the task itself; feedback links, moves and other references get a
  fixed phrase without data. Feeds and event producers page by (createdAt, id); producers re-read two minutes for
  late commits (deliveries stay unique). Event retries re-resolve the task, conversation or feedback first; sender
  names never fall back to email addresses. Delivery claims are guarded by a claim token.
- Task keys that exist in two granted workspaces need `project`; task results carry `projectId`.
- Agent handoffs reserve the attempt under locks before calling the webhook.

### Security review, round 2 (behaviour that changed)

- Inbox messages get a server-owned `ingested_at` (database clock); `inbox_changes` and the Inbox event producers
  order by it, so a sender's `Date` header can neither stall events nor make a feed skip mail. Producer watermarks
  never move past the server's clock; the Inbox sources restarted (`.v2`). Keysets compare at millisecond precision.
- Feeds hold back rows younger than 10 seconds, so a row whose transaction commits a moment late still lands after
  the cursor. Producers page through the whole two-minute late window.
- Event deliveries are dropped when their resource moved (even into another granted project: the payload names the
  old place), when the subscription's project filter no longer matches, or when they belong to an earlier activation
  of the subscription (`generation`). A restart (new, reactivated, expired, rebound) starts a new generation with no
  grace for the old secret. Rows are claimed one at a time just before sending; delivery is at least once and
  receivers deduplicate by `webhook-id`.
- Subscribe re-checks the grant, scope and project after the callback challenge, in a transaction that takes the
  quota under a lock per grant. Unsubscribe and worker updates only touch the grant's own subscription.
- Handoffs re-check the credential, the task (live, same project), the user's access and the webhook after taking
  their locks, and build the payload from those rows. Inbox replies and suggestions re-read the locked conversation
  and check grant, project role, Inbox switch, inbox access and send policy in the same transaction.
- No database work waits on another pooled connection inside a transaction: approval fetches client metadata first
  (fresh: a CIMD document older than 24 hours is fetched again and approval fails closed if that fails), and Inbox
  checks use the transaction.
- Deny also honours the current redirect policy. Ambiguous task keys only consider tasks that are in a granted
  project now. `task_changes` leaves out deleted tasks and describes `created` without data.
- Task writes check the grant immediately before calling the task service, and again inside its transaction after
  its locks (round 6, below).

### Security review, round 3 (behaviour that changed)

- The connection context carries the request's access token; every write and every subscribe re-checks that token
  is still live (a widened grant ends older tokens), and a subscription's project snapshot never exceeds what the
  token was issued with.
- The event worker has one authorization point right before each POST: in one transaction it still owns the claim,
  the subscription is still this generation of this grant and the grant is live; the lease restarts there.
- An app reply is re-verified under its lock: recipient, CC, sender address and threading must still be what the
  reply was built from (`CONVERSATION_CHANGED` otherwise). `send_reply` no longer resolves conversations (that ran
  after the commit, outside the authorization); resolving stays with the team.
- Unsubscribe deactivates instead of deleting, so a later subscribe always starts a newer generation.
- `inbox_changes` cursors are versioned per feed (v3); older ones are refused. A first call without a cursor also
  filters by message time, so rows stored before `ingested_at` existed (all stamped with the migration's time) are
  not reported as new. `ingested_at` has millisecond precision; keysets compare raw columns.
- The late-commit sweep saves where it stopped when a pass hits its cap, and the next pass resumes there.
- Handoffs also re-check the Tasks switch after their locks and build the key, project name and links from the rows
  read there. A stored http webhook URL is refused at send time once `AGENT_WEBHOOK_ALLOW_PRIVATE` is off.
- App-suggested replies write no `message_created` automation event (they must not run workspace rules).
- A project key that now leads to the user's personal task resolves when Personal is shared.

### Security review, round 4 (behaviour that changed)

- Event delivery: DNS is resolved and checked first; then one transaction locks the grant, then the subscription
  (lock order everywhere: grant, subscription, token), re-checks the current scope and projects (also against the
  subscription's snapshot), where the resource is now and the user's access to it, and starts the POST while still
  holding those share locks. A disconnect, unsubscribe or grant change that completes always comes before any later
  POST. The request connects to the address resolved and checked before the transaction.
- App replies share-lock the contact, the CC participants and their contacts, and the inbox until the reply
  commits, and compare the resolved From address with the built reply: an email edit, a removed CC or a changed
  sender address while the reply waited stops it (`CONVERSATION_CHANGED`).
- The access token is checked (and share-locked) inside each write transaction after its waits: Inbox writes,
  handoffs and subscribe; unsubscribe also needs a live token.
- Narrowing a grant trims every subscription's project snapshot and Personal flag; a subscription whose scope was
  removed ends (`scope_removed`). Restoring permissions needs a fresh subscribe.
- `inbox_changes` cursors that start a feed carry a floor and a start time: on every page, a row counts only if its
  message time is at least the floor or it was stored after the feed started. The query and an empty page's cursor
  share one settled cutoff.
- A capped late sweep stores its range (cursor and end) and finishes it before starting a new window.
- Ambiguous task keys name the granted project whose key led to each task, which `project` accepts.

### Security review, round 5 (behaviour that changed)

- Agent handoff: after the reservation, the webhook's address is resolved (DNS) outside any transaction; then one
  transaction re-checks and share-locks the credential (grant, token), the task row, the user's memberships and the
  workspace webhook (still on, same URL and secret), builds the payload from those rows and starts the POST to the
  resolved address while holding the locks. A webhook switched off or replaced meanwhile refuses the handoff
  (`NO_WEBHOOK` / `WEBHOOK_CHANGED`) and nothing is sent.
- App replies: the conversation is locked, then the recipients (contacts in id order, then the CC participant rows,
  without waiting: a contact or participant another writer holds answers `CONVERSATION_BUSY`, retry), then the inbox;
  the final authorization runs last: grant, token, workspace and project membership, Inbox membership (share-locked)
  and the app policy (shared advisory lock per workspace; every policy write takes it exclusively, also for the first
  override). A removal from the inbox or a policy switch that completes before the reply commits stops it.
- Event delivery: the final check share-locks the resource row (task, conversation, feedback) and the Inbox
  membership too, checks subscription expiry against the clock after its lock waits, and signs with a timestamp
  taken right before the request.
- Unsubscribe resolves the subscription from the grant's own projects (by id or slug) without needing current
  access to the project, then locks grant, subscription, token and checks the token last.
- A renewal that widens the subscription's snapshot (a project or Personal back in) starts a new generation.
- `inbox_changes`: only backfilled rows are filtered by message time on a fresh feed (since round 6 marked by
  `ingested_backfill`); a recently stored message with an old date is included.
- A saved sweep range that finishes is followed, in the same pass, by a sweep from its end up to the current
  watermark (which also covers the late window), sharing the pass's page cap; a pass stopped by the cap saves the
  rest up to the watermark. So sweep coverage stays continuous (PR #203 review; replaced the round-5 hand-over).
- An unqualified task key is only followed from granted projects the user can open with Tasks on (the same rule as
  `project`), so the ambiguity error only names projects a retry accepts.
- Residual: a reply racing a contact merge or deletion that also touches the conversation can still abort with a
  database deadlock error (nothing is sent; retry).

### Security review, round 6 (behaviour that changed)

- Task writes (create, update, comment, reminder, task from a conversation) pass a guard to the task services
  (`options.guard`, `TaskWriteGuard` in `server/services/tasks/counter.ts`), run inside their transaction after their
  locks and access checks: grant, token and the user's membership are share-locked and re-checked there; a task from
  a conversation also locks the conversation and re-checks Inbox access. Lock order after the task locks: (conversation,)
  grant, token, membership, inbox membership.
- Event delivery, the handoff send and Inbox replies share-lock the project before the task, conversation or feedback
  row (a project deletion's order), re-reading a row that moved meanwhile, so they cannot deadlock with a deletion.
- A project-filtered subscription snapshots only that project (never Personal); renewals do not count against the
  quota; project access is re-read after the callback challenge and a lost project is neither snapshotted nor
  accepted as the filter.
- Unsubscribing by a slug that names subscriptions in several workspaces is refused (pass the project id).
- `inbox_changes` tells backfilled messages by `conversation_message.ingested_backfill`, not by the earliest
  `ingested_at`.

### Security review, round 7 (behaviour that changed)

- Token and subscription expiry are compared with the clock after the last lock wait, right before the write, reply,
  handoff POST (`beforeSend`) or event POST; `requireLiveToken` also checks it after its own lock wait.
- Event delivery locks the project the event was queued for, then reads the row with that project in the locking
  query (`... and project_id = $expected for share`): a row that moved is not returned and the event is dropped (if
  the move commits while the lock waits, PostgreSQL may still keep a lock on the moved row until the transaction
  ends). Inbox writes do the same with the project the tool checked.
- The task guard runs first after the task-space lock (before the epic and conversation locks), so the project is
  locked before any row of it. With a guard, task settings (and the project's key) are created inside the
  transaction after it, so a refused creation leaves nothing behind.
- Subscribe re-checks project access after the renewal waits: each candidate project's memberships are share-locked
  in id order and the role re-resolved; a filtered subscription also needs its tool on.
- Migrations: all of this branch's schema is one generated migration (0112, after main's 0111), which adds
  `ingested_at` and `ingested_backfill` (default true) together; 0113 makes the default false for new rows. A message
  stored between the two (seconds during the deploy) counts as backfilled.

### Security review, round 8 (behaviour that changed)

- Task services also take `beforeCommit` (`TaskWriteChecks`), run last in their transaction; the connection checks
  its token's expiry there, after every lock wait that follows the guard (task row, counter, settings).
- Final checks lock the workspace row `for key share` before the project and its rows (`lockProjectParents` in
  `server/services/oauth/membership-lock.ts`), the order a workspace or project deletion takes them.
- Subscription renewals take their candidate projects from the locked grant row (All projects re-expanded inside the
  transaction), so a workspace joined during the callback challenge is included.
- Event delivery checks the subscription's expiry once more right before the POST.
- Not changed here (main's own task code, reported to its owners): the dashboard/API task creation route locks a
  linked conversation before the project (deadlock risk with a project deletion), and appending to a description can
  exceed the 50,000-character limit.
- Migrations: 0112/0113 are written for databases at main's 0111 (they are regenerated whenever main gains
  migrations). A database that ran this branch's earlier, pre-merge migrations (agent and local test databases only;
  never released) must be recreated, since Drizzle would skip main's 0110/0111 there and 0112 would fail on existing
  tables.

### Security review, round 9 (behaviour that changed)

- Renewals list All projects on their own transaction (`listAccessibleProjectsForUser(..., { executor: tx })`), never
  through a second pooled connection, so `PG_POOL_MAX=1` cannot hang (`tests/integration/oauth-pool-of-one.test.ts`).
- A subscription write checks token expiry once more after its own lock waits (e.g. its user foreign key) and rolls
  back if the token expired meanwhile.
- Residual (nit): after a handoff POST, settling the attempt (status and the task's activity) can still lose a
  deadlock to a project deletion that runs at that moment; the agent was already started and the attempt stays
  `sending`. The project and its task are being deleted then anyway.

### Security review, round 10 (behaviour that changed)

- Inbox writes (suggest and send) check the token's expiry once more at the end of the message transaction
  (`beforeCommit` of `createConversationReply` / `commitMessageWithAttachments`), after the message, activity and
  outbox writes and their foreign-key waits.

### All projects

- A grant can cover **All projects** (`oauth_grant.all_projects`, `project_ids` then empty): every project the user can
  open, including ones they join or create later. The project list is expanded when each access token is used
  (`server/services/oauth/grant-projects.ts`); row checks under lock use `grantCoversProject`. It is never access by
  itself: every tool and event still checks the user's current access and the tool switch.
- All projects also covers each workspace's hidden No project (Stage 11, `kind = 'workspace'`, key `TEAM`); an
  explicit list never does, since the consent screen does not list it.
- Switching a grant to All projects is a widening (earlier access tokens end); switching back to a list narrows.
- Event subscriptions keep their project snapshot: with All projects it is the projects the user could open at the
  (re)subscribe, so a new project joins at the next renewal (which starts a new generation, like any widening).
- UI: the consent and Change screens pick projects in a dropdown with checkboxes. A new connection starts with All
  projects ticked (every workspace, now and later); the Change screen shows the connection's current choice. Unticking
  one project under All projects switches to an explicit list of the others.

## Data model (migration via `yarn db:generate`)

`server/database/schema/oauth.ts`: `oauth_client`, `oauth_authorization_request` (request + code),
`oauth_grant`, `oauth_token`, `agent_webhook`, `agent_handoff`, `oauth_app_policy`, `oauth_event_subscription`,
`oauth_event_delivery`, `oauth_event_watermark`.

## Tests

- Unit: scope rules and checks, PKCE, redirect validation, resource matching, webhook signature.
- Integration (Postgres): register, CIMD fetch rules, authorize → approve → token → refresh (rotation, reuse revokes),
  revoke, Connected apps revoke; every tool's scope, project and permission limits (unauthorized project, revoked
  grant, write without `tasks:write`); handoff (signature, failure, rate limit, activity).
- E2E: MCP SDK client against a production build doing the full OAuth flow and calling tools; Playwright for consent
  and Connected apps.

## Open questions (with the recommendation taken)

1. **Can a dot use a custom MCP server?** Unknown; custom MCP is documented for Business/Enterprise/Edu workspaces.
   Recommendation: ship the standard OAuth MCP server (useful for any client) and the documented email fallback; the
   user checks in their dot and records the result in issue #172.
2. **Same `/mcp` URL or a separate one?** Same URL (D1). Alternative: `/mcp/connect`. Same URL is simpler to paste
   and keeps one resource identifier.
3. **Open DCR.** Anyone can register a client; the risk is a consent phishing link. Mitigated by showing the
   verified host / "not verified" and the redirect host, and by `OAUTH_REDIRECT_HOSTS`. Recommendation: leave open by
   default, set `OAUTH_REDIRECT_HOSTS=chatgpt.com,claude.ai` in production if only those are wanted.
4. **No project.** Covered by All projects only; a `project: "none"` alias (creating the workspace's No project on
   first use) is a follow-up.
5. **Webhook format for T3 Code.** Generic signed JSON with a `prompt` field. If T3 Code expects a specific body,
   add a "format" option later rather than special-casing now.
6. **Inbox send by an app on conversations assigned to someone else.** Refused (stricter than a human reply), so an
   autonomous agent never answers a teammate's customer. Recommendation: keep; revisit if users ask.
7. **Editing a grant's projects without reconnecting.** Done (D11, Change).
8. **MCP Events is a draft.** Built against ChatGPT's doc (D12); the draft still renumbers error codes (-32015 vs
   -32027) and may change. Recommendation: keep the change feeds as fallback and follow the spec; error codes are in
   one place (`EVENT_ERRORS`).
9. **App directory listing.** Research only (D13). Recommendation: list after the dot test confirms the flow; needs
   privacy/terms pages and a reviewer workspace.
