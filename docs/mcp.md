# Veerify MCP server

Veerify exposes a Model Context Protocol endpoint at `/mcp`. Claude Code (or any MCP client) connects with a personal
API key and acts as that user, with exactly that user's permissions. This is Phase 1 (foundation): a small set of
universal tools that reach every dashboard API route. Purpose-built tools for feedback, roadmap and more are coming later.

## 1. Create a key

1. Sign in and open Settings, then API keys (`/settings#api-keys`).
2. Create a key. Pick an expiry (30, 90 or 365 days, or never).
3. Copy it immediately. Keys look like `vfy_usr_...` and are shown **once**; only a hash is stored.

You can have at most 25 active keys. Revoke a key in the same screen; the next request made with it returns 401.

Keys are managed through `GET/POST /api/user/api-keys` and `DELETE /api/user/api-keys/:keyId`. These endpoints need a
browser session: a request made with a key gets 403, so an agent can never mint or revoke keys.

## 2. Connect Claude Code

```bash
claude mcp add --transport http veerify https://<your-veerify-host>/mcp --header "Authorization: Bearer vfy_usr_..."
```

`/mcp` is POST only (stateless Streamable HTTP, JSON responses), accepts only key credentials (a cookie-only request
gets 401 with `WWW-Authenticate: Bearer realm="veerify"`), caps request bodies at 4 MiB (413), and limits each key to
600 requests per 60 seconds. One tool call can make several internal requests.

The same key also works as `Authorization: Bearer vfy_usr_...` on every dashboard route under `/api/`. An invalid,
revoked or expired key returns 401 and never falls back to a cookie. Key credentials cannot change the account email.

## 3. Context: workspace and project

Each key stores its own active workspace and project. The agent changes it with `set_context`. To override it per
request, send these headers (on the MCP connection or on direct API calls):

| Header                   | Value                                            |
| ------------------------ | ------------------------------------------------ |
| `X-Veerify-Organization` | Workspace id or slug                             |
| `X-Veerify-Project`      | Project id, or project slug within the workspace |

- Both are access-checked: if the user cannot open it the request fails with 403. There is never a silent fallback to
  another workspace.
- Nothing is persisted under a header override. If the header workspace has no project, the request fails with 409.
- If the MCP connection itself sends these headers, the context is pinned and `set_context` refuses.

## 4. Tools

| Tool              | Purpose                                                              |
| ----------------- | -------------------------------------------------------------------- |
| `whoami`          | The user, credential type, workspace/project and `contextPinned`     |
| `list_workspaces` | Workspaces you belong to, with your role                             |
| `list_projects`   | Projects you can open                                                |
| `set_context`     | Change the key's stored workspace and project                        |
| `search_api`      | Find API operations by keyword or tag, or fetch one by `operationId` |
| `call_api`        | Call an operation: `method`, `path`, optional `query` and `body`     |
| `import_*`        | Move feedback from another tool into a project (see section 6)       |
| `mail_*`          | Email domains, addresses and forwarding for a project (see below)    |

### What `call_api` refuses, and why

`call_api` only reaches the dashboard API as the user. It refuses:

- `/api/auth/` (sign-in, sessions, 2FA): credentials must not manage credentials;
- `/api/cron/` and `/api/test`: internal and test-only routes;
- `/api/public/auth/`: public-auth handoff;
- `/api/user/api-keys`: an agent must not create or revoke keys;
- `/api/device/`: device login approval is for a human in a browser;
- `/api/newsletter/confirm/` and `/api/newsletter/u/`: links from newsletter emails act for the recipient;
- anything outside `/api/` (URLs, other hosts), traversal such as `/api/../api/auth/x`, double encoding, and paths
  containing `;` or non-ASCII characters: these could be used to dodge the checks above.

### Known gaps in Phase 1

- Connecting GitHub is a browser OAuth flow.
- `PUT /api/projects/{slug}` replaces the whole `settings` object, so send every key, including the module flags
  (`feedbackEnabled`, `roadmapEnabled`, `changelogEnabled`, `supportEnabled`, `marketingEnabled`, `statusEnabled`,
  `newsletterEnabled`).

