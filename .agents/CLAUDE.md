# CLAUDE.md — Veerify

This file is the single source of truth for AI assistants working on this codebase. Read it in full before making any changes.

---

## Project Overview

Veerify is a feedback management and verification platform built with **Nuxt 3**. It provides features for collecting user feedback, voting on feature requests, managing workspaces, projects and products, and presenting public roadmaps. The application ships a full authentication system (email/password + OAuth-ready), organization management, two-factor authentication, and a transactional email layer.

---

## Technology Stack

| Layer           | Technology                                                 |
| --------------- | ---------------------------------------------------------- |
| Framework       | Nuxt 3 (Vue 3)                                             |
| Language        | TypeScript                                                 |
| UI Components   | shadcn-vue 2.9 / reka-ui 2.12 (New York), see `docs/ui.md` |
| Styling         | Tailwind CSS v4 (`@tailwindcss/vite`)                      |
| Icons           | Nuxt Icon — Lucide icon set                                |
| Authentication  | Better-Auth v1.2+                                          |
| ORM             | Drizzle ORM                                                |
| Database        | PostgreSQL 17.5                                            |
| Email           | Nodemailer via `nuxt-nodemailer`                           |
| Dark Mode       | `@nuxtjs/color-mode` (system preference, dark fallback)    |
| Package Manager | Yarn                                                       |

---

## Directory Structure

```
/
├── .agents/                     # AI assistant configuration
│   ├── CLAUDE.md                # This file — full project instructions
│   └── skills/                  # Reusable agent skill prompts
│       ├── new-api.md           # Scaffold a protected server API endpoint
│       ├── new-page.md          # Scaffold a new dashboard page
│       ├── new-component.md     # Scaffold an Options API Vue component
│       └── db-change.md         # Guide a schema change end-to-end
├── assets/css/main.css          # Tailwind entry + CSS custom properties (light/dark)
├── components/
│   ├── settings/                # Settings tab components (Profile, Security, etc.)
│   ├── sidebar/                 # AppSidebar, NavUser, ProjectSwitcher
│   └── ui/                      # shadcn-vue components (CLI-generated + density tweaks, see docs/ui.md)
├── layouts/
│   ├── clean.vue                # Minimal layout for auth pages
│   └── dashboard.vue            # Full layout: sidebar + header + slot
├── lib/
│   ├── auth.ts                  # Better-Auth SERVER config (plugins, email hooks)
│   ├── auth-client.ts           # Better-Auth CLIENT config (Vue client, exports)
│   ├── email.ts                 # sendEmail / sendEmailVerificationEmail / sendPasswordResetEmail
│   ├── email-templates.ts       # HTML+text templates for verification & password reset
│   └── utils.ts                 # cn() helper (clsx + twMerge)
├── middleware/
│   └── auth.global.ts           # Client-side route guard (protected vs auth routes)
├── pages/                       # File-based routing (Nuxt convention)
│   ├── [...slug].vue            # Public project site, and `/` (redirect to /dashboard or /login)
│   ├── login/index.vue
│   ├── signup/index.vue
│   ├── forgot-password/index.vue
│   ├── dashboard/index.vue
│   ├── feedback/index.vue
│   ├── reports/index.vue
│   ├── settings/index.vue
│   └── help/index.vue
├── server/
│   ├── api/
│   │   ├── auth/[...all].ts     # Catch-all Better-Auth handler
│   │   └── user/profile.put.ts
│   └── database/
│       ├── drizzle.ts           # pg Client + drizzle() instance export
│       ├── schema/
│       │   ├── auth.ts          # All table definitions (user, session, account, etc.)
│       │   └── index.ts         # Re-exports everything from auth.ts
│       └── migrations/          # Drizzle-kit generated SQL migrations
├── auth-schema.ts               # Mirror of server/database/schema/auth.ts (BetterAuth reference)
├── components.json              # shadcn-vue CLI config
├── docker-compose.yml           # Production: PostgreSQL only
├── docker-compose-dev.yml       # Development: PostgreSQL + Mailpit
├── drizzle.config.ts            # Drizzle-kit config (schema path, dialect, credentials)
├── nuxt.config.ts               # Nuxt modules, runtime config, shadcn config
├── tsconfig.json                # Extends Nuxt-generated tsconfig
├── .env.example                 # All required environment variables
└── .cursor/                     # Cursor IDE rules (MDC format) — see below
```

---

## Development Setup

### Prerequisites

- Node.js 22.12+
- Yarn
- Docker (for local PostgreSQL + Mailpit)

### Initial Bootstrap

```bash
yarn install
docker compose -f docker-compose-dev.yml up -d   # starts postgres + mailpit
cp .env.example .env                              # fill in values (see below)
yarn db:migrate                                   # apply all migrations
yarn dev                                          # start dev server on :3000
```

### Environment Variables

All variables live in `.env`. Development defaults (from `docker-compose-dev.yml`):

```
POSTGRES_USER=veerify
POSTGRES_PASSWORD=veerifypassword
POSTGRES_DB=veerifydb

BETTER_AUTH_SECRET=<generate a random secret>
BETTER_AUTH_URL=http://localhost:3000

SMTP_HOST=localhost
SMTP_PORT=1025
SMTP_SECURE=false
MAIL_FROM=noreply@veerify.com
MAIL_FROM_NAME=Veerify
```

The database connection in `server/database/drizzle.ts` and `drizzle.config.ts` reads `PGHOST`, `PGUSER`, `PGPASSWORD`, `PGDATABASE`, `PGPORT` with hardcoded dev defaults matching the compose file.

### Local Email (Mailpit)

During development, emails are captured by Mailpit — they are never sent to real addresses.

- SMTP endpoint: `localhost:1025`
- Web UI to inspect sent mail: `http://localhost:8025`

---

## NPM Scripts

| Script             | Purpose                                                 |
| ------------------ | ------------------------------------------------------- |
| `yarn dev`         | Start Nuxt dev server                                   |
| `yarn build`       | Production build                                        |
| `yarn preview`     | Preview production build locally                        |
| `yarn db:generate` | Generate a new Drizzle migration from schema changes    |
| `yarn db:migrate`  | Run pending migrations against the database             |
| `yarn db:push`     | Push schema directly (no migration file — dev use only) |
| `yarn db:studio`   | Open Drizzle Studio UI                                  |

---

## Architecture & Data Flow

```
Browser
  │
  ├─ pages/*          (file-based routes, Options API components)
  ├─ middleware/auth.global.ts   (client-side route guard)
  ├─ lib/auth-client.ts         (Better-Auth Vue client)
  │
  ▼
Nuxt Server
  ├─ server/api/auth/[...all].ts   → Better-Auth handles all /api/auth/* requests
  ├─ server/api/user/profile.put.ts → session check → Drizzle query
  │
  ▼
Better-Auth (lib/auth.ts)
  ├─ Drizzle adapter → PostgreSQL
  ├─ Organization plugin  (max 5 orgs, 50 members each)
  ├─ TwoFactor plugin      (TOTP, issuer "Veerify")
  └─ Email hooks → lib/email.ts → lib/email-templates.ts
```

### Request Lifecycle (protected API route)

1. Client sends request to `/api/user/profile` (PUT)
2. Server handler calls `requireAuth(event)` (`server/utils/auth-middleware.ts`), which accepts a session cookie or a personal API key
3. If neither is valid → 401
4. Otherwise, read body, validate inputs, run Drizzle query, return result

---

## Authentication System

### Server Side — `lib/auth.ts`

- Initialised with `betterAuth()` using the Drizzle adapter
- Tables mapped: `user`, `session`, `account`, `verification`, `organization`, `member`, `invitation`, `twoFactor`
- `emailAndPassword` enabled with hooks for `sendVerificationEmail` and `sendResetPassword`
- GitHub sign-in runs on the Veerify GitHub App's OAuth client (`GITHUB_APP_*`, `docs/github-app.md`); without a valid
  App config the provider is off and the button is disabled. OAuth tokens are stored encrypted (`encryptOAuthTokens`).
- Every `/api/auth/*` request goes through `handleAuthRequest` (`lib/auth.ts`), not `auth.handler`: it lets a refused
  Connect GitHub become a requested move of that GitHub account to the signed-in user (`server/services/auth/github-move.ts`,
  `docs/github-app.md`). A GitHub-only user sets a password in Disconnect's dialog (`POST /api/user/password`, sign-in under 24 h old) or
  through the reset email (`/reset-password`) before unlinking.
- Plugins: `organization` and `twoFactor`

### Client Side — `lib/auth-client.ts`

```typescript
import { authClient, signIn, signUp, signOut, useSession } from '~/lib/auth-client'
```

- `authClient` — full client with `.organization` and `.twoFactor` namespaces
- `useSession(useFetch)` — returns `{ data: session, isPending }` (reactive refs)
- `signIn`, `signUp`, `signOut` — convenience re-exports

### API keys and MCP

Personal API keys (`vfy_usr_...`, Settings → API keys) let an agent act as a user. Setup and recipes: `docs/mcp.md`.

- `requireAuth` (`server/utils/auth-middleware.ts`) resolves `Authorization: Bearer vfy_usr_...` first. An invalid,
  revoked or expired key is 401 with no cookie fallback. Key logic lives in `server/utils/user-api-keys.ts`.
- `requireInteractiveSession` returns 403 for keys; use it on anything a key must not do. `isCredentialPrincipal`
  tells the two apart. Keys cannot change the account email.
- Active workspace and project are stored per credential on the `user_api_key` row. `X-Veerify-Organization` and
  `X-Veerify-Project` override them per request, are access-checked (403, never a silent fallback) and persist nothing.
- `/mcp` (`server/routes/mcp.ts`, tools in `server/mcp/`) is POST-only for key principals and OAuth access tokens
  (connection tools only, below), 4 MiB body limit, 600 requests per 60 s per key or per OAuth grant. `call_api` refuses `/api/auth/`, `/api/cron/`, `/api/public/auth/`, `/api/user/api-keys`,
  `/api/user/app-sign-in` and `/api/test`.
- Device login (RFC 8628, `server/services/device-login.ts`): `/api/device/code` and `/api/device/token` are public; the
  `/device` page and `/api/device/requests/*` need a browser session. An approved request mints a `createdVia: 'device'`
  key (90 days, full access, counts toward the 25-key cap). `/mcp` 401s carry `error.details.hint` pointing at it.
  `call_api` refuses `/api/device/`, `/api/newsletter/confirm/` and `/api/newsletter/u/`.
- OAuth connection (ChatGPT dots and other OAuth MCP clients; `docs/mcp.md` §8, plan
  `docs/plans/2026-12-09-dot-connection.md`): our own authorization server in `server/services/oauth/` (`/oauth/*`,
  `/.well-known/oauth-*` in `server/routes/`, tables in `server/database/schema/oauth.ts`). `vfy_oat_` access tokens are
  accepted only by `/mcp`, which then serves the small tool set in `server/mcp/connection/` (never `call_api`);
  `requireAuth` never resolves them. Every connection tool checks scope, then the grant's projects, then the user's
  current project access and tool switch. Writes reuse the task services and the routes' notify/publish helpers;
  task writes pass `options.guard` (`TaskWriteGuard`) so the grant, token and membership are re-checked under the task lock.
  Agent handoff webhooks (one per workspace, `server/services/agent-handoff/`) are HMAC-signed. The agent prompt (panel
  Copy / Edit, `GET …/agent-prompt` and the handoff payload) comes only from `buildAgentPrompt` (`lib/agent-prompt.ts`);
  add task context to it in `loadAgentPromptContext` (`server/services/agent-handoff/prompt-context.ts`) and Start
  rules in `agentHandoffBlocker`. Inbox tools
  (`inbox-tools.ts`, opt-in scopes) send only through `createConversationReply` (`server/utils/conversation-reply.ts`,
  also behind the messages route) and mark messages with `metadata.sentVia`.
  MCP Events (`server/services/mcp-events/`, job `mcp:events` every minute): `events/*` on the OAuth connection,
  webhook delivery from an outbox, signed Standard Webhooks style, access re-checked at queue and send time.
  Producers read source tables after a watermark; conversation activity rows carry `metadata.change` for them.

