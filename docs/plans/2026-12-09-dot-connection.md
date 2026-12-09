# Veerify connection for ChatGPT dots (and other OAuth MCP clients)

Issue: [#172](https://github.com/Frogbyte-io/veerify/issues/172). Status: building (2026-12-09).

## Goal

A ChatGPT dot (OpenAI's always-on agent inside ChatGPT) connects to Veerify without anyone pasting an API key
into chat, and can:

1. read feedback of the projects the user picked (read-only, issue #172's scope);
2. create tasks and manage them: list mine / due soon / search, get one, mark done, change status, comment;
3. set reminders (Veerify sends them; a dot is always on, so "due soon" + Veerify's own reminders are enough);
4. suggest tasks the dot could do by itself;
5. hand a task to a coding agent (for example a T3 Code webhook-triggered task).

It is not confirmed that a dot can use a custom MCP server at all (see "Open questions"). Everything here is a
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
`scopes_supported: [feedback:read, tasks:read, tasks:write, agents:handoff, offline_access]`.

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
- **Projects:** the user ticks projects they can open now (any workspace). `includePersonal` adds their personal
  tasks. A project later added to the workspace is not included until the user reconnects.
- **No project** (PR #171, not on main yet) is a hidden project per workspace. When it lands, it is one more project
  in the picker and in `projectIds`; tools take `project: "none"` as an alias. No schema change is needed. Built
  against main; noted as a follow-up.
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

All results are JSON with `url` links back to Veerify. Tools whose scope was not granted are not listed; a call
anyway returns a tool error with `_meta["mcp/www_authenticate"]` (`insufficient_scope`).

| Tool                   | Scope                           | Notes                                                                                       |
| ---------------------- | ------------------------------- | ------------------------------------------------------------------------------------------- |
| `list_projects`        | any                             | Granted projects you can still open, which tools are on, `personal` if granted              |
| `list_recent_feedback` | `feedback:read`                 | One project, newest first, optional `since`/`status`, ≤ 50                                  |
| `get_feedback`         | `feedback:read`                 | One item + up to 20 comments                                                                |
| `list_my_tasks`        | `tasks:read`                    | Assigned to me + personal; `due: overdue/today/week`, `status`, `project`, `search`         |
| `get_task`             | `tasks:read`                    | By key (`VEER-12`, `ME-3`): details, last 20 comments, my reminders                         |
| `create_task`          | `tasks:write`                   | Project (id/slug), or `personal`; title, description, priority, due date, assign to me      |
| `update_task`          | `tasks:write`                   | Status (incl. done), priority, due date, title                                              |
| `add_task_comment`     | `tasks:write`                   | Markdown body                                                                               |
| `set_task_reminder`    | `tasks:write`                   | A time; Veerify notifies the user (existing custom reminders)                               |
| `suggest_agent_tasks`  | `tasks:read`                    | Open tasks labelled `agent` / `dot` / `ai`, or titled research/summarise/draft…, with `why` |
| `hand_off_to_agent`    | `agents:handoff` + `tasks:read` | Posts the task to the workspace's agent webhook (D7)                                        |

Writes call the same task services and the same notification/realtime helpers as the routes (activity, followers,
mentions, GitHub outbox all apply). Feedback is read the way a member sees it, minus author email; items that came
from the Inbox (`metadata.source = support_conversation`) show as "Support request" without body, so no Inbox
content leaves Veerify through this connection.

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

## Data model (migration via `yarn db:generate`)

`server/database/schema/oauth.ts`: `oauth_client`, `oauth_authorization_request` (request + code),
`oauth_grant`, `oauth_token`, `agent_webhook`, `agent_handoff`, `oauth_app_policy`.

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
4. **No project.** Built against main; one-line alias once PR #171 merges (D4).
5. **Webhook format for T3 Code.** Generic signed JSON with a `prompt` field. If T3 Code expects a specific body,
   add a "format" option later rather than special-casing now.
6. **Inbox send by an app on conversations assigned to someone else.** Refused (stricter than a human reply), so an
   autonomous agent never answers a teammate's customer. Recommendation: keep; revisit if users ask.
7. **Editing a grant's projects without reconnecting.** Not in v1 (disconnect and connect again). Add if asked.