## 5. Recipes

Each recipe is a prompt followed by the tool calls an agent makes. Run `search_api` with `operationId` to see the
full request shape.

### "Rename my project and turn on the roadmap"

1. `whoami` to confirm workspace and project.
2. `search_api` with `query: "update project"`.
3. `call_api` `GET /api/projects/{slug}` to read the current `settings`.
4. `call_api` `PUT /api/projects/{slug}` with `{ "name": "New name", "settings": { ...current settings, "roadmapEnabled": true } }`.

`settings` is replaced, not merged. Send the full object or omitted keys revert to defaults.

### "Add a product"

1. `whoami`.
2. `search_api` with `query: "create product"`.
3. `call_api` `POST /api/projects/{slug}/products` with `{ "name": "Decker" }` (the slug is derived from the name
   unless you pass `slug`). Project admins only.

### "Set up a custom domain"

1. `whoami`.
2. `search_api` with `query: "custom domain"`.
3. `call_api` `PUT /api/projects/{slug}` with `{ "customDomain": "feedback.example.com" }` (send `settings` too if you
   also change it, per the note above).
4. `call_api` `GET /api/projects/{slug}/verify-domain` with `query: { "domain": "feedback.example.com" }` (it must
   equal the project's current custom domain). The result lists the DNS records the domain needs.
5. Create those records in your DNS provider with your own DNS tool; Veerify cannot create them for you. Then repeat
   step 4 until the domain verifies.

### "Give my new site an email address that forwards to me"

The `mail_*` tools wrap Project settings → Email. Domains and forwards need a project admin.

| Tool                               | What it does                                                                     |
| ---------------------------------- | -------------------------------------------------------------------------------- |
| `mail_list_domains`                | Domains with status, receiving status, `lastReceivedAt`, `existingMxHosts`, DNS  |
| `mail_add_domain`                  | Connect a domain or subdomain; returns the DNS records                           |
| `mail_verify_domain`               | Check a domain's DNS now                                                         |
| `mail_check_receiving`             | Ask the provider for receiving status and `lastReceivedAt` now                   |
| `mail_remove_domain`               | Remove a domain (409 `DOMAIN_IN_USE` while addresses use it)                     |
| `mail_list_addresses`              | Addresses, delivery, forwards with confirmation status, `forwarding`, usage      |
| `mail_list_inboxes`                | Inbox ids for `mail_create_address`                                              |
| `mail_create_address`              | `inboxId`, `address` (or `*@domain`), `deliverToInbox`, `forwardTo` (max 5), …   |
| `mail_update_address`              | Change delivery, forwards (`forwardTo` replaces them), behaviour, product, inbox |
| `mail_delete_address`              | Delete an address                                                                |
| `mail_resend_forward_confirmation` | Resend a mailbox's confirmation email (429 while Frogmail's rate limit holds it) |
| `mail_stop_forwarding`             | Stop forwarding to a mailbox for its whole domain                                |

1. `mail_add_domain` with `domain: "newsite.com"` (or a subdomain such as `mail.newsite.com` when the apex already
   has mail). Show the user the ownership TXT and DKIM records; they add them at their DNS host. No SPF change is
   needed.
2. `mail_verify_domain` until the domain is `verified`. The MX record then appears (`receivingStatus: pending_mx`).
   If `existingMxHosts` is non-empty, tell the user the MX moves all mail for the domain away from those hosts and
   suggest a subdomain instead. Receiving turns `active` once the MX record resolves.
3. `mail_list_inboxes`, then `mail_create_address` with `address: "hello@newsite.com"`, the inbox id, and
   `forwardTo: ["me@example.org"]` (add `deliverToInbox: false` to forward only).
4. Tell the user to click the confirmation link Frogmail sends to `me@example.org`. `mail_list_addresses` shows
   the forward as `verified` afterwards. Forwarding starts then; earlier mail is not forwarded later. Until a
   forward is confirmed, a forward-only address also delivers to the Inbox (`inboxFallback: true`).