### Crawlers and AI agents

Public boards load their data in the browser, so the server adds a machine-readable layer (`server/services/public-site/`):

- `/robots.txt`, `/sitemap.xml`, `/llms.txt`, `/llms-full.txt` (`server/routes/`) answer per host: the app host
  describes Veerify, the API and MCP; a workspace subdomain lists its projects (plus `/<project>/llms.txt`); a custom
  domain describes its project.
- Each public feedback item has its own URL: `/<project>/p/<title-slug>-<id>` (custom domain: `/p/...`; non-UUID ids
  are used bare). Only the trailing id matters, so renamed items keep working; the canonical link carries the current
  slug. The board opens the item's details over itself and keeps the address bar in sync (`lib/public-site-path.ts`).
- Any public page is available as markdown at `<page>.md` (board root: `/index.md`) or with `Accept: text/markdown`
  (handled in `server/middleware/subdomain.ts`).
- `server/plugins/public-site-head.ts` adds title, description, canonical, Open Graph, JSON-LD and a `<noscript>`
  copy of the content to SSR HTML.
- Only what anonymous visitors can see is included: public projects/products, non-hidden feedback (no support-derived
  items), published changelog entries, and only tools that are on. Snapshots are cached for 60 s per project.
- New public pages: add them to `lib/public-site-path.ts` and the renderers in `server/services/public-site/render.ts`.

### Private feedback statuses and status history

`project.hidden_feedback_statuses` (values, built-in ones too; Feedback settings → Statuses, `PUT
/api/projects/[slug]/statuses/visibility`) keeps posts in those statuses off every public page.

- A public reader of feedback uses `publicFeedbackCondition(project)` (lists) or `requirePublicFeedback` (one post) and
  `listPublicStatuses`, never `is_hidden` alone. Members, and the author on the post itself, still see them.
- Write a status only through `changeFeedbackStatus`, or `writeFeedbackStatus` in your own transaction: they add the
  change to `feedback_status_change`. Bulk writes call `recordFeedbackStatusChanges` in the same transaction.
- A move to a private status is announced to the team only, not to subscribers or linked support contacts.
- List filters live in the address (`lib/feedback-filters.ts`), on `/feedback` and on the public board.

### Discord notifications

Projects post events to Discord through incoming webhooks (Project settings → Integrations). Details: `docs/discord.md`.

- Code lives in `server/services/discord/`; rows in `discord_webhook` (`server/database/schema/integrations.ts`). URLs
  are encrypted (`SECRETS_ENCRYPTION_KEY`, AAD `discord:<id>`) and never returned, only `urlHint`.
- Event sites call `queueDiscordEvent(projectId, event)` (fire-and-forget, never throws) after their write has
  committed, usually next to `notifyProjectMembers`. Inbound mail/forms use `queueDiscordInboundMessage` from
  `announceInboundMessage`. It is per project, separate from `createNotification`; do not move it in there.
- New event: add the key to `DISCORD_EVENT_TYPES` (`events.ts`), the embed in `payload.ts`, the option in
  `components/project/ProjectSettingsIntegrations.vue`, and the OpenAPI enums of the webhook routes.
- Only Discord webhook URLs are accepted (`url.ts`: discord.com, discordapp.com, ptb./canary.discord.com, optional
  `/api/vN/`); the URL is rebuilt as `https://discord.com/api/webhooks/<id>/<token>`. Repeated 401/404 switches a webhook off (`disabledReason = 'webhook_gone'`).
- `monitor_down` is the only event that may ping: with the webhook's `mentionOnDown` its `content` is `@here`.

### Native app (Android)

The Android app is a Capacitor shell (`mobile/`, its own package) that loads this dashboard. Plan and the contract
between server, web and shell: `docs/plans/2026-12-25-android-app.md`.

- The web side is `lib/native-app.ts` (wired by `plugins/native-app.client.ts`); `isNativeApp()` detects the shell and
  `@capacitor/core` is loaded only inside it. Never call `PushNotifications.register()` unless the shell reports
  `pushAvailable` and `/api/push/config` reports `native.android`: without Firebase it crashes the app.
- Push: `sendPushToUser` delivers to `push_subscription` (Web Push) and `push_device` (FCM, `server/services/fcm.ts`,
  env `FCM_*`, see `docs/pwa-push.md`). Only FCM's `UNREGISTERED` deletes a device.
- A new notification type also needs a channel in `lib/push-channels.ts`.
- GitHub sign-in runs in a browser tab, never in the WebView (`lib/native-sign-in.ts`): `/app-sign-in` there hands the
  app a one-use, 2-minute code (`POST /api/user/app-sign-in`, `server/services/auth/native-app-sign-in.ts`, hash only in
  `verification`), bound to a PKCE challenge and the browser session; the app trades it at
  `POST /api/auth/native-app/sign-in` (`native-app-plugin.ts`) for its own session with the browser session's
  `createdAt`. A shell without `signInScheme` keeps the button disabled; magic links are offered only with `opensLinks`.
- Links that open the app are hostile input (any app can send them): only `decideAppUrl` (`lib/native-links.ts`) decides
  what they do. App ids are in `lib/android-app.ts`; `/.well-known/assetlinks.json` comes from `ANDROID_APP_LINKS`.
- Decide shell-only UI after mount (the server cannot know).

### Tasks page (Stage 11)

Plan: `docs/plans/2026-12-06-tasks-module/stage-11-one-page.md`. One `/tasks` page whose views decide what shows;
project is a filter (`lib/task-view-config.ts`).

- **No project**: one hidden project per workspace (`project.kind = 'workspace'`, `server/services/tasks/workspace-project.ts`),
  created on first use, open to every member, key `TEAM` when free (else the next free key; use the returned key). Any query that lists a workspace's projects adds
  `standardProjectsOnly` (`server/utils/project-access.ts`); `listAccessibleProjects(..., { includeWorkspace: true })`
  is for Tasks only. It can never be the active project, be reached by slug or be connected to GitHub. Lookups by id
  stay unchanged.
- Built-in views My tasks / All tasks: code defaults, a workspace default (owners/admins) and per-person adjustments
  in `task_view_builtin` (`server/services/tasks/builtin-views.ts`).
- The page reads `GET /api/tasks/list` (`resolveTaskListScope` in `server/utils/task-list-scope.ts`); labels filter by
  name across the projects in view.
- Rows and cards open the task in `TaskDetailPanel` (`?task=<key>`; full screen on phones; Mark done, comments with
  Internal, ⋯ for the full page and GitHub). From 1024px, when the list keeps 480px, the panel is a pane docked next to
  the list (#230, `lib/task-pane.ts`): a click anywhere on a row selects, ↑ ↓ / J K move, the edge resizes it (compact
  under 360px, hidden under 240px), Choose fields… and the width are kept in `localStorage`. Double-click, Enter or
  ⤢ open the whole task in `TaskFullModal` (`?full=1`, ↑ ↓ step through the list). The task page body is
  `components/tasks/TaskFullView.vue` (props instead of the route; `embedded` asks the host to navigate); the
  `/tasks/<key>` page only wraps it. The People board (`TaskPeopleBoard`) reassigns
  with assignee deltas; a personal task asks for a project and moves with `assigneeIds`. Task field saves (task page,
  panel, timeline drags, People board) and the panel's reads share `lib/task-save-queue.ts` (`queueTaskSave`, one at a
  time with a deadline).
- Two menu entries open it (Stage 12E, `lib/task-entry.ts`): the project group's **Tasks** (`/tasks?project=<id>`, no
  `view`: project setup, `TaskProjectNav`, board by default, layout remembered in `user.settings.tasks`) and **My
  tasks** under You (`/tasks`, default view **My focus**, `TaskFocusView`). The menu item's URL and preference key is
  `/tasks?project=active`; links go through `navHref` (`lib/sidebar-nav.ts`). Picks for a day (`task_day_pick`) and
  Suggested for you (`server/services/tasks/suggestions.ts`, computed on read, Not now in
  `task_suggestion_dismissal`) only ever show tasks the person can open now.
- New task is description-first (`TaskQuickCreateDialog`): an empty title takes `POST /api/tasks/title-suggestion`
  (`server/services/tasks/title-suggestion.ts`: the workspace's own AI key via `callOrgLlm`, 3 s, else the first
  sentence, `lib/task-title.ts`). No separate AI switch: removing the workspace key opts out. Never log descriptions.
- Task library (Stage 12F, `server/services/tasks/library.ts`, `library-add.ts`, `lib/task-library.ts`): blueprints and
  kits per workspace; writes take `lockLibrary` (before any task lock). Adding from the library and Save to library set
  `task.blueprint_id` (how an epic knows what it already has). Never seed a library automatically.
- Areas (Stage 12G, `server/services/tasks/areas.ts`, `lib/task-areas.ts`): per project; a task's area is its own
  `area_id`, else its epic's, else that epic's parent's (`effectiveTaskAreaId` in SQL, `areasOfTasks` for DTOs). Epics
  nest one level (`assertParent` in `epics.ts`). Anything that moves a task to another project or Personal clears its
  `area_id`, like `epic_id`. The Map layout reads `…/map` and `…/epics/[epicRef]/map` (`server/services/tasks/map.ts`).
- AI summaries (12K, `server/services/tasks/summary.ts`, job `tasks:summaries`): long descriptions (`lib/task-summary.ts`)
  get one or two sentences from the workspace key, stored with the description's SHA-256 and shown only while it
  matches. Never log descriptions or summaries; never bump `updated_at` when writing one.
- Epic page (Stage 12J, `docs/plans/2026-12-12-task-planning/stage-12j-epic-page.md`): `?task=KEY-E<n>` opens an
  epic wherever a task opens (`isEpicKey`, `TaskEpicPanel` / `TaskEpicFullView`, both on `TaskEpicBody`); build links
  with `epicPanelQuery` / `epicPageLink` (`lib/task-epic.ts`). Epic comments (`epic_comment`, recaps from meetings via
  `postEpicRecaps`) and activity (`epic_activity`) live in `server/services/tasks/epic-comments.ts`; record activity
  with `recordEpicActivity` in the write's transaction. Epic summaries run in the `tasks:summaries` job.
- Description images (`task_image`, `server/services/tasks/images.ts`, `lib/task-images.ts`): pasted, dropped or picked
  on the task page, checked like feedback attachments (images only, 10 MB), linked as
  `![name](/api/tasks/images/<id>)` (the only image links that render) and served only to people who can open the task
  now.