5. To confirm receiving, ask the user to send a test email to the address, then `mail_check_receiving` until
   `lastReceivedAt` changes.

`forwardTo` needs `forwarding: true` in `mail_list_addresses`; without it, addresses deliver to the Inbox only.

### "Change a tool's settings"

Every tool with settings has one page, `/<tool>/settings`, linked from Project settings → Tools. Everything on those
pages is in the API and works with a personal key; `search_api` with the `tag` finds the operations.

| Page                                           | Tag                  | Operations                                                                                                                                                                                                                                                                    |
| ---------------------------------------------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Project settings → Tools                       | `Projects`           | `PUT /api/projects/{slug}` (`settings.*Enabled`, see the note above)                                                                                                                                                                                                          |
| Project settings → API keys                    | `Projects`           | `listProjectApiKeys` (`?kind=server`), `createProjectApiKey`, `revokeProjectApiKey`: see the server keys recipe below                                                                                                                                                         |
| Feedback settings (`/feedback/settings`)       | `Projects`           | Categories (`listProjectCategories`, `createProjectCategory`, …), statuses (`listProjectStatuses`, `createProjectStatus`, …), GitHub (`getProjectGithubIntegration`, `updateProjectGithubIntegration`), app keys (`createProjectApiKey` with `kind: "app"` and a `productId`) |
| Inbox settings (`/inbox/settings`)             | `Support`            | Inbox, members, canned responses, SLA, CSAT, automation, project policy, website forms (`listSupportForms`, `createSupportForm`, …)                                                                                                                                           |
| Marketing settings (`/marketing/settings`)     | `Marketing`          | `getMarketingSite`, `putMarketingSite`, search terms under `/api/marketing/projects/{projectId}/terms`                                                                                                                                                                        |
| Status settings (`/dashboard/status/settings`) | `Status`, `Projects` | `getStatusSubscription`, `setStatusSubscription` (your own alert emails), Discord webhooks (`listProjectDiscordWebhooks`, `updateProjectDiscordWebhook` with `monitor_down`/`monitor_up`)                                                                                     |
| Newsletter settings (`/newsletter/settings`)   | `Newsletter`         | `listNewsletterLists`, `updateNewsletterList` (`showOnPublicSite`, `browserSignupsEnabled`, `allowedOrigins`, `apiConsentAllowed`)                                                                                                                                            |

Connecting GitHub is still a browser OAuth flow; the rest of Feedback settings is not.

### "Create a server key for my website"

Server keys (`vfy_srv_…`) belong to the project, not to a tool: one key serves Inbox website forms and newsletter
signups. They are secrets. A server key skips the allowed-websites check, the hidden spam field and the per-visitor
limits (it has its own per-key and per-IP limits), and can start newsletter subscriptions as confirmed when the request sends `consent.confirmed: true` for a list
with `apiConsentAllowed` (otherwise they stay pending until the person confirms by email).

1. `whoami`. Project admins only.
2. `call_api` `GET /api/projects/{slug}/api-keys` with `query: { "kind": "server" }` to see existing keys (names,
   prefixes, last used; never the key).
3. `call_api` `POST /api/projects/{slug}/api-keys` with `{ "name": "Shop backend", "kind": "server" }`. The response
   carries the key once.
4. Hand the key to the user to store as a secret on their server. Do not write it into a repository, browser code, a
   mobile app or a chat log that others read, and do not keep it yourself.
5. To rotate or after a leak: create the new key, let the user deploy it, then `call_api`
   `DELETE /api/projects/{slug}/api-keys/{keyId}`.

Personal keys may create and revoke server keys (a project-admin decision, the same as in the browser). Ask the user
before creating one. Sites that post from the browser don't need a key at all: they use the form's or list's public
ID and its allowed websites.

### "Start a newsletter and add our beta testers"

The newsletter has no dedicated tools: `search_api` with `tag: "Newsletter"` lists its operations, and `call_api` runs
them. Members list and add subscribers; creating, editing and deleting lists, and deleting subscribers, needs a
project admin. Design: `docs/plans/2026-12-05-newsletter/design.md`.

1. `whoami`, then turn the tool on as in the first recipe: `GET /api/projects/{slug}`, then
   `PUT /api/projects/{slug}` with the full `settings` plus `"newsletterEnabled": true`.
2. `call_api` `POST /api/projects/{slug}/newsletter/lists` with `{ "name": "Beta testers", "consentText": "Send me
beta invites and product news by email." }`. Each list holds its own settings: `consentText` (versioned; every
   consent event keeps the wording shown), `allowedOrigins` and `browserSignupsEnabled` for a website form,
   `showOnPublicSite` for the signup box on the public site, `apiConsentAllowed` for server signups that are already
   confirmed, and `productIds`. Change them later with `PUT /api/projects/{slug}/newsletter/lists/{listId}`.
3. `call_api` `POST /api/projects/{slug}/newsletter/subscribers` with `{ "email": "...", "name": "...", "listIds":
["<list id>"] }` for each person. New subscriptions stay `pending` until the person confirms by email; an agent
   cannot mark anyone confirmed. Read the response before reporting an invite as sent:
   - `suppressed: true`: the address opted out of all email from the workspace; nothing was stored or sent.
   - `lists`: `[{ listId, status }]`. Lists already `confirmed` stay confirmed and get no email.
   - `confirmationRequired: true` means a confirmation email was due; `confirmationSent: true` means the mail server
     accepted it. The same address is not mailed again for a list within 10 minutes of its last confirmation email; when no list was due, both are `false`.

   Limits: 100 adds per hour per user and 300 per project. For large lists, use the server API from your own
   backend instead: `POST /api/v1/newsletter/subscribers` with a project server key and `{ "email": "...",
"lists": ["<list slug or id>"] }` (note `lists`, not `listIds`). It needs a server key, so `call_api` cannot use it.

4. `call_api` `GET /api/projects/{slug}/newsletter/subscribers` with `query: { "listId": "...", "status":
"confirmed" }` to see who has confirmed; `DELETE .../subscribers/{subscriberId}` removes a person and their
   consent history.