- Checklists (Stage 12B, `task_checklist_item`): write items only through `server/services/tasks/checklist.ts`
  (`insertChecklistItems` inside a transaction that holds the task's space lock, e.g. creating a task from the library);
  it keeps the 100-item cap and the `checklist_changed` activity. Never synced to GitHub; `- [ ]` lines in descriptions
  stay description text.

### Task dependencies and Waiting (Stage 12A)

Plan: `docs/plans/2026-12-12-task-planning/stage-12a-dependencies.md`. "Needs" / "Unlocks" in `task_dependency`;
Ready / Blocked is computed (`lib/task-dependencies.ts`), never stored.

- Write links only through `applyTaskDependencyChanges` (`server/services/tasks/dependencies.ts`): it takes the space
  locks, then one advisory lock per workspace (`task-deps:<orgId>`), so its cycle check sees every link. Read them for
  many tasks with `dependencyInfoOfTasks(rows, viewerUserId)` (links to projects the viewer cannot open are hidden).
- `waiting_reason` / `waiting_until` / `waiting_since` mean something only while `status = 'waiting'`: a writer that
  moves a task out of Waiting clears them (`waitingUpdate` in `tasks.ts`); readers never show them otherwise.

### Plan suggestions (Stage 12I)

Plan with AI and MCP `propose_plan_changes` store `task_plan_proposal` rows (`server/services/tasks/plan-proposals.ts`,
types in `lib/task-plan.ts`, plan `docs/plans/2026-12-12-task-planning/stage-12i-plan-ai.md`). Proposals never change
tasks by themselves: only `applyPlanProposal` writes them, through the 12A dependency service and `updateTask` /
`updateEpic`. Every change passes `validatePlanChanges` (refs of the proposal's project only, dependency dry run).
The project read for agents and the model is `readProjectPlan` (`plan.ts`); never log the descriptions it carries.
Storing, applying or dismissing a proposal publishes `plan.changed` on the project channel (`TaskPlanPanel` reloads);
a new proposal also notifies the project's admins (`task_plan_proposed`, preference `taskPlanSuggestions`,
`plan-notify.ts`).

### Sort in rounds (Stage 12D)

New tasks of a project (open, last 14 days, no priority or nobody assigned, and nobody changed status, priority or
assignees since creation, nor placed it in a sort that changed nothing: `sort_reviewed` activity) are sorted in
`TaskSortRounds` (board banner, header Sort button; 12H opens it from a meeting through its props/events). Round logic
and the changes list live only in `lib/task-sort-rounds.ts` (the view, `POST /api/tasks/sort-suggestions` rules and
the MCP `sort_tasks` share it); Apply always goes through `POST /api/tasks/bulk`, plus `POST …/sort/reviewed` for placed
tasks it does not change (`sortReviewedIds`). Suggest uses the workspace AI key (`callOrgLlm`), never logs
descriptions, rules otherwise.

### Tasks meeting (Stage 12H)

Plan: `docs/plans/2026-12-12-task-planning/stage-12h-meeting.md`. A project's weekly meeting on `/tasks`
(`server/services/tasks/meetings.ts`, `meeting-agenda.ts`, pure parts in `lib/task-meeting.ts`, tables in
`server/database/schema/task-meetings.ts`).

- Decisions write tasks only through `recordMeetingDecision` / `undoMeetingDecision` (bulk service with
  `expectUpdatedAt`, so `before` is exactly what was replaced and Undo never overwrites a later change).
- New reasons for the Stuck step go in `STUCK_PROVIDERS`, filters for "Ready, nobody on it" in `READY_FILTERS`
  (`meeting-agenda.ts`); 12A plugs waiting / blocked in there.
- Epics have no comments: the recap lives on `/tasks/meetings` and goes to Discord (`meeting_recap`).
- Anything that writes tasks for an open meeting holds a `task_meeting.in_flight` entry (`claimSlot` / `releaseSlot`)
  while it writes, so End can hold the recap back until it is recorded (#281). Never hold the meeting row lock across
  task writes.
- Workspace switches (`lib/task-planning-tools.ts`, `organization.settings.tasksSortEnabled` / `tasksMeetingEnabled`)
  only hide Sort and the meeting in the app; the API and MCP keep working.

### Notification channels and emails

Each notification-type row in Settings → Notifications has a "Send to" menu (`SettingsNotificationChannels`); the channels each row
offers and their defaults are in `lib/notification-channels.ts`, stored as flat keys (`taskAssignedEmail`,
`newFeedbackPush`). `prefersNotificationChannel` (`server/utils/notifications.ts`) combines the row switch, the master
switch (`pushNotifications` / `emailNotifications`) and that choice; push checks it per type.

- Email is offered on `taskAssigned` and `taskDueReminders` (`EMAIL_NOTIFICATION_TYPES`). Never send these one by one:
  `queueNotificationEmail` adds a `notification_email_queue` row in the transaction that stores the notification, and
  `notifications:email-digest` (every minute, `server/services/notification-email/digest.ts`) sends one email per
  person 10 minutes after their oldest waiting row, re-checking each item (done, unassigned, moved, access, choice).
- The address is the verified account email, or another one confirmed with a mailed 6-digit code
  (`user_notification_email`, `/api/notifications/email`; setting, confirming and resetting need a browser session).
- New emailed kind: its `PREFERENCE_KEY_BY_TYPE` entry, email in `PREFERENCE_CHANNELS`, `EMAIL_NOTIFICATION_TYPES`, a
  `queueNotificationEmail` call in the transaction that stores it, a `liveItem` case and the template.
  New channel (Discord, Dot): an entry in `NOTIFICATION_CHANNELS` and its delivery.

### GitHub App

Tasks reaches GitHub through one GitHub App (setup: `docs/github-app.md`; plan:
`docs/plans/2026-12-06-tasks-module/stage-06-github-app.md`). Code in `server/services/github/`, tables in
`server/database/schema/github.ts`. GitHub sign-in uses the same App (`lib/auth.ts`). The older per-project GitHub
OAuth integration for feedback (its tables, routes, webhook and `GITHUB_CLIENT_*`) was removed in 07D (#186);
feedback reaches GitHub only through the App.

- Env `GITHUB_APP_*` (six variables): all set and valid, or GitHub is off (`requireGithubApp()` answers 503).
- An installation is linked to a workspace only by the verified install flow (`installations.ts`): never from an id
  sent by a client or from an `installation.created` webhook. One installation belongs to one workspace.
- Installation tokens come only from `installationToken(config, rowId)` (`tokens.ts`), which reads the
  `github_installation` row itself; they stay in memory and are never stored, logged or returned. Call GitHub through `githubRequest()`.
- `/api/github/app/webhook` verifies `X-Hub-Signature-256` on the raw body before parsing and applies each
  `X-GitHub-Delivery` once (`github_webhook_delivery`, written in the same transaction as the effect).
- Repository connections (`repos.ts`, `github_repo_connection`): connect only repositories an installation of the
  project's own workspace lists on GitHub; every write takes the repository lock (below), then locks the `github_installation` row and re-checks the
  project admin in the transaction. One default project per repository. Issue routing: `routing.ts`.
- Issue sync (Stage 07, `sync-inbound.ts`): `issues` / `issue_comment` deliveries import and update tasks inside the
  delivery's transaction and never call GitHub (reads are queued in `github_sync_op`). One task per issue
  (`task_github_issue` unique constraints). Per issue, `lockGithubIssues` (`issue-lock.ts`) before the task space
  lock; changes merge against the link's snapshot (`merge.ts`, mapping in `mapping.ts`); notifications and realtime
  run after commit. A task's GitHub state on the task DTO: `task-state.ts`.
- Per repository (07C, Tasks settings → GitHub → Settings dialog, `TaskGithubRepoSettings.vue`): auto-import (`auto_import_scope`: `assigned` to project members, or `all` open issues), the
  type / priority imported issues get without labels (`default_type`, `default_priority`) and `sync_direction`
  (`both` | `from_github`). GitHub → Veerify only never writes to the repository: the worker ends push, comment,
  close and create ops of such links without a call (`SyncLink.oneWay`), and the merge takes GitHub's value where
  both sides changed. Helpers in `lib/github-repo-settings.ts`.
- Pick-and-import (07C, `/tasks/github/import`, `picker.ts`): one repository per listing; imports run
  `importPickedIssue` / `createTaskFromIssue` in `sync-inbound.ts` under a delivery's locks, like auto-import.
- Feedback on the App (07C2, `feedback-issues.ts`, `feedback-issue-sync.ts`): `feedback_github_settings` per project,
  `feedback_github_issue` for "issue only" posts (created by the `feedback_issue` op), closes completing posts in the
  delivery's transaction. Linking a post to an existing issue and unlinking it (#17): `feedback-link.ts` (through the
  project's task when one has the issue, else a `linked` row; never writes to GitHub).
- Linking a GitHub account later (`recordGithubIdentity` → `link-catchup.ts`) drops the person's id from the merge base
  of tasks that do not have them and queues quiet reads (they are added, not notified) and pushes (Veerify-only
  assignments go to GitHub). Without it the next sync would unassign them on GitHub. `/tasks` asks people without
  GitHub to connect it (`TaskGithubConnectBanner`, `GET /api/tasks/github-account`).
- Label mapping (08B, `labels.ts`, `github_label_mapping`; Repository settings → Labels, `TaskGithubLabelMapping.vue`):
  one GitHub label per Tasks label per connection, stored by GitHub id and node id; `type:*`, `priority:*` and routing
  labels are reserved. Mapped labels merge as sets (`mergeLabels`), both ways on two-way repositories (one-way ones send
  nothing back); a mapped change on a linked task queues
  `issue_labels` (`sync-labels.ts`, GraphQL add / remove by node id, `labels_in_flight` for the echo); unmapped labels
  never leave Veerify. Mapping changes clear the label from `snap_labels` and queue reads (union of both sides). The
  `label` webhook stores renames and drops deleted labels' mappings.
- Pull requests (#230, `pull-requests.ts`, `task_github_pull_request`): `pull_request` deliveries are matched to tasks
  of projects connected to the repository that may share its content (linked issue closed or referred to in the
  title / body, or the task key in the title or branch), under the workspace repository lock, the installation share
  locks and the repository's connection rows (no issue or task-space locks: only link rows change); the task DTO's
  `pullRequests`. Read-only: never written to GitHub. Needs the App's Pull requests: Read-only permission.
  `github_pull_request_state` keeps the last state applied per workspace, repository and PR (pruned with the
  deliveries): older deliveries are skipped, and one of the same second with other content is read by `repo_read`.
- Any code that reads and then writes a repository's connections, visibility or issue links takes
  `lockWorkspaceRepositories` (`repo-lock.ts`) first, before installation, connection or issue locks.
- Feedback on GitHub (App filing, its settings, connection edits and disconnects) takes
  `lockFeedbackGithubProject` (`feedback-lock.ts`) first, before `lockWorkspaceRepositories`.

### Inbox conversations: one or many

- Change a conversation only through `updateConversation` (`server/utils/conversation-update.ts`) and its tags through
  `changeConversationTag` (`conversation-tags.ts`): they hold the locks, activity messages, SLA, automation and realtime.
  The single routes and `POST /api/support/conversations/bulk` (`conversation-bulk.ts`, #44) both use them.
- A field that can be changed in bulk also needs its Undo in `supportBulkUndo` (`lib/support-bulk.ts`): the previous
  value plus `expect`, so Undo skips a conversation that changed since. The selection lives in `pages/inbox/index.vue`
  and ends when the inbox, view or a filter changes (`listScope`); the actions are in `SupportBulkBar`.
- What the list shows (view plus filters) is one value, `SupportViewFilters` (`lib/support-saved-views.ts`): the page
  changes it only through `setListFilters`, keeps it in the address, and saved views (#43, `support_saved_view`,
  `server/utils/support-saved-views.ts`) store it per inbox, private or shared. A new list filter goes in there, in
  `conversationListFilterShape` / `conversationListConditions`, `savedViewInputSchema` and `filterFields` of
  `SupportConversationList`. Search is never part of a view.
- Macros (#41, `support_macro`, `server/utils/support-macros.ts`, `lib/support-macros.ts`, Inbox settings → Macros) run
  through the bulk route (`macroId`), as one `updateConversation` with `macro` and `tags`: one activity message for
  everything. Its reply goes into the editor on one conversation (`macroId` on the messages route) and needs
  `sendReply` in bulk (confirmed in `SupportMacroSendDialog`). With a held reply the changes wait in its hold and are
  made by `applyAfterRelease` (`support-reply-hold.ts`); `POST …/bulk/undo-replies` takes several replies back.

### Orders: parcels and the orders email address

Details and the provider choice: `docs/orders-tracking.md`.

- Mark ordered creates one `order_purchase` per store (`purchasesForItems`, `server/services/orders/shipments.ts`);
  parcels are `order_shipment` rows with our own statuses (`lib/order-tracking.ts`). Access to an order is access to any
  project of its items (`requirePurchase`).
- An item becomes received only when every parcel that has it is delivered (`receiveArrived`, under the order's lock).
- Live status comes from the job `orders:tracking` (`tracking.ts`, provider calls only in `track17.ts`, env
  `TRACK17_API_KEY`). Registering a number uses quota; never register one that is not new. No key: links only.
- A mail address with the behaviour `orders` is read by `fileOrderMail` (`server/services/orders/mail.ts`) in the filing
  transaction: it only adds parcels to one clearly matching order and resolves the conversation. Its conversations are
  `mail`. Never let an email mark anything received.

### AI visibility prompts, tags and filters (#59)

- Tags are a `text[]` on `ai_visibility_prompt`, the same ignoring case (`lib/visibility-prompts.ts`); there is no tag
  table. Write them under `withPromptCapLock`, in the spelling the site already uses (`siteTagSpelling`, `prompt-tags.ts`).
- Results come only from `loadVisibilityResults` (`server/services/marketing/visibility/results.ts`): the latest finished
  run, or all finished runs between `from` and `to` (newest 60). A new view of the answers takes the same filters
  (`visibilityFilterSchema`). The page keeps them in the address (`lib/visibility-filters.ts`).
- Sources (#60, `sources.ts`, `GET …/visibility/sources`): read a citation only through `citedSource` (`citations.ts`),
  because Gemini hides every link behind a Google redirect. Site types are the static lists in `source-types.ts` (raise
  `SOURCE_TYPES_VERSION` with them). `?item=` on the launch kit and `?source=` on Mentions are its deep links.
- Never send tags to a provider: suggested tags are matched to existing ones on our side.
- Trends and the competitor benchmark (#62, `trends.ts`, sums in `trend-math.ts`, `GET …/visibility/trends` and
  `…/benchmark`) group the stored answers per run in SQL; there is no rollup table (measured with 5,000 sites). A figure
  nobody measured is null and shown as a gap, never 0: answers from before `sentiment_score`, weeks without a run, and
  runs from before a competitor was added.
- `sentiment_score` (0 to 100) and `framing_quote` come from the extraction call. The quote is stored only when it is in
  the answer and names the brand (`framingQuote` in `analysis.ts`). What that call sends besides the answer goes into
  `estimateVisibilityReservation`.

### AI visibility prompts from Search Console (#63)

- "From Google searches" on the prompts: rules in `search-prompts.ts` (pure, English and Norwegian; a new pattern is an
  entry in `RULES`), loading in `search-suggestions.ts`. The rules need no AI key. Queries naming the brand are left out:
  a prompt with the brand in it would always count as a mention.
- An accepted prompt has `source: 'gsc'` and `source_query`; its impressions are read from the latest `gsc_query_stat`.
  `deleteGscMetrics` clears `source_query` with the other search data.
- "Improve wording with AI" runs only on a click, sends the suggested search terms and never their figures, and shares
  `requireSuggestionLimit` with Suggest prompts. Never log queries.

### Marketing recommendations (#61)

"What to do next" per site: `server/services/marketing/recommendations/`, table `marketing_recommendation`.

- A new recommendation is a rule in `RECOMMENDATION_RULES` (`rules.ts`): pure, no LLM, one stable `key` per problem.
  Its data comes from `inputs.ts`; an input that is null means "not measured", never "solved".
- Rows are written only by `syncRecommendations` (on read and before the Monday digest) and `decideRecommendation`;
  when closed ones return is decided in `plan.ts` (`weight`, `subjects`, `settleDays`).
- AI wording (`marketing_site.ai_recommendations`, off by default) only changes `ai_evidence`, never what is shown or
  its order. It may call the LLM only when that switch is turned on and in the Monday digest.

### Marketing exports and reports (#64)

- CSV files are entries of `EXPORTS` (`server/services/marketing/exports/datasets.ts`), served by one route,
  `GET …/exports/[dataset]`. Write CSV only through `server/utils/csv.ts`: it streams, and stops cells from running as
  formulas. A file has what its page shows for the same filters, never keys, tokens or people of the workspace.
- Reports (`server/services/marketing/reports/`): `content.ts` is one report for the weekly or monthly email and the
  page behind a share link (`/marketing-report/<token>`). Outsiders read both, so nothing in it may name a person or an
  address or link into the dashboard. `period.ts` decides what is due; `send.ts` (job `marketing:reports`) claims
  `digest:report:*` in `marketing_usage`, so a period is sent at most once.
- Share and unsubscribe tokens are signed ids (`tokens.ts`), never stored; deleting the link's row revokes it. An
  unsubscribed person of the project keeps their recipient row (only they can turn it on again); an outside address also
  goes on the workspace's suppression list.

### Status monitors

The Status tool (`statusEnabled`, dashboard `/dashboard/status`) checks sites, mail servers, provider status pages,
certificates, domains, heartbeats and the project's own outgoing Inbox mail. Details: `docs/status-monitors.md`.

- Code: `server/services/status/` (`config.ts` types and validation, `checks.ts` + `net.ts` the checks, `evaluate.ts`
  and `state.ts` pure verdicts and the up/down state machine, `runner.ts` the `status:checks` tick, `alerts.ts`).
  Tables in `server/database/schema/status.ts`. Client constants mirror `config.ts` in `lib/status-monitors.ts`.
- Monitor targets are user input: connect only through `net.ts` (`resolveTarget` / `safeHttpRequest`), which refuses
  private addresses unless `STATUS_MONITOR_ALLOW_PRIVATE=true` and pins the socket to the checked address.
- Alerts: Discord `monitor_down` (with a reminder every 30 min until acknowledged) and `monitor_up`; email once on
  down and once on recovery to `status_alert_subscriber` members who can still open the project.
- Public status page (`/<project>/status`, #225): monitors with `public_visible` under their `public_name`, set in Status
  settings → Status page. Only `public-page.ts` reads monitors for visitors; never select a name, target, config or
  cause there. Call `clearPublicStatusCache(projectId)` after changing a monitor. Status is not a `publicSite` module (it
  publishes nothing by itself); use `canHavePublicSite` where a project's visibility is offered.
- The status page can have its own domain (#324, `server/services/domains/status-domain.ts`): a `domain` row of kind
  `status_page`, never in `project.customDomain` or `settings`. On that host `event.context.publicStatusDomain` /
  `useState('publicStatusDomain')` is true and only the status page is served, at `/`. Link to the page with
  `buildPublicStatusUrl` (`urls.status` in the public-site renderers), never `<board>/status`.
- New monitor type: add it to `MONITOR_TYPES` and `monitorConfigSchemas` (`config.ts`), a case in `checks.ts`, the
  option and defaults in `lib/status-monitors.ts`, fields in `components/status/StatusMonitorDialog.vue` and the
  OpenAPI enum on the create route.

### Route Guard — `middleware/auth.global.ts`

Runs on the **client only** (`process.server` check skips SSR/build). Categorises routes:

| Category  | Routes                                                                                | Behaviour                                  |
| --------- | ------------------------------------------------------------------------------------- | ------------------------------------------ |
| Protected | `/dashboard`, `/settings`, `/workspace`, `/project`, `/reports`, `/feedback`, `/help` | Redirect to `/login` if no session         |
| Auth      | `/login`, `/signup`, `/auth`                                                          | Redirect to `/dashboard` if session exists |
| Public    | everything else                                                                       | No redirect                                |

---

## Database Layer

### ORM Setup — `server/database/drizzle.ts`

Uses `drizzle-orm/node-postgres` with a raw `pg` `Client`. Connection parameters read from `PG*` env vars with dev defaults. The exported `db` instance is used everywhere in server code.

### Schema — `server/database/schema/auth.ts`

Ten tables, all defined with `pgTable` from `drizzle-orm/pg-core`:

| Table                        | Key Columns                                                           | Notes                                           |
| ---------------------------- | --------------------------------------------------------------------- | ----------------------------------------------- |
| `user`                       | id, name, email (unique), emailVerified, twoFactorEnabled             | Core identity                                   |
| `session`                    | id, token (unique), userId (FK→user), expiresAt, activeOrganizationId | Auth sessions                                   |
| `account`                    | id, accountId, providerId, userId (FK→user), password                 | Stores credential per provider                  |
| `verification`               | id, identifier, value, expiresAt                                      | Email verification & password reset tokens      |
| `organization`               | id, name, slug (unique), logo                                         | Multi-tenant orgs                               |
| `member`                     | id, organizationId (FK→organization), userId (FK→user), role          | Org membership                                  |
| `invitation`                 | id, organizationId, email, role, status, inviterId, expiresAt         | Pending invites                                 |
| `twoFactor`                  | id, userId (FK→user), secret, backupCodes                             | TOTP 2FA                                        |
| `organization_signup_domain` | id, organizationId (FK→organization), domain (unique), createdBy      | Email domain a workspace claims for self-signup |
| `organization_signup_block`  | id, organizationId, userId (unique together), createdBy               | Removed member may not rejoin by domain         |

App feedback keys (`project_api_key`: project + product scoped, SHA-256 hash only stored) live in `server/database/schema/feedback.ts`, not `auth.ts`.

Self-signup by email domain: `organization_signup_domain` (one claimed domain per row, globally unique, `createdBy` audit only) and `organization_signup_block` (workspace + user: set when another member removes someone, not on leaving; cleared when an invitation is accepted (same transaction) or by `afterAddMember` through `clearSignupBlock`, only while that exact member row still exists, never by a stale one). Both in `schema/auth.ts`; rules in `server/services/organization-signup-domain-rules.ts`, logic in `organization-signup-domains.ts` and `organization-membership.ts`. Invitations are accepted only through `POST /api/invitations/[id]/accept` (`acceptOrganizationInvitation`), which takes the workspace row lock and then a per-user advisory lock, like the domain join. Domain join and invitation acceptance run one after the other per user under these locks and refuse a user who is already in a workspace; this is not a global one-workspace rule (users can still create additional workspaces). Better-Auth's own accept route is refused by `beforeAcceptInvitation`. UI: `WorkspaceSignupDomains` (Workspace settings → Members), `/onboarding`.

### Migration Workflow

1. Edit `server/database/schema/auth.ts`
2. Run `yarn db:generate` — creates a new SQL file in `server/database/migrations/`
3. Review the generated SQL
4. Run `yarn db:migrate` to apply

Never edit migration files manually. Never use `db:push` in production.

Parallel branches all take the next free number, so migrations collide (see rule 18). CI's Lint job runs
`yarn db:check-migrations` (`scripts/check-migrations.mjs`), which fails when the branch's journal does not start with
main's, a new migration's `when` is not later than main's last one (Drizzle would skip it on production) or its snapshot
does not follow main's last snapshot.

---

## Email System

### Architecture

```
lib/email.ts
  ├── sendEmail()           ← detects server vs client
  │     ├── Server:  useNodeMailer().sendMail()     (direct nodemailer)
  │     │            or the dedicated SYSTEM_SMTP_* transport (lib/mail-transport.ts)
  │     └── Client:  throws (mail is server-only; there is no send endpoint)
  ├── sendEmailVerificationEmail()  ← wraps sendEmail with verification template
  └── sendPasswordResetEmail()      ← wraps sendEmail with reset template
```

Templates live in `lib/email-templates.ts`. Each template function returns `{ subject, html, text }`.

`sendEmail` defaults to the `system` channel, which uses `SYSTEM_SMTP_*` when `SYSTEM_SMTP_HOST` is set and the primary `SMTP_*` transport otherwise. Only the support outbox sends with `channel: 'support'`, which always uses `SMTP_*`. See `docs/deployment-mail.md`.

- Verification link expires in **24 hours**
- Password reset link expires in **1 hour**

### Adding a New Email Type

1. Add a template function to `lib/email-templates.ts` returning `{ subject, html, text }`
2. Add a wrapper in `lib/email.ts` that calls `sendEmail` with the template output
3. Call your wrapper wherever needed (server hooks or client code)

---

## Frontend Conventions

### Vue Component Style — OPTIONS API ONLY

The project **migrated away from Composition API**. All components must use the Options API.

```vue
<template>
  <!-- template first -->
</template>

<script>
export default {
  name: 'ComponentName',
  data() {
    return {
      /* reactive state */
    }
  },
  computed: {
    /* derived state */
  },
  methods: {
    /* actions */
  },
  async mounted() {
    /* lifecycle */
  },
}
</script>
```

**Do not use `<script setup>`, `ref()`, `reactive()`, `computed()` from `vue`, or any Composition API patterns.**

### Auto-Imports

Nuxt auto-imports components from `components/` and `components/ui/`. You do **not** need to manually import:

- Any shadcn-vue UI component (`Button`, `Input`, `Card`, `Skeleton`, `Avatar`, etc.)
- Any component inside `components/` (e.g. `AppSidebar`, `SettingsProfile`)
- Nuxt built-ins (`NuxtLink`, `navigateTo`)

Only import explicitly when using external libraries (e.g. `authClient` from `~/lib/auth-client`).

### Icons

Always use the Nuxt Icon component with Lucide:

```vue
<Icon name="lucide:icon-name" class="h-4 w-4" />
```

### Loading & Error States

- Use `<Skeleton>` components for loading (never fallback/placeholder data)
- Error states must include a retry mechanism
- Pattern: `v-if="isLoading"` → skeleton, `v-else-if="error"` → error with retry, `v-else` → content

### Client Detection

Use `import.meta.client` (not the deprecated `process.client`):

```js
if (import.meta.client) {
  /* browser-only code */
}
if (import.meta.server) {
  /* server-only code */
}
```

### Component Library & Design Rules

`docs/ui.md` is the UI reference (live gallery at `/dev/ui` in `yarn dev`). In short: compact (32px controls), flat
(borders, no in-page shadows or hover lift), slate neutrals with a calm blue primary, Geist. **Never nest cards**:
settings and forms use `SettingsSection` (one panel per section) with `SettingsRow` rows divided by hairlines.
Status colours use `Badge` variants (`success`, `warning`, `info`, `danger`, `muted`), not raw palette classes.

### Tailwind & Theming

- CSS variables for all theme colours are in `assets/css/main.css` using Oklch
- Dark mode is handled automatically by `@nuxtjs/color-mode` + shadcn CSS variables
- Use the `cn()` utility (`lib/utils.ts`) to merge Tailwind classes conditionally

---

## Server API Conventions

### File-Based Routing

Nuxt maps files under `server/api/` directly to routes. Method-specific files use suffixes:

| File                             | Route               | Method                      |
| -------------------------------- | ------------------- | --------------------------- |
| `server/api/auth/[...all].ts`    | `/api/auth/*`       | All (Better-Auth catch-all) |
| `server/api/user/profile.put.ts` | `/api/user/profile` | PUT                         |

### Protected Route Template

```typescript
import { db } from '~/server/database/drizzle'
import { user } from '~/server/database/schema/auth'
import { eq } from 'drizzle-orm'
import { requireAuth } from '~/server/utils/auth-middleware'

export default defineEventHandler(async (event) => {
  // 1. Authenticate: session cookie or personal API key (Bearer vfy_usr_...), 401 otherwise.
  //    Use requireAuthWithResolvedProject / requireAuthWithOrganization (server/utils/project-context.ts)
  //    when the route works in the active project/workspace, and requireInteractiveSession for
  //    actions API keys must not perform (403 for keys).
  const session = await requireAuth(event)

  // 2. Read & validate input
  const body = await readBody(event)

  // 3. Query / mutate with Drizzle
  const result = await db.select().from(user).where(eq(user.id, session.user.id))

  // 4. Return structured response
  return { success: true, data: result }
})
```

### Error Handling

Always use `createError()` — never throw a plain `Error`:

```typescript
throw createError({ statusCode: 400, statusMessage: 'Validation failed' })
throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })
throw createError({ statusCode: 500, statusMessage: 'Internal server error' })
```

---

## Authorization Patterns

### Multi-Tenant Data Isolation

The hierarchy is **Organization (UI: "workspace") → Project → Product**. There are no teams.

- A **project** is a brand (e.g. _Dotmatrixlabs_). It owns the domain, appearance, statuses, categories, GitHub,
  Marketing, the Inbox (formerly Support; all `support_*` tables carry `projectId`) and its people.
- A **product** (e.g. _dot x_, _Decker_) lives in a project. Each product has its own feedback board with its own
  public/private flag (`feedback.productId` is required); roadmap and changelog are project-wide and filter/tag by
  product. A project always has ≥ 1 product; with exactly one, the UI hides the product layer.
- Tools are switched per project only, in `project.settings` (`feedbackEnabled`, `roadmapEnabled`,
  `changelogEnabled`, `supportEnabled`, `marketingEnabled`, `statusEnabled`, `newsletterEnabled`, `tasksEnabled`; see
  `lib/modules.ts`).
- New projects start with no tools: the New project dialog and onboarding ask which tools to switch on
  (`ProjectToolSetup`), and `POST /api/projects` stores every switch (`tools` on, the rest off,
  `projectModulesFromTools`). A module's `default` only fills unset keys of older projects (Feedback stays on for them).
  Feedback, Roadmap and Changelog are the public-site tools (`publicSite`, `hasPublicSiteTool`): the visibility question
  (`ProjectVisibilityChoice`) appears only with one of them, and a project without one starts private.
- Switch tools with `PATCH /api/projects/[slug]/tools` (`server/services/project-tools.ts`): it merges under a row lock,
  so the Tools tab and agents (MCP `list_project_tools` / `set_project_tools`) never undo each other. `PUT
/api/projects/[slug]` keeps any tool switch its `settings` leaves out.
- UI and endpoints that belong to a tool follow its switch: hide them (or say the tool is off) for projects where it is
  off, including public pages (`requirePublicFeedbackBoard`; the public site opens on the first tool that is on).
- Each tool with settings has exactly one settings page, `<tool route>/settings` (`settingsUrl` in `lib/modules.ts`):
  `/feedback/settings`, `/inbox/settings`, `/marketing/settings`, `/dashboard/status/settings`, `/newsletter/settings`.
  It uses `SettingsTabs` and is linked from Project settings → Tools, from the tool's sidebar group when it has one
  (Inbox, Marketing, Newsletter) and otherwise from a gear in the tool page's header (Feedback, Status). Every setting
  on these pages has a documented API operation that works with personal keys (`tests/tool-settings.test.ts`).
- Project server keys (`vfy_srv_`, `project_api_key.kind = 'server'`) belong to the project, not to a tool: they are
  managed in Project settings → API keys in the UI (`ProjectSettingsApiKeys`, project admins), and through
  `/api/projects/[slug]/api-keys` with a personal key. Tools that take one (Inbox
  website forms, Newsletter) show `ProjectServerKeyNotice` instead of their own key list. Feedback app keys
  (`vfy_pub_`, product-scoped, not secret) stay in Feedback settings → App keys.
- The Support tool is called **Inbox** in the UI (dashboard routes `/inbox`, `/inbox/contacts`, `/inbox/settings` with one
  tab per section, `?tab=`; old `#section` links still work). Internal
  names stay `support`: the `supportEnabled` key, `/api/support/*`, `support_*` tables, `server/utils/support-*`. Each
  address has a behaviour, Mail or Helpdesk (SLAs, CSAT, auto-replies). Use "Inbox"/"Helpdesk" in user-facing text.
- Marketing provider keys, budgets/usage, email suppression and LLM data consent are organization-level.
- The dashboard works in the session's **active project** (`session.activeProjectId`): use
  `requireAuthWithResolvedProject(event)` or `requireAuthWithOrganization(event)` from `server/utils/project-context.ts`.

Full contract: `docs/plans/2026-10-23-projects-products/design.md`.

### Project Access Utilities (`server/utils/project-access.ts`)

Organization owners/admins administer every project. Other organization members can open a project when its
`accessMode` is `'workspace'` (the default) or when they have a `project_member` row (`'restricted'` projects).
A `project_member` row with role `admin` makes them a project admin.

| Function                                         | Purpose                                                   | Throws                                     |
| ------------------------------------------------ | --------------------------------------------------------- | ------------------------------------------ |
| `requireProjectAccess(projectId, userId)`        | Verify the user can open the project                      | 404 if project not found, 403 if no access |
| `requireProjectAdmin(projectId, userId)`         | Verify the user administers the project                   | 404 / 403                                  |
| `requireOrganizationAdmin(orgId, userId)`        | Verify organization owner/admin                           | 403                                        |
| `requireFeedbackAccess(feedbackId, userId)`      | Verify user has access to feedback's project              | 404 if not found, 403 if no access         |
| `requireProductInProject(projectId, productId?)` | Load a product of the project (default product if absent) | 404                                        |
| `requirePublicProject(projectId)`                | Verify project is public (for anonymous)                  | 404 if not found, 403 if not public        |
| `requirePublicProduct(project, productSlugOrId)` | Verify a product board is public                          | 404 for private products                   |
| `resolvePublicProject(orgSlug, projectSlug)`     | Resolve public project by slugs                           | 404 if not found, 403 if not public        |

### Endpoint Authorization Rules

| Endpoint                                                                                                            | Auth     | Access Rule                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/feedback`                                                                                                 | Optional | Project access per requested project; anonymous callers see only public products of public projects                                                                                                                    |
| `POST /api/feedback`                                                                                                | Optional | Authenticated: project access. Anonymous: public project and public product                                                                                                                                            |
| `GET /api/feedback/[id]`                                                                                            | Optional | Authenticated: project access. Anonymous: public project and public product                                                                                                                                            |
| `DELETE /api/feedback/[id]`                                                                                         | Required | Author OR anyone with access to the project                                                                                                                                                                            |
| `POST /api/feedback/[id]/vote`                                                                                      | Optional | Project and product must be public (voting is public-facing)                                                                                                                                                           |
| `GET /api/dashboard/overview`                                                                                       | Required | Overview for the scope (`requireScopedProjects`, `?projects=`); only tools on, inboxes you can work in                                                                                                                 |
| `POST /api/v1/feedback`                                                                                             | App key  | Creates feedback on the key's product (key is the authorization; bypasses public checks)                                                                                                                               |
| `/api/projects/[slug]/api-keys`                                                                                     | Required | Project admins: server keys (`?kind=server`, Project settings → API keys) and app keys (Feedback settings)                                                                                                             |
| `GET`/`PATCH /api/projects/[slug]/tools`                                                                            | Required | Members read the tools (on/off, `requires`, first step); project admins switch them (merge), keys too                                                                                                                  |
| `POST /api/v1/forms/[formSlug]/submissions`                                                                         | Srv key  | Website form submission (`vfy_srv_` key, `kind: 'server'`); filed through `server/utils/inbound-intake.ts`                                                                                                             |
| `POST /api/public/forms/[publicId]/submissions`                                                                     | Public   | Browser form submission: form's origin allowlist, honeypot, per-IP/per-form limits. See `docs/forms-api.md`                                                                                                            |
| `/api/support/projects/[projectId]/forms` (+ `/[formId]`)                                                           | Required | Project admins manage website forms (Inbox settings → Website forms)                                                                                                                                                   |
| `/api/support/views` (+ `/[id]`)                                                                                    | Required | Inbox access: own saved views and shared ones; changing: the owner, or inbox supervisors/admins when shared                                                                                                            |
| `POST /api/support/conversations/bulk`                                                                              | Required | One change (patch, add or remove a tag) on up to 100 conversations; each checked like its single route (inbox access), per-item results                                                                                |
| `/api/status/projects/[projectId]/monitors` (+ `/[monitorId]`, `/check`, `/heartbeat-token`)                        | Required | Members read (Status tool on); project admins create, edit, pause, check now. Incidents: members acknowledge                                                                                                           |
| `GET /api/marketing/projects/[projectId]/exports/[dataset]`                                                         | Required | Project members with Marketing on: CSV of `answers`, `weekly`, `sources`, `issues` or `mentions`, with the page's filters; 30/min                                                                                      |
| `/api/marketing/projects/[projectId]/reports` (+ `/schedule`, `/recipients`, `/links`)                              | Required | Members see the schedule; project admins see and change recipients and share links                                                                                                                                     |
| `GET /api/public/marketing-reports/[token]`                                                                         | Token    | The shared report; 404 when revoked, expired or Marketing is off                                                                                                                                                       |
| `/api/marketing/reports/unsubscribe/[token]`                                                                        | Token    | Report email unsubscribe: page (GET, changes nothing) and RFC 8058 one-click (POST)                                                                                                                                    |
| `GET/PUT /api/status/projects/[projectId]/subscription`                                                             | Required | Members read and set their own alert emails; project admins also see every subscriber (Status settings)                                                                                                                |
| `/api/status/projects/[projectId]/domain` (+ `/verify`)                                                             | Required | Members read the status page's own domain; project admins connect, check and remove it                                                                                                                                 |
| `GET/POST/HEAD /api/public/heartbeat/[token]`                                                                       | Public   | Heartbeat ping for a heartbeat monitor; 30/min per URL, 300/min per client                                                                                                                                             |
| `/api/projects/[slug]/discord-webhooks` (+ `/[webhookId]`, `/[webhookId]/test`)                                     | Required | Project admins manage Discord webhooks (Project settings → Integrations). See `docs/discord.md`                                                                                                                        |
| `/api/workspace/github` (+ `/install`, `/installations/[installationId]`)                                           | Required | Workspace owners/admins; connecting and disconnecting need a browser session. Members: 403                                                                                                                             |
| `/api/tasks/projects/[projectId]/github/connections` (+ `/[id]`), `…/github/repositories`                           | Required | Members read connections; project admins list repositories (picker), connect, edit and disconnect                                                                                                                      |
| `/api/tasks/projects/[projectId]/github/connections/[connectionId]/labels`                                          | Required | Members: the repository's GitHub labels, their mapping and why some are reserved                                                                                                                                       |
| `…/connections/[connectionId]/label-mappings/[githubLabelId]` (PUT), `…/label-mappings/map-all` (POST)              | Required | Project admins map one GitHub label, or all by name                                                                                                                                                                    |
| `/api/tasks/projects/[projectId]/github/issues` (+ `/import`)                                                       | Required | Project members with Tasks on: list open issues of a connected repository and import picked ones (pick-and-import)                                                                                                     |
| `/api/projects/[slug]/feedback-github` (+ `/repositories`, `/connect`)                                              | Required | Members read the mode and repository; project admins change them and connect a repository (Tasks off allowed)                                                                                                          |
| `POST /api/feedback/[id]/github-issue`                                                                              | Required | Project access: file the post on the App (task + issue needs Tasks on); one issue per post                                                                                                                             |
| `PUT`/`DELETE /api/feedback/[id]/github-issue`, `GET …/github-issues`                                               | Required | Project access: link the post to an existing issue of the feedback repository, unlink it, find issues                                                                                                                  |
| `GET /api/tasks/projects/[projectId]/github`                                                                        | Required | Project members: connected GitHub accounts of the workspace (Tasks settings status line)                                                                                                                               |
| `/api/github/app/*` (`setup`, `authorize`, `pending`, `confirm`, `webhook`)                                         | Mixed    | `setup`/`authorize`: signed install cookie and OAuth check; `pending`/`confirm`: browser session (`confirm` same-origin); `webhook`: public, HMAC-signed (`docs/github-app.md`)                                        |
| `POST /api/tasks/bulk`                                                                                              | Required | Update, delete or restore up to 100 tasks; each item checked like its single-task route (project access with Tasks on, or own personal task); per-item results                                                         |
| `POST /api/tasks/projects/[projectId]/[taskRef]/restore`                                                            | Required | Same as delete; tasks deleted in the last 24 hours (Undo)                                                                                                                                                              |
| `GET /api/tasks/projects/[projectId]/assignees`                                                                     | Required | Project members with Tasks on: people who can open the project (in any of the caller's workspaces)                                                                                                                     |
| `POST /api/tasks/projects/[projectId]/[taskRef]/images`, `GET /api/tasks/images/[imageId]`                          | Required | Upload: anyone who can open the task (raw image body, 10 MB, 30/min per user). Read: whoever can open the task now (else 404)                                                                                          |
| `/api/tasks/library` (+ `/blueprints`, `/kits`, `/starter-kit`)                                                     | Required | Any workspace member reads and edits the task library (Stage 12F); deleting a blueprint or kit: its creator or owners/admins                                                                                           |
| `/api/tasks/projects/[projectId]/from-library`, `…/[taskRef]/save-to-library`                                       | Required | Project access with Tasks on: add tasks from the library (variables, kit order) and save a task as a blueprint (personal tasks too)                                                                                    |
| `/api/tasks/projects/[projectId]/epics/[epicRef]/comments` (+ `/[commentId]`), `…/activity`, `…/images`             | Required | Project members with Tasks on: read and add comments, edit and delete their own (project admins delete any), read activity, upload description images                                                                  |
| `POST /api/tasks/title-suggestion`                                                                                  | Required | Project access with Tasks on (`projectId`), else a workspace member; 20/min per user; uses the workspace AI key and budget                                                                                             |
| `GET /api/tasks/list`, `GET /api/tasks/counts`                                                                      | Required | Active workspace: tasks of projects the caller can open with Tasks on (No project included) plus their own personal tasks                                                                                              |
| `/api/tasks/views/builtin` (+ `/[key]`)                                                                             | Required | Anyone in the workspace adjusts My tasks / All tasks for themselves (`target: me`, the default); the workspace default (`target: workspace`) is owners/admins only                                                     |
| `GET`/`POST /api/tasks/workspace-project`                                                                           | Required | Any workspace member: the workspace's No project (POST creates it on first use)                                                                                                                                        |
| `POST /api/orgs/[slug]/invitations` (+ `DELETE /[invitationId]`)                                                    | Required | Owners/admins invite and revoke, keys too; only owners invite or revoke an `owner`                                                                                                                                     |
| `POST /api/invitations/[id]/accept`                                                                                 | Required | Browser session only; the invited address, in no workspace, with a free seat (Better-Auth's accept is refused)                                                                                                         |
| `PATCH`/`DELETE /api/orgs/[slug]/members/[memberId]`                                                                | Required | Owners change anyone; admins plain members only; never the last owner (`organization-membership.ts`)                                                                                                                   |
| `/api/orgs/[slug]/signup-domains` (+ `/[domainId]`, `/settings`)                                                    | Required | Owners/admins, keys too: claim, list, remove email domains; `PUT /settings` `{ notifyAdmins }`. Public providers refused. POST also needs the caller's own verified email on that domain (else 403 `DOMAIN_NOT_YOURS`) |
| `GET /api/onboarding/joinable-workspace`                                                                            | Required | Browser session only; workspace claiming your email domain, or `workspace: null` (none claims it, in a workspace, removed from it); `requiresVerification` if unverified, `isFull` at the member cap                   |
| `POST /api/onboarding/join`                                                                                         | Required | Browser session only, verified email, not in any workspace yet; 50-member cap; refused after removal (`organization_signup_block`)                                                                                     |
| `POST /api/user/password`                                                                                           | Required | Browser session only, same origin, signed in within 24 h: set a first password (GitHub-only users, before Disconnect); 409 if one exists                                                                               |
| `POST /api/user/github-move`                                                                                        | Required | Browser session only, same origin: request moving a GitHub account here; the next Connect GitHub of this session (10 min) moves it                                                                                     |
| `/api/user/api-keys` (+ `/[keyId]`)                                                                                 | Required | Browser session only (`requireInteractiveSession`); 403 for personal keys. Max 25 active keys per user                                                                                                                 |
| `POST /api/device/code`, `POST /api/device/token`                                                                   | Public   | Device login start and poll; rate limited per IP; errors are RFC 8628 bodies                                                                                                                                           |
| `/api/device/requests/[userCode]` (+ `/approve`, `/deny`)                                                           | Required | Browser session only; approving mints a 90-day personal key                                                                                                                                                            |
| `/api/projects/[slug]/imports` (+ `/[runId]`, `/records`, `/preview`, `/commit`, `/cancel`)                         | Required | Project admins only (`requireProjectBySlug` with `admin: true`); work with keys. MCP tools `import_*` wrap them                                                                                                        |
| `GET /api/imports/schema`                                                                                           | Required | The `veerify-import/1` JSON Schema and example                                                                                                                                                                         |
| `POST /api/v1/newsletter/subscribers`                                                                               | Srv key  | Subscribe to lists of the key's project; pending unless attested on a list that allows it                                                                                                                              |
| `POST /api/public/newsletter/[publicId]/subscribe`                                                                  | Public   | Website signup: list's origin allowlist, honeypot, consent required, always double opt-in                                                                                                                              |
| `/api/public/o/[orgSlug]/[projectSlug]/newsletter` (+ `/subscribe`)                                                 | Public   | Public site signup box; lists with `showOnPublicSite` only                                                                                                                                                             |
| `/api/newsletter/confirm/[token]`, `/api/newsletter/u/[token]`                                                      | Token    | Confirm (POST) and unsubscribe (POST, RFC 8058 one-click) pages                                                                                                                                                        |
| `/api/projects/[slug]/newsletter/lists` (+ `/[listId]`)                                                             | Required | Members read; project admins create, edit and delete                                                                                                                                                                   |
| `/api/projects/[slug]/newsletter/subscribers` (+ `/[subscriberId]`)                                                 | Required | Members list and add (sends confirmation); export is browser session only; admins delete                                                                                                                               |
| `/oauth/register`, `/oauth/authorize`, `/oauth/token`, `/oauth/revoke`                                              | Public   | OAuth for MCP clients (PKCE, public clients); consent at `/oauth/consent`                                                                                                                                              |
| `/api/oauth/requests/[id]` (+ `/approve`, `/deny`)                                                                  | Required | Browser session only, same origin: the consent screen                                                                                                                                                                  |
| `/api/user/connected-apps` (+ `/[grantId]`)                                                                         | Required | Browser session only: list and disconnect OAuth connections                                                                                                                                                            |
| `/api/orgs/[slug]/agent-webhook` (+ `/test`)                                                                        | Required | Owners/admins, keys too: the workspace's agent handoff webhook                                                                                                                                                         |
| `/api/orgs/[slug]/connected-apps-policy`                                                                            | Required | Owners/admins, keys too: whether connected apps may send Inbox replies (workspace and per project)                                                                                                                     |
| `POST`/`DELETE /api/push/devices`                                                                                   | Required | Browser session only; the Android app registers its FCM token (409 when FCM is off) or removes it                                                                                                                      |
| `GET /api/push/config`, `POST /api/push/test`                                                                       | Required | Config works with keys; the test push is browser session only (`endpoint` or `deviceToken`)                                                                                                                            |
| `POST /api/user/app-sign-in`                                                                                        | Required | Browser session only, same origin: a one-use code that hands this sign-in to the Android app                                                                                                                           |
| `POST /api/auth/native-app/sign-in`                                                                                 | Code     | The app trades the code and its PKCE verifier for its own session; 10 per minute per IP                                                                                                                                |
| `GET /.well-known/assetlinks.json`                                                                                  | Public   | Android App Links from `ANDROID_APP_LINKS`; 404 when unset                                                                                                                                                             |
| `POST /mcp`                                                                                                         | User key | Personal key principals (full tools) or OAuth access tokens (connection tools only); cookie-only gets 401                                                                                                              |
| Endpoint                                                                                                            | Auth     | Access Rule                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/feedback`                                                                                                 | Optional | Project access per requested project; anonymous callers see only public products of public projects                                                                                                                    |
| `POST /api/feedback`                                                                                                | Optional | Authenticated: project access. Anonymous: public project and public product                                                                                                                                            |
| `GET /api/feedback/[id]`                                                                                            | Optional | Authenticated: project access. Anonymous: public project and public product                                                                                                                                            |
| `DELETE /api/feedback/[id]`                                                                                         | Required | Author OR anyone with access to the project                                                                                                                                                                            |
| `POST /api/feedback/[id]/vote`                                                                                      | Optional | Project and product must be public (voting is public-facing)                                                                                                                                                           |
| `GET /api/dashboard/overview`                                                                                       | Required | Overview for the scope (`requireScopedProjects`, `?projects=`); only tools on, inboxes you can work in                                                                                                                 |
| `POST /api/v1/feedback`                                                                                             | App key  | Creates feedback on the key's product (key is the authorization; bypasses public checks)                                                                                                                               |
| `/api/projects/[slug]/api-keys`                                                                                     | Required | Project admins: server keys (`?kind=server`, Project settings → API keys) and app keys (Feedback settings)                                                                                                             |
| `GET`/`PATCH /api/projects/[slug]/tools`                                                                            | Required | Members read the tools (on/off, `requires`, first step); project admins switch them (merge), keys too                                                                                                                  |
| `POST /api/v1/forms/[formSlug]/submissions`                                                                         | Srv key  | Website form submission (`vfy_srv_` key, `kind: 'server'`); filed through `server/utils/inbound-intake.ts`                                                                                                             |
| `POST /api/public/forms/[publicId]/submissions`                                                                     | Public   | Browser form submission: form's origin allowlist, honeypot, per-IP/per-form limits. See `docs/forms-api.md`                                                                                                            |
| `/api/support/projects/[projectId]/forms` (+ `/[formId]`)                                                           | Required | Project admins manage website forms (Inbox settings → Website forms)                                                                                                                                                   |
| `/api/status/projects/[projectId]/monitors` (+ `/[monitorId]`, `/check`, `/heartbeat-token`)                        | Required | Members read (Status tool on); project admins create, edit, pause, check now. Incidents: members acknowledge                                                                                                           |
| `GET/PUT /api/status/projects/[projectId]/subscription`                                                             | Required | Members read and set their own alert emails; project admins also see every subscriber (Status settings)                                                                                                                |
| `/api/status/projects/[projectId]/domain` (+ `/verify`)                                                             | Required | Members read the status page's own domain; project admins connect, check and remove it                                                                                                                                 |
| `GET/POST/HEAD /api/public/heartbeat/[token]`                                                                       | Public   | Heartbeat ping for a heartbeat monitor; 30/min per URL, 300/min per client                                                                                                                                             |
| `/api/projects/[slug]/discord-webhooks` (+ `/[webhookId]`, `/[webhookId]/test`)                                     | Required | Project admins manage Discord webhooks (Project settings → Integrations). See `docs/discord.md`                                                                                                                        |
| `/api/workspace/github` (+ `/install`, `/installations/[installationId]`)                                           | Required | Workspace owners/admins; connecting and disconnecting need a browser session. Members: 403                                                                                                                             |
| `/api/tasks/projects/[projectId]/github/connections` (+ `/[id]`), `…/github/repositories`                           | Required | Members read connections; project admins list repositories (picker), connect, edit and disconnect                                                                                                                      |
| `/api/tasks/projects/[projectId]/github/connections/[connectionId]/labels`                                          | Required | Members: the repository's GitHub labels, their mapping and why some are reserved                                                                                                                                       |
| `…/connections/[connectionId]/label-mappings/[githubLabelId]` (PUT), `…/label-mappings/map-all` (POST)              | Required | Project admins map one GitHub label, or all by name                                                                                                                                                                    |
| `/api/tasks/projects/[projectId]/github/issues` (+ `/import`)                                                       | Required | Project members with Tasks on: list open issues of a connected repository and import picked ones (pick-and-import)                                                                                                     |
| `/api/projects/[slug]/feedback-github` (+ `/repositories`, `/connect`)                                              | Required | Members read the mode and repository; project admins change them and connect a repository (Tasks off allowed)                                                                                                          |
| `POST /api/feedback/[id]/github-issue`                                                                              | Required | Project access: file the post on the App (task + issue needs Tasks on); one issue per post                                                                                                                             |
| `PUT`/`DELETE /api/feedback/[id]/github-issue`, `GET …/github-issues`                                               | Required | Project access: link the post to an existing issue of the feedback repository, unlink it, find issues                                                                                                                  |
| `GET /api/tasks/projects/[projectId]/github`                                                                        | Required | Project members: connected GitHub accounts of the workspace (Tasks settings status line)                                                                                                                               |
| `/api/github/app/*` (`setup`, `authorize`, `pending`, `confirm`, `webhook`)                                         | Mixed    | `setup`/`authorize`: signed install cookie and OAuth check; `pending`/`confirm`: browser session (`confirm` same-origin); `webhook`: public, HMAC-signed (`docs/github-app.md`)                                        |
| `POST /api/tasks/bulk`                                                                                              | Required | Update, delete or restore up to 100 tasks; each item checked like its single-task route (project access with Tasks on, or own personal task); per-item results                                                         |
| `POST /api/tasks/projects/[projectId]/[taskRef]/restore`                                                            | Required | Same as delete; tasks deleted in the last 24 hours (Undo)                                                                                                                                                              |
| `GET /api/tasks/projects/[projectId]/assignees`                                                                     | Required | Project members with Tasks on: people who can open the project (in any of the caller's workspaces)                                                                                                                     |
| `POST /api/tasks/projects/[projectId]/[taskRef]/images`, `GET /api/tasks/images/[imageId]`                          | Required | Upload: anyone who can open the task (raw image body, 10 MB, 30/min per user). Read: whoever can open the task now (else 404)                                                                                          |
| `/api/tasks/projects/[projectId]/plan`, `…/plan-proposals` (+ `/generate`, `/[id]`, `/[id]/apply`, `/[id]/dismiss`) | Required | Project members with Tasks on: read the plan, propose (30/min), Plan with AI (5 per 10 min, workspace AI key), apply, dismiss                                                                                          |
| `POST /api/tasks/title-suggestion`                                                                                  | Required | Project access with Tasks on (`projectId`), else a workspace member; 20/min per user; uses the workspace AI key and budget                                                                                             |
| `GET /api/tasks/list`, `GET /api/tasks/counts`                                                                      | Required | Active workspace: tasks of projects the caller can open with Tasks on (No project included) plus their own personal tasks                                                                                              |
| `/api/tasks/views/builtin` (+ `/[key]`)                                                                             | Required | Anyone in the workspace adjusts My tasks / All tasks for themselves (`target: me`, the default); the workspace default (`target: workspace`) is owners/admins only                                                     |
| `GET`/`POST /api/tasks/workspace-project`                                                                           | Required | Any workspace member: the workspace's No project (POST creates it on first use)                                                                                                                                        |
| `POST /api/orgs/[slug]/invitations` (+ `DELETE /[invitationId]`)                                                    | Required | Owners/admins invite and revoke, keys too; only owners invite or revoke an `owner`                                                                                                                                     |
| `POST /api/invitations/[id]/accept`                                                                                 | Required | Browser session only; the invited address, in no workspace, with a free seat (Better-Auth's accept is refused)                                                                                                         |
| `PATCH`/`DELETE /api/orgs/[slug]/members/[memberId]`                                                                | Required | Owners change anyone; admins plain members only; never the last owner (`organization-membership.ts`)                                                                                                                   |
| `/api/orgs/[slug]/signup-domains` (+ `/[domainId]`, `/settings`)                                                    | Required | Owners/admins, keys too: claim, list, remove email domains; `PUT /settings` `{ notifyAdmins }`. Public providers refused. POST also needs the caller's own verified email on that domain (else 403 `DOMAIN_NOT_YOURS`) |
| `GET /api/onboarding/joinable-workspace`                                                                            | Required | Browser session only; workspace claiming your email domain, or `workspace: null` (none claims it, in a workspace, removed from it); `requiresVerification` if unverified, `isFull` at the member cap                   |
| `POST /api/onboarding/join`                                                                                         | Required | Browser session only, verified email, not in any workspace yet; 50-member cap; refused after removal (`organization_signup_block`)                                                                                     |
| `POST /api/user/password`                                                                                           | Required | Browser session only, same origin, signed in within 24 h: set a first password (GitHub-only users, before Disconnect); 409 if one exists                                                                               |
| `POST /api/user/github-move`                                                                                        | Required | Browser session only, same origin: request moving a GitHub account here; the next Connect GitHub of this session (10 min) moves it                                                                                     |
| `/api/user/api-keys` (+ `/[keyId]`)                                                                                 | Required | Browser session only (`requireInteractiveSession`); 403 for personal keys. Max 25 active keys per user                                                                                                                 |
| `POST /api/device/code`, `POST /api/device/token`                                                                   | Public   | Device login start and poll; rate limited per IP; errors are RFC 8628 bodies                                                                                                                                           |
| `/api/device/requests/[userCode]` (+ `/approve`, `/deny`)                                                           | Required | Browser session only; approving mints a 90-day personal key                                                                                                                                                            |
| `/api/projects/[slug]/imports` (+ `/[runId]`, `/records`, `/preview`, `/commit`, `/cancel`)                         | Required | Project admins only (`requireProjectBySlug` with `admin: true`); work with keys. MCP tools `import_*` wrap them                                                                                                        |
| `GET /api/imports/schema`                                                                                           | Required | The `veerify-import/1` JSON Schema and example                                                                                                                                                                         |
| `POST /api/v1/newsletter/subscribers`                                                                               | Srv key  | Subscribe to lists of the key's project; pending unless attested on a list that allows it                                                                                                                              |
| `POST /api/public/newsletter/[publicId]/subscribe`                                                                  | Public   | Website signup: list's origin allowlist, honeypot, consent required, always double opt-in                                                                                                                              |
| `/api/public/o/[orgSlug]/[projectSlug]/newsletter` (+ `/subscribe`)                                                 | Public   | Public site signup box; lists with `showOnPublicSite` only                                                                                                                                                             |
| `/api/newsletter/confirm/[token]`, `/api/newsletter/u/[token]`                                                      | Token    | Confirm (POST) and unsubscribe (POST, RFC 8058 one-click) pages                                                                                                                                                        |
| `/api/projects/[slug]/newsletter/lists` (+ `/[listId]`)                                                             | Required | Members read; project admins create, edit and delete                                                                                                                                                                   |
| `/api/projects/[slug]/newsletter/subscribers` (+ `/[subscriberId]`)                                                 | Required | Members list and add (sends confirmation); export is browser session only; admins delete                                                                                                                               |
| `/oauth/register`, `/oauth/authorize`, `/oauth/token`, `/oauth/revoke`                                              | Public   | OAuth for MCP clients (PKCE, public clients); consent at `/oauth/consent`                                                                                                                                              |
| `/api/oauth/requests/[id]` (+ `/approve`, `/deny`)                                                                  | Required | Browser session only, same origin: the consent screen                                                                                                                                                                  |
| `/api/user/connected-apps` (+ `/[grantId]`)                                                                         | Required | Browser session only: list and disconnect OAuth connections                                                                                                                                                            |
| `/api/orgs/[slug]/agent-webhook` (+ `/test`)                                                                        | Required | Owners/admins, keys too: the workspace's agent handoff webhook                                                                                                                                                         |
| `/api/orgs/[slug]/connected-apps-policy`                                                                            | Required | Owners/admins, keys too: whether connected apps may send Inbox replies (workspace and per project)                                                                                                                     |
| `POST /mcp`                                                                                                         | User key | Personal key principals (full tools) or OAuth access tokens (connection tools only); cookie-only gets 401                                                                                                              |

### Newsletter

Design and milestones: `docs/plans/2026-12-05-newsletter/design.md`. Schema in `server/database/schema/newsletter.ts`,
services in `server/services/newsletter/`. N1 (collect) is built: lists, subscribers, consent log, signup endpoints,
confirmation and preference links, erasure and retention. UI: `/newsletter` (subscribers), `/newsletter/lists` (lists;
Connect shows the browser snippet first, the server API as the advanced option) and `/newsletter/settings` (Signups:
every signup option per list; Privacy: the fixed consent and retention rules).

- Every signup goes through `subscribe()` (`server/services/newsletter/subscribe.ts`). Never insert subscriptions
  directly: it holds the suppression check, double opt-in, attestation and consent-event rules.
- New subscriptions are `pending` until confirmed by email. Only the server API may start them `confirmed`, with
  `consent.confirmed` on a list with `apiConsentAllowed`; never after an unsubscribe.
- Suppression reuses the workspace `marketing_email_suppression`; `eraseContact` deletes newsletter subscribers too.
- Consent events keep the wording shown; IPs are stored only as keyed hashes and never returned.
- Token links (`/api/newsletter/confirm/*`, `/api/newsletter/u/*`) change nothing on GET, and `call_api` refuses them.
- `subscribe()` and `eraseContact` both take `lockWorkspaceEmail` (advisory lock per workspace and address) before
  touching the suppression; anything else that erases or suppresses an address and races with signups must too.
- Anonymous sources (`form`, `public_site`) never change the profile of a subscriber who confirmed a list. Public
  entry points send `consentVersions` (409 `CONSENT_TEXT_CHANGED` when stale) and mail in the background.
- Each list is mailed at most once per 10 minutes. Each request gets its own confirmation token for the lists it
  asked for, so earlier links keep working. Every confirmation email links the preference page. Retention
  turns an abandoned re-signup after an unsubscribe back into `unsubscribed` instead of deleting the withdrawal.

### Imports

Services live in `server/services/imports/` (format, planner, committer, claim, tombstones, suppression). Commit
suppresses every side effect (no emails, notifications, realtime, GitHub or subscriptions). Re-import is a sync where
Veerify wins. Agent guide: `docs/mcp.md`.

- An import never matches users by email. Activity is attributed to a user only after that user verifies a matching
  email: claiming runs from Better-Auth's `afterEmailVerification`, `user.create.after` (user created verified) and
  `user.update.after` only while `/verify-email` or `/magic-link/verify` is handled (`lib/auth.ts`). Never claim from
  any other user update.
- Later imports for a person who has already been claimed are attributed to that user (`authorUserId` /
  `voterUserId` = `claimedByUserId` at insert). Newly imported people are not auto-claimed.
- Deleting imported feedback or comments writes an `import_tombstone` row; re-imports skip tombstoned records. Unvoting
  a claimed imported vote clears `voterUserId` and keeps the row.
- Transient database errors leave a run `committing` (resumed by `imports:advance`); deterministic errors fail it.

### Roles

- Organization: `owner`, `admin` (administer every project, workspace settings, API keys), `member`.
- Project (`project_member.role`): `admin` (tools, project settings, members) or `member` (use every tool).
- Inbox addresses keep their own roles (`agent`, `supervisor`, `admin`); project admins act as inbox admins.

---

## Page & Layout Conventions

### Layouts

- Dashboard pages get the `dashboard` layout from route meta, assigned by the `pages:extend` hook in
  `nuxt.config.ts` (`DASHBOARD_PAGE`). The layout then stays mounted across navigation, so the sidebar never reloads.
  **Never wrap a dashboard page in `<NuxtLayout>`.** A new top-level dashboard section needs its folder added to
  `DASHBOARD_PAGE`.
- Clean pages (auth, public token pages) wrap their content in `<NuxtLayout name="clean">` and use `AuthCard`.
- Dashboard pages render `PageContainer` (width `default` = `max-w-6xl`, `narrow` = `max-w-3xl` for detail and
  editor pages, `full` for boards) with a `PageHeader` first. The layout owns the gutters: no `p-6`.
- Full-bleed pages (the inbox) are listed in `FLUSH_DASHBOARD_PAGE` in `nuxt.config.ts`: the layout drops its gutters
  and page scroll, and the page fills the space under the header with its own panes.
- Header actions render from the first paint (disabled while loading), skeletons match the content's shape, and each
  `v-if` loading/content branch is a single element (multi-root `<template v-if>` branches break hydration).
- Settings-style pages use `SettingsTabs` (`?tab=` in the URL; visited and hovered tabs stay mounted; plain list on desktop,
  underline tabs on phones). Each tab renders `SettingsSection`s, never cards inside cards. That includes every tool's
  settings page (see Multi-Tenant Data Isolation). A tool that is off shows `ToolSwitchedOff`.
- Pages that work in the active project read it from `lib/active-project.ts` (`loadActiveProject`), not a raw fetch.
- Users customise the menu (`lib/nav-preferences.ts`, stored in `user.settings.navigation`, `/api/user/navigation`):
  hide entries (eye buttons from NavUser → Customize menu, or Edit in the phone More sheet; Settings cannot be
  hidden; Marketing is hidden as one `group:marketing`) and hold a phone tab to edit the bar in place (`MobileTabBar`: delete badges, drag to reorder, Add tile opens
  `MobileTabPicker`). Hiding
  applies after `getVisibleNavGroups`, never shows what the project or role does not allow, and does not affect the ⌘K palette.
- The public site is one persistent `PublicProjectShell` (`PublicProjectSite`); tab data goes through
  `lib/public-cache.ts`.

### Route Categories

| Route                                                       | Layout      | Auth State                        |
| ----------------------------------------------------------- | ----------- | --------------------------------- |
| `/`                                                         | —           | Redirects based on session        |
| `/login`, `/signup`, `/forgot-password`                     | `clean`     | Public (redirects away if authed) |
| `/dashboard`, `/feedback`, `/reports`, `/settings`, `/help` | `dashboard` | Protected                         |

---

## Cursor IDE Rules

The project ships context-aware Cursor rules in MDC format:

| File                               | Scope                                         |
| ---------------------------------- | --------------------------------------------- |
| `.cursor/rules/project.mdc`        | Project-wide patterns, security, architecture |
| `server/.cursor/rules/api.mdc`     | API routes, database, server auth             |
| `components/.cursor/rules/vue.mdc` | Vue components, UI patterns, client-side auth |

These mirror the conventions in this file. Keep them in sync when making architectural changes.

---

## Agent Skills

Reusable skill prompts live in `.agents/skills/`. Use them when asked to scaffold common structures:

| Skill file                        | Invoke with      | Purpose                                      |
| --------------------------------- | ---------------- | -------------------------------------------- |
| `.agents/skills/new-api.md`       | `/new-api`       | Scaffold a protected server API endpoint     |
| `.agents/skills/new-page.md`      | `/new-page`      | Scaffold a new dashboard page                |
| `.agents/skills/new-component.md` | `/new-component` | Scaffold an Options API Vue component        |
| `.agents/skills/db-change.md`     | `/db-change`     | Guide a schema change + migration end-to-end |

---

## Rules for AI Assistants

1. **Use Options API exclusively.** Never introduce `<script setup>` or Composition API imports.
2. **Treat `components/ui/` as generated** — add components with `npx shadcn-vue@latest add <component>`, then reapply the local density/import changes listed in `docs/ui.md`. Beyond those tweaks, change the look through tokens in `assets/css/main.css`.
3. **Always authenticate** new server API routes with `requireAuth` (or `requireAuthWithResolvedProject` / `requireAuthWithOrganization`) from `server/utils/`, not `auth.api.getSession()` (which rejects personal API keys). Use `requireInteractiveSession` for actions API keys must not perform.
4. **Use `createError()`** for all server-side errors — never throw plain exceptions.
5. **Use `import.meta.client` / `import.meta.server`** — never `process.client` or `process.server`.
6. **No fallback/placeholder data.** Show Skeleton loaders while fetching; show real error states on failure.
7. **Follow the existing email pattern** when adding transactional emails: template function → wrapper in `email.ts` → call site.
8. **Schema changes require migrations.** Edit the schema in `server/database/schema/auth.ts`, then run `yarn db:generate`. Never hand-write migrations.
9. **Keep `.env.example` updated** whenever a new environment variable is introduced.
10. **Respect the route guard categories.** New protected pages must have their path prefix in the `protectedRoutes` array in `middleware/auth.global.ts`.
11. **Icons are always `<Icon name="lucide:*" />`** — do not import from `lucide-vue-next` directly.
12. **`cn()` for class merging.** Import from `~/lib/utils` — do not add new utility functions for this.
13. **Do not remove or rename `auth-schema.ts`** at the project root — it exists as a BetterAuth schema reference and is imported by the auth configuration.
14. **Always use project access utilities** when implementing new endpoints that interact with projects or feedback. Never rely solely on `projectId` parameter presence.
15. **Public vs Private projects** — Public projects accept anonymous feedback/votes. Private projects (and private products) require project access for all operations.
16. **Always read `.agents/CLAUDE.md` first** — it is the authoritative source of project conventions. The root `CLAUDE.md` imports it via `@.agents/CLAUDE.md`.
17. **Claim an issue before you build it.** Several agent threads often work through the same issue list at once, all as
    the same GitHub user, so an issue's assignee says nothing. Before you start any issue or plan stage, even one your
    brief names (two briefs can name the same one):
    - **Check** for someone else's work on it. Look at three things:
      - claim comments on the issue: `gh issue view <n> --comments`;
      - open or merged PRs: `gh pr list --state all --search "<n> in:title,body"`. A closed, unmerged PR doesn't count;
      - remote branches named for it: `git ls-remote --heads origin`, then look for the issue number or stage as a
        whole branch-name part, such as `-185-` or `08b`. Don't grep raw digits, which also match SHAs.

      A claim, PR or branch that is your own current branch is yours. Resuming interrupted work is fine.

    - **Stop** if anything belongs to another branch. Pick another issue, or ask the user, and say which PR, branch or
      comment you found.
    - **Claim** it if it's free, before writing code. Comment on the issue:
      `Started by an agent on branch <branch> (<UTC time>). Don't start this in parallel.`
      Then read the comments again. If an earlier claim from another branch is there, delete your comment and stop.
    - **Draft PR:** push the branch and open a draft PR that says `Closes #<n>` as soon as the first commit exists.
    - **Re-check** for PRs and branches other than your own just before you mark the PR ready. If someone else got
      there first, stop and tell the user. Don't open a second PR for the same issue.

18. **Rebase and regenerate migrations right before merge.** Other branches take migration numbers too. Just before
    you mark a PR with a migration ready, and again before merging, run `git fetch origin main` and
    `yarn db:check-migrations`. If main has a new migration, rebase on main, delete every migration your branch added
    (SQL files, snapshots and journal entries), run `yarn db:generate` again and review the new SQL. Never renumber by renaming files or editing the journal: the
    `when` and the snapshot's `prevId` would stay old. Update the PR's deploy notes to the new number.