What stays closed to keys: `GET .../subscribers/{subscriberId}` (one person's full export with consent history)
needs a browser session and returns 403, and `call_api` refuses the confirmation and unsubscribe links
(`/api/newsletter/confirm/`, `/api/newsletter/u/`) because they act for the recipient.

Newsletter settings (`/newsletter/settings`) shows every signup option, list by list. The same options through the API:

- Signup box on the public site: `updateNewsletterList` with `{ "showOnPublicSite": true }`. It only appears on
  public projects.
- A form on your own website: `updateNewsletterList` with
  `{ "browserSignupsEnabled": true, "allowedOrigins": ["https://www.example.com"] }`. The form posts to
  `/api/public/newsletter/{publicId}/subscribe` with `email`, `consent: true` (after showing the list's consent text) and optionally
  `consent_version`, the version of the text shown; no key.
- From your backend: a project server key (see "Create a server key for my website") and
  `POST /api/v1/newsletter/subscribers`.

### "Invite a teammate"

Workspace membership runs through `/api/orgs/{slug}/...`; `search_api` with `query: "member"` or `tag:
"Organizations"` lists the operations. A key acts with its owner's workspace role: owners and admins manage members,
plain members can only list them. Better-Auth's own `/api/auth/organization/*` endpoints stay refused.

1. `list_workspaces` for the workspace `slug` and your `role`.
2. `call_api` `POST /api/orgs/{slug}/invitations` with `{ "email": "sam@example.com", "role": "member" }` (`admin`
   and `owner` are allowed too; only owners can invite an owner). The response is the pending invitation; it expires
   after 48 hours. Check `data.emailSent`: when `false`, the invitation exists but the email did not go out, so
   send the same body again with `"resend": true`. A 409 carries `data.code`:
   - `INVITATION_ALREADY_EXISTS`: send the same body with `"resend": true` to extend it and email again;
   - `ALREADY_MEMBER`: they are already in this workspace;
   - `EMAIL_ALREADY_IN_ORG`: a person belongs to one workspace, so they must leave their other one first;
   - `MEMBERSHIP_LIMIT_REACHED` (50 members) or `INVITATION_LIMIT_REACHED` (100 pending).
3. `call_api` `GET /api/orgs/{slug}/invitations` to see who has not accepted yet (expired ones carry `expired:
true`); `DELETE /api/orgs/{slug}/invitations/{invitationId}` revokes one.
4. Once they have joined, `GET /api/orgs/{slug}/members` lists them. Use the member `id` (not `userId`) for:
   - `PATCH /api/orgs/{slug}/members/{memberId}` with `{ "role": "admin" }` to change their workspace role;
   - `DELETE /api/orgs/{slug}/members/{memberId}` to remove them from the workspace.

The rules are the browser's: admins invite and revoke `member` and `admin` invitations, and change or remove plain
members only (never admins or owners, and never grant `owner`); owners can change anyone, including other owners and themselves, but a workspace always keeps
one owner (409 `LAST_OWNER`). Project roles are separate: `/api/projects/{slug}/members`.

Email-domain self-signup is managed with `GET`/`POST /api/orgs/{slug}/signup-domains`, `DELETE .../signup-domains/{domainId}` and
`PUT .../signup-domains/settings` (`{ "notifyAdmins": true }`); owners and admins only. Joining itself is browser-only. Removing
a member blocks them from re-joining through the domain; accepting a new invitation, or being added again directly, clears the block for the live membership (sending the invitation does not).

### "What's on my plate, and hand the team-day task to Sam"

Tasks has one list for a workspace, filtered like the Tasks page's views (`search_api` with `tag: "Tasks"`).

1. `call_api` `GET /api/tasks/list?assignee=mine` lists open tasks assigned to you plus your personal tasks
   (`status=any` or `done` for more; `project=personal`, `project=none` for No project, or a project id narrows it;
   `q=` searches titles and keys such as `VEER-31`). `GET /api/tasks/views/builtin` shows the My tasks and All tasks
   views as you see them.
2. Team work that fits no project goes to the workspace's **No project**: `POST /api/tasks/workspace-project` returns
   its id (creating it the first time); use that id with the project task routes.
3. To hand a personal task to someone, move and assign in one step: `POST
/api/tasks/projects/personal/{taskKey}/transfer` with `{ "to": "<No project id>", "assigneeIds": ["<userId>"] }`.
   The task must be your own personal task, and you must be able to open the destination with Tasks on (404 or 403
   otherwise); each assignee must also be able to open it (400 otherwise). `GET /api/tasks/list?people=1&project=none` lists who can be assigned there.
4. To swap one assignee without touching the others: `PATCH /api/tasks/projects/{projectId}/{taskKey}` with `{
"removeAssigneeIds": [...], "addAssigneeIds": [...] }`.

## 6. Importing feedback from another tool

Seven tools (project admin required) let an agent move feedback, comments, votes, people, statuses, categories and
changelog entries from another system into a project. The agent does the fetching and converting; Veerify validates,
previews and writes. The format (`veerify-import/1`) is served by `import_get_format` and the resource
`veerify://imports/schema`.

| Tool                 | Purpose                                                                                    |
| -------------------- | ------------------------------------------------------------------------------------------ |
| `import_get_format`  | JSON Schema and an example batch. Call this first                                          |
| `import_create_run`  | Draft run: `source`, `sourceLabel`, optional `product`, `project`, `onExisting`            |
| `import_add_records` | Stage one batch: sections only, not the full document; unknown sections are a 400          |
| `import_preview`     | The plan: `counts` per section (`create`, `update`, `unchanged`, `skip`), `kept`, `issues` |
| `import_commit`      | Write the run. Returns `{ run }` with `run.summary = { counts, kept }`                     |
| `import_status`      | Run status, counts, summary and issues; poll after a large commit                          |
| `import_cancel`      | Cancel an unfinished run and drop its staged records                                       |

`project` defaults to the active project.

### Rules

- Always preview, show it to the user, and commit only after they agree. Preview works only on a draft run (409 after
  commit).
- `records` in `import_add_records` holds only the sections (`statuses`, `categories`, `people`, `feedback`,
  `comments`, `changelog`). It is not the full document: `format`, `target`, `source` and `sourceLabel` are rejected
  (they belong to `import_create_run`).
- Limits: 1,000 records per `import_add_records` call and a 4 MiB request body (the records route and `/mcp` both
  refuse more with 413), 50,000 records per run, 10,000 listed `votes` per feedback (put larger totals in `voteCount`,
  at most 2,147,483,647). Runs of 500 records or fewer commit inline. Larger runs return `committing`; poll
  `import_status` until `completed`. A commit that hits a temporary database error stays `committing` and resumes on
  the next background tick; it fails after 10 such errors in a row.
- Re-importing is an ongoing sync where Veerify wins. A field is updated from the source only if nobody changed it in
  Veerify since the last import; edited fields are kept and the preview lists them under `kept`. New comments, votes and
  people are added. Nothing is ever deleted because it is missing from the source. `onExisting: "skip"` creates only
  records not seen before.
- What the team deletes in Veerify stays deleted. Imported feedback or comments deleted in Veerify are skipped on every
  later import from the same source (`skip` with the issue "Deleted in Veerify"; replies under a deleted comment and
  votes on deleted feedback are skipped too). When a user removes an imported vote that was attributed to them, the
  vote row is kept but detached from the user, so a re-import does not add the vote back.
- Votes: listed votes become vote rows. `voteCount` is a signed net counter that becomes a baseline for votes you do
  not list. If a re-run omits `voteCount`, the stored baseline is kept.
- Changelog links to feedback are created only when the entry is first imported.
- An import has no side effects: nobody is emailed or notified, no GitHub calls are made, and no subscriptions are
  created.

### Imported people

- Imported people are never emailed and never become users.
- An import never matches users by email. Importing a person whose email belongs to an account does not attribute
  anything to that account.
- Activity is attributed to a user only after that user verifies a matching email: following the verification link
  (also after an email change), signing up with an already verified email (social sign-in, magic link), or a magic-link
  sign-in that verifies the address. At that moment the person's imported posts, comments and votes become theirs (the
  person is "claimed"). Other account updates, such as a name change or turning on two-factor authentication, never
  claim anything.
- Later imports for a person who has already been claimed are attributed to that user.
- Newly imported people are not auto-claimed, even when a verified account with the same email already exists. They
  are claimed the next time that user verifies the email.
- Changing your email in Settings marks it unverified and sends a verification link to the new address.
- Converters key people known only by email as `email_<sha256 of the lowercased address>`, never the raw address. Do
  the same when you build `externalId`s yourself.
- Erasing a contact (Workspace, erase contact) tombstones the imported person: name and email are removed, links and
  counts stay, and a re-import never brings that data back. An `externalId` equal to the address is replaced by its
  hashed form, import issues that mention the address are deleted, and staged batches of unfinished runs lose the
  person and every reference to the address. A person later imported with an erased (suppressed) address is created
  without personal data. Staged batches are deleted when a run finishes.
- Source `metadata` on feedback is stored under `metadata.import.extra`. Erasure does not cover it. Do not put personal
  data there.

### "Migrate from Canny"

1. `whoami` to confirm the project, then `import_get_format`.
2. Fetch the Canny data with your own Canny access (boards, posts, comments, votes, users, changelog) and convert it to
   the format: one `externalId` per Canny id, `votes` where Canny lists voters, `voteCount` where it only gives a
   total.
3. `import_create_run` with `source: "canny"` and a `sourceLabel`.
4. `import_add_records` in batches of at most 1,000 records. Statuses, categories and people first is fine, but order
   does not matter within a run.
5. `import_preview`. Read `counts`, `taxonomy` and `issues` to the user, then ask to continue. When the project still
   uses the built-in statuses and the import adds one, `taxonomy.statuses` also lists the built-ins (flagged
   `systemDefault: true`): they are saved to the project, but `counts.statuses.create` counts only imported statuses.
6. `import_commit`. If the run is `committing`, poll `import_status`.

### "Re-run weekly from GitHub issues"

Use `source: "github-issues"` and the issue number as `externalId`, and repeat the same recipe each week. Records seen
before are matched by `source` plus `externalId`, so only new issues, comments and votes are created and changed titles
or bodies update. Anything the team edited in Veerify in the meantime is kept (see `kept` in the preview). Closed or
deleted issues are not removed from Veerify.

## Headless agents: device login

An agent with no key and no browser can ask the user to approve it (OAuth device flow, RFC 8628). A `/mcp` request
without a valid key gets 401 with `error.details.hint` pointing here.

```bash
HOST=https://<your-veerify-host>

# 1. Start. client_name (max 60 characters) is shown to the user and becomes the key name.
resp=$(curl -sf -X POST "$HOST/api/device/code" -H 'content-type: application/json' -d '{"client_name":"My agent"}') || { echo "device/code failed"; exit 1; }
device_code=$(echo "$resp" | jq -r '.device_code // empty')
[ -n "$device_code" ] || { echo "$resp"; exit 1; }
interval=$(echo "$resp" | jq -r .interval)

# 2. Show the user this link and wait for them to approve it.
echo "Open: $(echo "$resp" | jq -r .verification_uri_complete)"

# 3. Poll every `interval` seconds.
while true; do
  sleep "$interval"
  # The token endpoint answers 400 for pending and slow_down, so no -f here; an empty body is an error.
  tok=$(curl -s -X POST "$HOST/api/device/token" -H 'content-type: application/json' \
    -d "{\"device_code\":\"$device_code\"}")
  [ -n "$tok" ] || { echo "empty response from device/token"; exit 1; }
  err=$(echo "$tok" | jq -r '.error // empty')
  [ -z "$err" ] && break
  [ "$err" = "slow_down" ] && interval=$((interval + 5))
  [ "$err" = "authorization_pending" ] || [ "$err" = "slow_down" ] || { echo "$tok"; exit 1; }
done

# 4. Use the key as the bearer for /mcp and /api/.
access_token=$(echo "$tok" | jq -r .access_token)
```

`/api/device/code` is public, rate limited to 10 per 60 s per IP, and returns `device_code`, `user_code`,
`verification_uri`, `verification_uri_complete`, `expires_in` (600 s) and `interval` (5 s). The user opens the link,
signs in if needed, checks that the code matches the one the agent showed, and chooses Allow or Deny on the `/device` page.

`/api/device/token` accepts JSON or form-encoded `{ device_code, grant_type? }`. On success it returns 200
`{ access_token: "vfy_usr_...", token_type: "Bearer", expires_in: 7776000 }`. Failures are 400
`{ error, error_description }`:

| `error`                 | Meaning and what to do                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------- |
| `authorization_pending` | The user has not decided yet. Keep polling.                                                 |
| `slow_down`             | Polling too fast (or the per-IP limit of 600 per 60 s was hit). Add 5 s to the interval.    |
| `access_denied`         | The user denied the request, or they already have 25 active keys. Stop.                     |
| `expired_token`         | The 10 minute window passed. Start over with a new code.                                    |
| `invalid_grant`         | Unknown or already redeemed `device_code`. Start over.                                      |
| `invalid_request`       | Malformed request (missing `device_code`, bad `grant_type`, body too large). Fix and retry. |

Security notes:

- The user also gets an email when a key is issued this way, with a link to revoke it.
- Only approve a request you started yourself. The page warns "Only approve if you started this request yourself."
- The issued key has full access, the same as a key you create in Settings, and expires after 90 days.
- It appears in Settings, then API keys, as "via device login", counts toward the 25-key cap and can be revoked there.
- Agents cannot use `/api/device/` through `call_api`; approving needs a browser session.

## 7. Coverage of the API

Every non-exempt route must carry an `@openapi` block; `yarn openapi:check` (run in CI) enforces this, and
`search_api` is built from it. Run `yarn openapi:generate` to rebuild the spec.
