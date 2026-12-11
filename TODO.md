## 📥 Inbox

_New ideas land here automatically from Discord #veerify-ideas. Move them to the right section when triaged._

- [ ] Add language selection using i18n

MVP

### Customers (Dashboard)

- [x] **Banner customization** — Add banner image/URL field to `ProductSettingsAppearance` and render it on the public board header
- [x] **Dark/Light mode toggle for public board** — Add theme mode setting (dark/light/system) to `ProductSettingsAppearance`; apply it to the public feedback board page
- [x] **GitHub issue creation from feedback** — `POST /api/github/issues` is a 501 stub; implement full flow: verify feedback, get GitHub token, create issue with labels, store link in `githubIssueLink` table
- [x] **GitHub settings in product settings** — Add a "GitHub" tab to `pages/products/[slug].vue`; allow user to connect a GitHub repo (OAuth token, owner/repo); save to `githubIntegration` table
- [x] **Auto-create GitHub issues toggle** — UI toggle in GitHub product settings that sets `githubIntegration.autoCreateIssues`; wire up the feedback creation flow to create an issue automatically when enabled
- [x] **Auto-add labels on GitHub issue close** — Finish `server/api/github/webhook.post.ts`: when an issue is closed, update feedback status to `completed` and add the configured label back to the issue if needed
  - Implemented `issues.closed` webhook handling in `server/api/github/webhook.post.ts`, with signature verification helpers in `server/utils/github-webhook.ts` and coverage in `tests/github-webhook-utils.test.ts`.
  - Removed in Tasks 07D (#186): this old per-project OAuth integration (`github_integration`, `github_issue_link`, its routes and webhook) is gone; feedback is filed on GitHub through the GitHub App.

### Users (Public Board)

- [x] **Feedback submission confirmation email** — Send a confirmation email to the submitter when they submit feedback (if email provided), including a tokenized edit link
- [x] **Edit feedback from confirmation email** — Create a token-based edit endpoint (`GET/PUT /api/feedback/[id]/edit?token=...`) and edit page so submitters can update their feedback via email link
- [x] **File/image/log attachments** — Add file upload support to the feedback submission form; store files (S3/local) and reference them from the feedback record
  - Done: `feedback_attachment` table (migration `0050`), presign -> upload -> finalize pipeline under `/api/feedback-attachments/**` mirroring the support one (content sniffing, 5 files / 10 MB, PNG/JPG/WebP/GIF/PDF/txt/log/json, EXIF stripped), private storage served only via 5-minute signed URLs to permitted viewers, picker in the public submit dialog, thumbnails/chips in the public and dashboard detail views, and cleanup folded into the existing `support:attachment-cleanup` task.
- [x] **Email notification subscription** — Allow users/anonymous submitters to subscribe to a feedback item for state-change and comment notifications; implement notification dispatch on status change and new public comment
  - Added `feedbackSubscription` table (migration `0014_medical_jamie_braddock.sql`). `POST/DELETE /api/feedback/[id]/subscribe` handle subscribe/unsubscribe; `GET /api/feedback/[id]/unsubscribe?token=` handles one-click email links. Status-change and new-comment notifications are dispatched fire-and-forget in `status.patch.ts` and `comments.post.ts`. Three email templates added. UI: logged-in users get a one-click toggle; anonymous users see an inline email prompt with a confirmation message.

### Implementation

- [x] **Anti-spam: cookie/localStorage vote tracking** — Supplement the anonymous session with a cookie/localStorage record on the client so a page refresh doesn't allow re-voting before the session expires
- [x] **GitHub OAuth repo-selection flow** — In the GitHub product settings tab, trigger GitHub OAuth (with `repo` or `public_repo` scope), exchange for a token, and let the user pick which repo to link
  - Removed in Tasks 07D (#186), with the rest of the old integration.
- [x] **Iframe embed** — Generate an embeddable `<iframe>` snippet for the public board and display it in product settings (domain tab or a new "Embed" tab)

### Infrastructure

- [ ] Set up full test infrastructure
- [x] Send email when custom domain has been verified/connected
  - Added connected/verified domain email templates and wired notifications in `server/api/projects/[slug].put.ts` and `server/api/projects/[slug]/verify-domain.get.ts` with per-domain dedupe markers in project settings.
- [x] Allow users to create an account or log in directly from the public feedback board (top-right button)
- [x] Add REST API docs UI (`/api/openapi.json` exists; add Scalar or Swagger UI)
  - Added Scalar docs route at `/api-docs` via `nuxt.config.ts`, documented in `README.md`, and covered by `tests/e2e/api-docs.spec.ts`.
- [x] Notifications infrastructure (real-time or polling for in-app notifications)
  - Added `notification` table (migration `0017_wealthy_captain_midlands.sql`) and `settings` jsonb column on `user` for notification preferences. `server/utils/notifications.ts` utility creates notifications respecting user preferences. CRUD API at `server/api/notifications/` (list with cursor pagination, mark read, delete, unread count, preferences GET/PUT). Trigger points wired: new feedback, status change, and new comment create in-app notifications for project team members. `NotificationBell` component in dashboard header with polling (30s), dropdown list, mark-read on click, and dismiss. `SettingsNotifications` rewritten with real preference toggles (email, in-app, per-type: new feedback, status changes, comments).
- [ ] Create embeddable widgets for customers to add to their own website
- [ ] Migrate to Nuxt 4
- [x] Anti-spam: IP-based rate limiting, duplicate content detection, user reputation scoring, CAPTCHA (optional)
  - Implemented sliding-window in-memory rate limiter in `server/utils/rate-limit.ts`; applied strict (5/min) on public feedback submission, relaxed (100/min) on votes, and standard (60/min) on comment posting. Swap the in-memory store for a Redis backend (e.g. Upstash) in multi-instance deployments.
- [x] Review and harden HTML sanitization for user-submitted content; audit for SQL injection risks
  - Added `escapeHtml()` helper in `lib/email-templates.ts`; applied to all user-controlled values (`authorName`, `feedbackTitle`, `projectName`, `name`, `domain`, and server-generated URLs) interpolated into HTML email bodies across all six template functions. Added `escapeHtml()` method in `components/products/ProductSettingsDomain.vue` and applied it to the user-supplied custom domain (`host`) and CNAME target (`cname`) interpolated into `v-html` provider step strings. SQL injection risk is already mitigated by Drizzle ORM's parameterized queries throughout; no raw SQL concatenation found. Vue template interpolation (`{{ }}`) is safe by default.

- [ ] Discord Bot — notify on new feedback; submit feedback via `/feedback` slash command
- [ ] Polls / feature suggestions with yay-or-nay vote
- [ ] Integrations with form providers (Tally, Jotform, Google Forms, etc.)
- [ ] Simple form website for collecting feedback publicly and adding it to the board without a public board (for internal use or private feedback collection)
- [ ] For the new product form, add options between what type of product to create, like public feedback board, private feedback collection form, or in the future roadmaps/etc.. Make it a multi-step guide that explains the different options and helps users choose the right one for their needs. Different features can be combined based on the product type (e.g. a public feedback board would have voting and commenting enabled, while a private feedback form would just collect submissions from a third party form without showing them publicly).
- [x] Export feedback to Google Sheets / Excel / Airtable
  - Added CSV export endpoint at `GET /api/feedback/export` (authenticated, supports all existing filters). Export button added to `pages/feedback/index.vue` toolbar; downloads a `.csv` file with title, status, category, product, votes, comments, author, GitHub issue link, and timestamps.
- [x] Roadmap page — public timeline view based on feedback status tags
  - Added `/roadmap` sub-page on public boards (e.g. `team.veerify.io/project-slug/roadmap`); new `GET /api/public/t/[teamSlug]/[projectSlug]/roadmap` endpoint returns feedback items grouped by status; `PublicRoadmap.vue` renders a horizontal kanban-style view with status columns; tab navigation added to `PublicFeedbackBoard.vue` linking to the roadmap.
- [ ] Sync roadmaps to GitHub Projects
- [x] Customizable vote style (thumbs, arrows, ducks, rockets, etc.)
  - Added `voteStyle` setting (arrows/thumbs/rockets/hearts) to project appearance settings. Vote icons on the public board are now driven by this setting. Configured in `ProductSettingsAppearance.vue` and rendered dynamically via a `voteIcons` computed in `PublicFeedbackBoard.vue`; validated server-side in `server/api/projects/[slug].put.ts`.
- [x] When creating a feedback item, it should be automatically upvoted by the submitter (if anonymous, use the session; if logged in, use their user ID) so it appears in the board without needing a second click
- [x] Add a "Feedback" tab to the product settings page that shows a list of all feedback items with filters (status, tags, etc.) and search
  - Added `ProductSettingsFeedback.vue` with search, status/category/sort filters, paginated feedback list, inline status updates, and GitHub issue links. Wired into `pages/products/[slug].vue` as the second tab.
- [x] Allow product admins to add and change status tags (e.g. "planned", "in progress", "completed")
  - Added `feedbackStatus` table (migration `0013_redundant_micromax.sql`) for per-project custom statuses. CRUD API routes at `server/api/projects/[slug]/statuses/`. New `ProductSettingsStatuses.vue` tab with drag-to-reorder, create/edit/delete dialogs, and fallback to system defaults when no custom statuses are configured. `ProductSettingsFeedback.vue` now loads statuses dynamically for both the filter dropdown and inline status-change select.
- [x] Show icon besides the feedback category on the public board (e.g. a bug icon for bug reports, a lightbulb for feature requests, etc.) when icon is added to the category
  - Rendered category icons in `components/public/PublicFeedbackBoard.vue` and added e2e coverage in `tests/e2e/anonymous-feedback.spec.ts`.
- [x] In public feedback board, it should be possible to click a feedback to see more details (description, comments, etc.) in a modal or separate page without leaving the board
  - Added clickable feedback cards in `components/public/PublicFeedbackBoard.vue` that open a details dialog with full description and comments, with e2e coverage in `tests/e2e/anonymous-feedback.spec.ts`.
- [x] Move powered by verify to the very bottom of the page and make it smaller. Change domain to veerify.io
- [x] Add a GitHub mention link to the footer of the public board for users to easily report issues with the board itself, and to see the source code. Mention that it is open source and contributions are welcome.
- [x] Add a link to veerify's own public feedback board in the footer of the public board, so users can see an example of a feedback board and submit feedback about veerify itself.
  - Added footer link in `components/public/PublicFeedbackBoard.vue` (`public-footer-veerify-board`) with coverage updates in `tests/e2e/anonymous-feedback.spec.ts`.

- [x] When refreshing in a personal account, the sidebar renders the items for the organization instead of the personal account. This is because the sidebar is rendered before we fetch the user data and determine if it's a personal or org account. We should either fetch the user data earlier or make the sidebar more resilient to this case.

- [x] Add hover effect to products in products page to indicate they are clickable

- [x] For the billing page, please add a contacts section where it is possible to add additional emails that will be on copy when the bill/receipt is sent out.
  - Added editable billing contact emails in `components/settings/SettingsBilling.vue`, persisted to organization `settings.billingCcEmails` via `server/api/orgs/[slug].put.ts`, with e2e coverage in `tests/e2e/organization-settings.spec.ts`.

- [x] Workspace icon for when the sidebar is collapsed is not centered in the sidebar. Please center it.

- [x] When on a public board on a custom domain or subdomain but I am logged in to the dashboard on the main domain, it should show that I am logged in and allow me to access the dashboard from the public board. Currently, it shows that I am not logged in and when I click the login button, it takes me to the main domain login page instead of showing a login modal on the public board. We should either show a login modal on the public board or redirect to the main domain login page and then back to the public board after login.
  - Added safe absolute redirect handling in login/signup (including GitHub auth) and a server allowlist endpoint (`/api/public/auth/redirect-allowed`) that permits only app-domain hosts and configured public custom domains.

- [x] The toggle in product settings to show or not show the powered by veerify badge on the public board is currently updating on public boards. It should hide the badge when toggled off and show it when toggled on. Please also add option to toggle Github footer as well.

- [x] Add option to create a custom footer for public feedback boards, where customers can add their own text, links, and branding instead of the default "Powered by Veerify" badge. This would allow customers to fully white-label the public board experience if they choose to.
  - Added custom footer settings and rendering in `components/products/ProductSettingsAppearance.vue` and `components/public/PublicFeedbackBoard.vue`, with API validation in `server/api/projects/[slug].put.ts` and e2e coverage in `tests/e2e/anonymous-feedback.spec.ts`.

- [x] Feedback page for a product should default to a Kanban style board instead
  - Replaced list rendering in `pages/feedback/index.vue` with a Kanban-first board and updated e2e selectors/assertions in `tests/e2e/helpers/selectors.ts` and `tests/e2e/admin-feedback.spec.ts`.

- [x] We want to have a home page for the entire project, hosted on veerify.io. Please change the main domain for the dashboard to app.veerify.io, so we can host a separate site for the homepage.
  - Added dedicated dashboard-domain config (`APP_DASHBOARD_DOMAIN`) and runtime usage in `nuxt.config.ts`, `server/middleware/subdomain.ts`, and `components/public/PublicFeedbackBoard.vue`, plus env/docs updates in `.env.example` and `README.md`.

- [x] Add ability on public feedback items to subscribe to a feedback to get notified when there are updates. For anonymous this should open a prompt for email, and for logged in users this should open a modal where they can select between email and app notifications. If app notifications has not been enabled, it should prompt for access before toggling the button.
  - Implemented via the Email notification subscription feature above. App notifications deferred to the Notifications infrastructure item.

- [x] Add selection between table view of feedback items, and Kanban view. Feedback table view should have a compact view of all feedback items, just like the github projects tool, with links and issues number, or a create github issue button if it does not exist as a github issue. The github issue column should only appear if github issues feature is set up.

- [x] Add option to select multiple feedback products to see feedback from, in addition to a ALL checkbox that checks all feedback products.

- [x] In feedback kanban view, add drag and drop sorting of items.

- [x] In feedback kanban view, remove status and sort by as they are not needed in kanban view

- [x] In product settings feedback categories, add drag and drop sorting on which feedback category should appear first.
  - Added drag handles and drop targets in `components/products/ProductSettingsCategories.vue`, persisting `sortOrder` via category `PUT` updates, with reorder API coverage in `tests/e2e/team-primary-workspace.spec.ts`.

- [x] Add Organization avatar image to the organization settings, with file upload using the S3 bucket

- [x] For the Visibility - Control who can see and submit feedback to your product setting in general, add a copy URL button.
  - Added a `Copy URL` action in `components/products/ProductSettingsGeneral.vue` (`project-visibility-copy-url`) that copies the computed public board URL.

- [x] In product settings Apperance, Improve the look of the File picker - use shadcn if a component exist or make a better one, and add preview of the image that is selected.
  - Implemented styled upload inputs and preview handling in `components/products/ProductSettingsAppearance.vue`.

- [x] For the Public Feedback Page, add banner image and logo to the public feedback page and use that is uploaded for that project, or if user has not uploaded logo or banner show a default look. like today.
  - Public banner/logo rendering and fallback behavior is implemented in `components/public/PublicFeedbackBoard.vue`; fallback-aware assertions were updated in `tests/e2e/anonymous-feedback.spec.ts`.

- [x] Allow resizing of sidebar.

- [x] For the feedback board, please replace the product selector with a dropdown that allows you to select multiple products to view feedback from, Use checkboxes, and let the dropdown stay open while selecting multiple products. Also add an All checkbox that selects all products.

- [x] For the add feedback modal form, please make it more of a guided form with multiple steps. First step should be to select the type of feedback (bug report, feature request, etc.), then the next step should be to add the details of the feedback (title, description, attachments, etc.). This will make it easier for users to submit feedback and ensure that they provide all the necessary information.

- [x] For the feedbacks, add ability to downvote feedback in addition to upvote, and show the total votes (upvotes - downvotes) on the feedback card. This will allow users to express disagreement with feedback and help surface the most popular feedback more accurately.
  - Added `type` column to `vote` table (migration `0012_steep_scorpion.sql`); vote API handles toggle/switch; public board and detail page show paired up/down buttons with net score.

- [x] For the public feedback board, add a filter option to filter feedback by category, status, or tags. This will allow users to easily find feedback that is relevant to them and help them navigate the board more effectively.
  - Added tag filtering (based on `metadata.feedbackType`) in `server/api/public/t/[teamSlug]/[projectSlug]/feedback.get.ts`, wired filter controls in `components/public/PublicFeedbackBoard.vue`, and covered end-to-end behavior in `tests/e2e/anonymous-feedback.spec.ts`.

- [x] For the public feedback board, please add infinite scrolling with lazy loading of feedback items as the user scrolls down, instead of paginating with a "Load more" button. This will create a smoother browsing experience and allow users to easily explore more feedback without interruption.
  - Replaced Previous/Next pagination with an `IntersectionObserver` sentinel at the bottom of the list. Filter/sort changes reset to page 1 (skeleton shown); subsequent pages append via `loadMore()` with a spinner indicator.

- [x] For the public feedback board, please reduce the size of the banner, and increase the space below the bottom feedback so it is possible to scroll the banner up and see it fully without the feedback cards covering it. This will improve the visibility of the banner and make the board look less cramped.
  - Reduced banner from `h-48 md:h-64` to `h-24 md:h-36`; inner parallax layer drifts at 25% of scroll speed (capped 30px); added `pb-32` scroll buffer below feedback list.

- [x] For the public feedback board, please add a pinning feature, so that product admins can pin important feedback items to the top of the board. This will allow them to highlight key feedback and ensure it gets the attention it deserves.
  - Pinned items now sort to top via `isPinned DESC` in `server/api/feedback/index.get.ts`; pin icon indicator added to cards in `components/public/PublicFeedbackBoard.vue`; list reloads after pin toggle for correct sort order.

- [x] For the public feedback board, please add the ability for comment posters to edit or delete their comments within a certain time window (e.g. 15 minutes after posting). This will allow users to correct mistakes or remove comments they no longer want visible, while still maintaining the integrity of the discussion. After the time window has passed, comments should be locked from editing to prevent abuse.
  - Added `PATCH` and `DELETE` endpoints at `server/api/feedback/[id]/comments/[commentId]` with a 15-minute window check and authorship validation (user ID or anon session). The GET comments endpoint now returns `canEdit: true` for eligible comments. `PublicFeedbackBoard.vue` renders inline pencil/trash buttons on editable comments with an inline edit textarea.

- [x] For the private feedback collection at /feedback, everything resizes and changes when I switch between the list view and the kanban view. Please make it so that the filters, search bar, and other UI elements stay consistent and in the same place when switching between views, to create a smoother experience.
  - Added a persistent search bar (always visible in both views, debounced server-side search on title/body); status and sort selects now use `invisible` CSS to preserve toolbar height in kanban mode instead of `v-if`; wired `search` param in the feedback GET API.

- [x] For the private feedback collection at /feedback, the add feedback button should still work, but if multiple products are selected in the product filter dropdown, it should ask which product the feedback is for when I click the add feedback button.
  - Two-step dialog: scrollable project-card picker (step 1, skipped for single product) → feedback form (step 2); Back button returns to step 1 in multi-product mode.

- [x] Detect between self hosted and cloud based on env variables. if locally hosted, replace the billing tab with a "Status" tab that shows the status of different services (database, storage, etc.) and any errors or warnings related to them. This will help self-hosted users monitor the health of their instance and troubleshoot any issues that arise.
  - Added deployment mode runtime config via `APP_DEPLOYMENT_MODE` (with auto-detection fallback), `SettingsStatus` UI in `components/settings/SettingsStatus.vue`, and service checks in `server/api/system/status.get.ts`. Settings now swaps Billing->Status for self-hosted mode in `pages/settings/index.vue`, with e2e coverage in `tests/e2e/organization-settings.spec.ts`.

---

## Technical Debt

- [x] **#4 — Validate feedback status against project's allowed statuses**
      `server/api/feedback/[id]/status.patch.ts` accepts any string up to 80 chars. Validate that the provided status actually exists in the project's `feedbackStatus` table before applying it.

- [x] **#5 — Tighten rate limiting on anonymous feedback submission**
      `server/api/feedback/index.post.ts` already applies `rateLimits.strict` (5/min) for anonymous requests and `rateLimits.standard` (60/min) for authenticated users.

- [x] **#6 — Require UPLOAD_TOKEN_SECRET as a hard requirement**
      Removed `BETTER_AUTH_SECRET` fallback from `nuxt.config.ts`; added Nitro server plugin `server/plugins/validate-env.ts` that refuses to start if `UPLOAD_TOKEN_SECRET` is missing; updated `.env.example` to document it as required.

- [x] **#7 — Add composite database indexes for common query patterns**
      Added `feedback_project_created_at_idx` on `(projectId, createdAt)` for paginated feedback lists and `comment_feedback_created_at_idx` on `(feedbackId, createdAt)` for threaded comment sorting. Migration `0016_unknown_sentinel.sql`.

- [x] **#8 — Replace `as any` header casts with `getRequestHeaders()`**
      All auth header access already uses `getAuthHeaders(event)` (which wraps `getRequestHeaders`). No `as any` header casts remain in server code.

- [x] **#9 — Replace `console.error()` with structured logging**
      Introduced `server/utils/logger.ts` using `consola` (already shipped with Nuxt). All `console.error()` calls in server and lib code replaced with structured `logger.error()` calls that include context objects (feedbackId, userId, projectName, key, etc.). Each module creates a tagged child logger (e.g. `feedback`, `github`, `db`, `auth`) for easy filtering.

- [x] **#10 — Sidebar visibility rules are inconsistent between nav items**
      `AppSidebar.vue`'s `personalItems` computed conditionally hides `Dashboard` based on `hasActiveOrganization`, while `Roadmap`/`Changelog` are permanently `disabled: true` regardless of state, and everything else is either always shown or gated on the `hasActiveOrganization === true` block. Three different rules for "should this nav item show" in one component. Surfaced while designing Stage 09b (Home) in the support-platform plan — worth auditing once Home ships, since it adds a fourth item with its own visibility rule.
      **Resolved:** nav is now declarative in `lib/sidebar-nav.ts` — each group/item declares `requiresOrg` / `showWhileOrgLoading` / `module`, one `getVisibleNavGroups()` decides visibility (groups with no visible items disappear), and `AppSidebar.vue` renders a single loop. The dead `disabled` branch is gone. Unit tests in `tests/sidebar-nav.test.ts`. A new item (e.g. Home) just declares its requirements.

- [x] **#11 — Roadmap and Changelog have no dashboard pages, so their sidebar entries cannot be un-disabled**
      Partially addressed by SUP-02-12: both entries are now gated on their per-team module toggle and default to off, so they no longer appear as permanently-dead items for every user. **They remain `disabled` even when the module is switched on**, because `pages/roadmap` and `pages/changelog` genuinely do not exist — un-disabling them would link to a 404. The public-board roadmap (`/[project]/roadmap`) and the changelog work on `sleekplan-export` are separate things and do not provide these routes. Closing this properly means either building the two dashboard pages or removing the entries entirely; the toggle is already in place to drive them once they exist. **Resolved:** the dashboard pages now exist at `/dashboard/changelog` and `/dashboard/roadmap` (bare `/roadmap` and `/changelog` stay public on custom domains), and both sidebar entries link to them.

- [x] **#12 — No UI to switch between organizations, only teams within one**
      `TeamSwitcher.vue` lets a user switch teams inside the active organization but has no affordance for moving to a _different_ organization the user belongs to. If a user is a member of more than one organization there is currently no visible way to change which one is active from the sidebar. Worth scoping properly (where does org switching live — same picker, a separate control?) rather than folding into the support-platform Home work, since it is a pre-existing gap unrelated to support.
      **Resolved:** organization switching lives in the same `TeamSwitcher` picker, as an "Organizations" section (current one checked, plus a "Create organization" link to `/onboarding`) above the active organization's teams; it is hidden when the user belongs to one organization. Selecting one calls `POST /api/organizations/active`, which verifies organization membership and sets `activeOrganizationId` and `activeTeamId` in a single session update (last-used team hint from localStorage if valid, else the org's `Default` team, else its first team) — Better-Auth's `setActive` alone is not enough, because `resolveActiveTeamForSession` would revert it to the old team's organization. The team list is now filtered to the active organization (it previously listed teams from every organization). Bootstrap and `GET /api/organizations/list` supply the organizations. The "Workspace" row is untouched (D-30 still stands).

## Support Platform — Stage 00: Foundations

Completed stage; see `docs/plans/2026-08-11-support-platform/README.md` and `design.md` for retained
architecture notes. Infrastructure only — no support tables, endpoints, or UI in this stage.

- [x] **SUP-00-1** Split `server/database/schema/feedback.ts` into `feedback.ts`, `notifications.ts`, `imports.ts`, `changelog.ts`; add empty `support.ts`; re-export from `index.ts`; verify `yarn db:generate` emits no migration
  - `bd31097`: `notification` extracted to `notifications.ts`, empty `support.ts` added, `yarn db:generate` confirmed to emit no migration.
  - `imports.ts` and `changelog.ts` are **not part of this branch**. The `importRun`/`importRunIssue`/`changelogPost` tables and the feature built on them live on `sleekplan-export`, where that split is already done. Nothing further is owed here.
- [x] **SUP-00-2** Add `server/services/realtime/` with `types.ts`, `redis.ts` (ioredis, separate pub/sub connections), `memory.ts`, and driver selection; versioned thin envelopes; unit tests for envelope routing
  - `26d1847`. Driver written against the Redis wire protocol via `ioredis`, not a vendor SDK, so Upstash and Valkey are the same code behind one `REDIS_URL`. `sanitizeEnvelope()` strips unknown keys, enforcing "identifiers only, never record contents" in code rather than by convention. 18 unit tests.
- [x] **SUP-00-3** Rewrite `server/utils/ws-connections.ts` for channel subscriptions (`team:`, `inbox:`, `conversation:`, `user:`) with subscribe-time authorization; keep existing notification delivery working
  - `cdd56dd`. Authorization in `server/utils/realtime-channels.ts`, checked at subscribe time and failing closed. `inbox:`/`conversation:` deny until Stage 02 supplies the tables. Peers capped at 50 channels. Legacy `sendToUser` retained unchanged — see SUP-00-9.
- [x] **SUP-00-4** Add client realtime helper: reconnect with backoff, resubscribe, refetch-on-reconnect, idle-disconnect after 5 min with refetch-on-focus
  - `lib/realtime-client.ts` (framework-agnostic, injectable socket/timer seams) + `plugins/realtime.client.ts` exposing `this.$realtime`. Reference-counted subscriptions, backoff with jitter, idle disconnect at 5 min, no retry on close code 4001. 13 tests using fake timers. `NotificationBell.vue` deliberately untouched — that is SUP-00-9.
- [x] **SUP-00-5** Add a store adapter to `server/utils/rate-limit.ts` (`memory` | `redis`) reusing the Redis connection; no call-site changes
  - Also delivered delta D-06: `server/services/redis/client.ts` is now the single ioredis factory, shared by the realtime publisher and the limiter, so enabling both does not double connection count. Redis sliding window is a Lua script over a sorted set (atomic, one round trip). **Fails open** — a Redis outage allows requests rather than taking down the public API. All 15 call sites unchanged.
- [x] **SUP-00-6** Add `server/services/scheduler/` with Nitro scheduled-task and cron-HTTP backends behind one registration API; no tasks registered yet
  - Merged from `agent/SUP-00-6-scheduler-r2` (branch name collision with a dead worktree — see delta D-11). Cron endpoints verify `CRON_SECRET` with a length-checked `timingSafeEqual` and fail closed before touching the registry; task name is baked in per route so callers cannot probe for arbitrary tasks. 18 tests.
- [x] **SUP-00-7** Add `Dockerfile` + `.dockerignore`; extend production `docker-compose.yml` with `app`, `valkey`, `minio`, and Caddy on-demand TLS; add `valkey` to dev compose; document the VM path in `README.md`
  - Merged from `agent/SUP-00-7-docker-r2`. Dockerfile deliberately runs `yarn nuxt build`, not `yarn build` — the latter's `postbuild` hook runs `scripts/seed.ts`, which creates fixed-password test accounts that must never reach a production image. Caddy `on_demand_tls` is gated behind an `ask` endpoint. `.gitattributes` forces LF on `*.sh` and `Caddyfile` so a CRLF shebang cannot break `/bin/sh` in the container.
  - `docker build` **independently verified** by the orchestrator: exit 0, image 1.76 GB, `docker inspect` confirms `User=nuxt` (uid 100, non-root), `Entrypoint=[docker-entrypoint.sh]`, `Cmd=[node .output/server/index.mjs]`. Ran the image and confirmed `.output/server/index.mjs`, `server/database/migrations`, and `node_modules/.bin/drizzle-kit` are all present so the entrypoint can actually migrate. Test image removed afterwards.
- [x] **SUP-00-10** Add `GET /api/system/tls-ask` — the Caddy on-demand TLS validation endpoint
  - `032c5b5`. Board entry was stale — the file exists and survived the `sleekplan-export` split untouched.
  - Implement with `findPublicProjectByDomain()` from `server/utils/project-access.ts`: return 200 only for hostnames configured as a project custom domain or a team subdomain, 404 otherwise. Must be unauthenticated (Caddy has no session) and cheap — it is called per unknown-host TLS handshake, so it needs its own rate limit.
- [x] **SUP-00-8** Update `.env.example` (`REDIS_URL`, `REALTIME_DRIVER`, `RATE_LIMIT_STORE`) and `docs/agent/context-map.md`
  - `c1b603a`. Also added `CRON_SECRET`, which SUP-00-6 introduced. Note it is effectively required on cloud: the cron endpoints fail closed, so an unset secret means every scheduled task returns 401 and silently never runs. Docker-specific vars land with SUP-00-7.
- [x] **SUP-00-10** Add `GET /api/system/tls-ask` — the Caddy on-demand TLS validation endpoint
  - `032c5b5`. Allows exactly three cases: the dashboard host, a team subdomain whose team exists, and a public project custom domain. Hostname parsing extracted to `server/utils/tls-ask.ts` with 12 tests covering non-DNS characters, empty labels, suffix matches that are not subdomain boundaries, and nested labels.
- [x] **SUP-00-9** Migrate `NotificationBell.vue` off direct WS payloads onto the channel system: publish a thin envelope on `user:<id>` and have the client refetch the list and unread count instead of unshifting `msg.data`
  - `b6404a9` + `3b0ab10`. Envelopes are now scoped by channel rather than requiring a `teamId`, so `user:<id>` events are expressible; `publishRealtime` also refuses cross-channel publishes, which is stronger than Stage 00 originally specified. Peers auto-subscribe to their own user channel using the id from the validated session, so the client never sends its own id.
  - The legacy per-user path (`sendToUser`, `addConnection`, `removeConnection`, the `userConnections` map) is **deleted**, not deprecated — notifications now cross instances. The 30s polling remains as a connect-failure fallback but is no longer load-bearing.
  - Surfaced during SUP-00-3. `sendToUser()` pushes full notification objects, which the envelope design disallows, so it was left in place unchanged. Its in-memory map is process-local, so notifications still do not cross instances — the component's 30s polling fallback is load-bearing until this lands and must not be removed before then.
  - Needs a decision on scope: the `notification` table has no `teamId`, so either the envelope's `teamId` becomes optional for user-scoped events, or notifications gain a team scope.

## Support Platform — Stage 01: Contact identity

Completed stage; see `docs/plans/2026-08-11-support-platform/README.md`, `design.md`, and `deltas.md`.
Integration branch is **`support-platform`**, not `main` (delta D-17).

**Hard constraint:** `server/database/schema/feedback.ts` gets no `contactId`, no backfill, and no data
migration. The single permitted change is an index on `authorEmail`. See "Why contacts and feedback stay
separate" in `design.md`.

- [x] **SUP-01-1** Add `contact`, `contactIdentity`, `supportCompany`, `contactLink` to `server/database/schema/support.ts` with all indexes; generate migration; add index on `feedback.authorEmail`
- [x] **SUP-01-2** Add `requireContactAccess` to `server/utils/support-access.ts`; unit tests for the 404/403 split
- [x] **SUP-01-3** Add contact CRUD endpoints (list, create, get, update, delete) with team scoping and cursor pagination
- [x] **SUP-01-4** Add `POST /api/support/contacts/[id]/merge` with transactional repointing and tombstone; unit tests for collision and self-merge cases
- [x] **SUP-01-10** Correct Stage 01 integrity and concurrency: validate same-team `companyId` on create/update; use a validated `(createdAt, id)` cursor; lock and revalidate both merge contacts inside one transaction; add PostgreSQL-backed endpoint tests.
  - `3360f98`, `b25525f`, `ab6fdb2`: same-team company checks, opaque stable cursor, locked/revalidated merge and tombstone update guards, plus focused and guarded PostgreSQL E2E coverage. Independent review approved after two fix rounds.
- [x] **SUP-01-5** Add `supportTeamSettings` (`teamId` primary key, `autoLinkFeedback` default `false`, timestamps) and `GET /api/support/contacts/[id]/timeline` returning `linked` and `probableFeedback` separately, plus link/unlink endpoints. Changing this team-scoped setting requires team membership.
  - `d97812f`, merged in `6e30379`. `buildContactTimeline()` in `server/utils/support-timeline.ts` dedupes: a feedback item that is explicitly linked is excluded from `probableFeedback`, so it can never appear in both sections. Link creation locks the contact row and validates the target feedback is in the same team before inserting.
- [x] **SUP-01-6** Add `supportCompany` CRUD endpoints
  - `c3b3060`. Mirrors the contact CRUD conventions; `requireCompanyAccess` added to support-access.ts. `server/utils/list-cursor.ts` extracted so the cursor logic is shared with contacts rather than duplicated.
- [x] **SUP-01-7** Build `/support/contacts` list page (search, pagination, skeletons, error retry)
  - `04e9a8e`. Manual 300ms debounce (no external dep, matches the rest of the codebase), cursor-based Load more, reacts to team switches via the existing `veerify:active-team-changed` event.
- [x] **SUP-01-8** Build `/support/contacts/[id]` detail page: attributes, identities, timeline with visually distinct Linked vs Possible matches, one-click link, merge dialog
  - `04e9a8e`. Possible matches renders in a dashed amber-tinted panel with an explicit "not confirmed" caption — deliberately unmistakable, not merely different, from Linked. Verified end-to-end against a live dev server and database: created a contact, inserted a feedback row with a matching email, confirmed it surfaced as a probable match, linked it, confirmed it moved to Linked and vanished from Possible matches, unlinked, confirmed it reverted, then merged two contacts and confirmed backfill semantics. No browser preview was available in this environment, so this was verified via authenticated curl against the real API plus SSR HTML fetches of both pages — not a visual check.
- [x] **SUP-01-9** Register support contact routes in `server/utils/openapi.ts`
  - `e01ac73`. `openapi.ts` turned out to have no route registry (delta D-23) — hand-transcribed the 9 support path templates into `openapi.json.get.ts` instead, matching the source JSDoc exactly. Verified by fetching `/api/openapi.json` from a running server: valid JSON, all 9 paths present. Real fix (build-time JSDoc scanner, repo-wide) queued as SUP-X-3.

**Stage 01 complete.** All items SUP-01-1 through SUP-01-9 done.

## Support Platform — Cross-cutting

- [x] **SUP-X-1** Add a guarded Redis integration suite (delta D-15). Nothing currently exercises the Redis driver or the Lua rate-limit script against a real server — only the memory driver and fakes. Skip when no `REDIS_URL` is reachable, following the `test:e2e:if-available` pattern
  - `a751c6a`. `tests/integration/redis.test.ts` against real Valkey: cross-instance publish/subscribe, channel isolation, reconnect-and-resubscribe (via `CLIENT KILL TYPE pubsub`), rate-limit atomicity under 25 concurrent requests, window expiry, fail-open. Runs by default whenever Redis is reachable — not restricted to cloud/CI like the Playwright guard. All 6 pass against a real server.
- [x] **SUP-X-2** Gate `scripts/seed.ts` behind an explicit env flag (delta D-13). `yarn build` runs `postbuild` → seed, which creates `test@preview.local` / `password123` in whatever database it points at
  - Board entry was stale. `productionSeedBlockReason()` in `scripts/seed.ts` refuses to run when `NODE_ENV=production` with `ALLOW_PRODUCTION_SEED=true` as a deliberate override. Verified: blocks under both env vars, proceeds with the override set.
- [x] **SUP-X-3** (repo-wide, not support-specific) Build a build-time scanner that parses the `@openapi` JSDoc blocks already present on annotated endpoint files — auth, github, orgs, cron, system, teams, and support — and merges them into `server/api/openapi.json.get.ts`'s served `paths`, replacing the hand-maintained duplicate added for support in SUP-01-9 (delta D-23). Must run at build time: a request-time filesystem scan of `server/api/**/*.ts` would work in dev and self-hosted but produce an empty spec on Vercel, where only compiled output ships. Add `js-yaml` as a direct dependency — currently present only transitively via eslint.
  - `6d5a372`, merged in `03b7de3`. `scripts/openapi-scanner.ts` emits the checked-in `server/generated/openapi-routes.ts` before `build`, and `generate`; all 68 annotated route files produce 46 paths and 68 operations. Focused scanner/lifecycle tests and the full harness passed; the served production smoke check retained metadata, security, shared schemas, and support routes without request-time filesystem access.
- [x] **SUP-X-4** Restrict module enable/disable in the `/settings` Tools tab to team admins (delta D-28). The design initially deferred this because `teamMember.role` has `admin` and `member` with otherwise equivalent permissions, and `design.md` freezes those semantics. This is the first real differentiation of that column; the freeze remains about keeping _support_ permissions off `teamMember.role`, which is a separate question from workspace administration.
  - `97f7575`. The existing PUT admin guard is now reflected in the GET capability response and Settings Tools UI: members see read-only switches and an explanation, while admins retain mutations. Added API authorization coverage and a Playwright workflow that asserts no PUT is attempted by a non-admin view.
- [x] **SUP-X-5** Fix E2E specs that import `db` failing to collect under Playwright (delta D-33)
  - Root cause was **not** the browser/node export split first assumed — both consola builds export `createConsola`. Playwright resolves the **`require`** condition to `lib/index.cjs`, which assigns exports in a dynamic loop (`module.exports[key] = lib[key]`); `cjs-module-lexer` cannot see those, so the ESM named import fails and the whole spec file fails to collect, reported only as `No tests found`. Node and Nuxt resolve the `.mjs` build, so the app was never affected.
  - Fixed by giving the suite its own client, `tests/e2e/helpers/db.ts`, built from `pg` + the schema (which depends only on `drizzle-orm/pg-core`). No app module, and therefore no logger, enters the test process. **`logger.ts` deliberately untouched** — it is used app-wide and the CJS/ESM interop shape differs between builds, so changing it to suit a test runner risked breaking production logging.
  - **The three affected specs had never run.** Stage 01's cross-tenant isolation, concurrent-merge, and cursor-pagination criteria said "verified by E2E" and were enforcing nothing. All five tests now collect: 3 pass, 2 skip on absent fixture data.
  - Still open as a separate harness follow-up: `harness:verify` **skips** the E2E gate rather than failing it, so a broken spec file looks identical to a deliberately skipped suite. That is what let this hide for two stages.
- [x] **SUP-X-6** (repo-wide) `format:check` is not part of `yarn harness:verify`, and is unusable on Windows. Two separate problems: (1) the gate every stage validates against never runs `prettier --check`, which is how ~40 files drifted far enough for CI to fail on them; (2) `.prettierrc` sets no `endOfLine`, so with `core.autocrlf=true` every text file in a Windows working tree fails on line endings alone — 110 files locally, all false positives, since git stores LF and CI checks out LF. Verified: `npx prettier --check --end-of-line=auto .` passes repo-wide today, so there is no real drift right now. Fix is likely `"endOfLine": "auto"` in `.prettierrc` plus adding the check to `scripts/harness-verify.mjs`.
  - `0fbad79` and `7d3ed22`, merged in `70f1192`. Added the explicit `endOfLine: "auto"` policy, made `format:check` a named `harness:verify` gate and a required harness script, and normalized the 26 files reported by the gate. The integrated harness passed formatting, typecheck, 599 unit tests, lint (0 errors/206 existing warnings), Redis (6), and Postgres (114 with one guarded realtime skip); local broad E2E remained correctly guarded.

## Support Platform — Stage 04: Outbound replies

Completed stage; see `docs/plans/2026-08-11-support-platform/README.md`, `design.md`, and `deltas.md`.

**Historical note:** the two-agent split was initially proposed, not agreed. Its open questions were
resolved during implementation; see the retained design notes for the resulting decisions.

**Migration `0025`** belongs to SUP-04-3 and created **two** tables:
`supportOutboundDelivery` and
`supportDeliveryEvent`. It does **not** alter `supportEmailEvent` — delivery webhooks must not share that
table. Its key is one row per _email_, deliberately collapsing retries, whereas one outbound message
produces many delivery events (Delivery, Open, Bounce). Sharing it would swallow every event after the
first, **including the hard bounce**, which is exactly the silent failure acceptance criterion 6 exists to
catch. See `design.md` and `deltas.md` for retained design rationale.

**Narrowed by Stage 02:** `firstResponseAt` stamping and the immediate realtime
publish — acceptance criteria 7 and 8 — already shipped in `messages/index.post.ts`. SUP-04-4
preserved them.

- [x] **SUP-04-1** (agent 1) Extend `lib/email.ts` with an optional options bag (from, replyTo, cc, headers, attachments); confirm all existing call sites are unaffected. All 10 are inside `lib/email.ts` itself and pass exactly `{ to, subject, html, text }`, so the blast radius is contained. Also adds the outbound surface to `ChannelDriver`, which has none today — SUP-04-6 has nothing to call without it
- [x] **SUP-04-2** (agent 2) Add `lib/support-email.ts`: Message-ID generation, References chain assembly with trimming, quoted-history block, signature appending; unit tests for chain assembly
- [x] **SUP-04-3** (agent 1) Add `supportOutboundDelivery` (message id, payload/credential references, attempt count, status, lease, idempotency key, timestamps) and a bounded retry/claim worker. Reuse it for agent replies, auto-replies, and later CSAT/social sends (delta D-21)
- [x] **SUP-04-4** (agent 1) Wire `POST /api/support/conversations/[id]/messages` for `kind: 'outgoing'`: transactional optimistic insert plus outbox enqueue, immediate realtime publish, worker delivery-status update, and `firstResponseAt` stamping
- [x] **SUP-04-5** (agent 1) Enforce server-side that `kind: 'note'` never dispatches mail
- [x] **SUP-04-6** (agent 2) Implement per-inbox From/Reply-To/signature with a settings warning when the address is not provider-authorized
- [x] **SUP-04-7** (agent 2) Implement agent attachment upload via the existing presign flow with size cap and type allowlist
- [x] **SUP-04-8** (agent 1) Implement auto-reply with once-per-conversation, auto-response, `Auto-Submitted`, and per-contact rate-limit guards. All four ship together or auto-reply does not ship — it is the mail-loop vector
- [x] **SUP-04-9** (agent 1) Add `POST /api/support/delivery/[provider]` for delivery and bounce webhooks, keyed per event on the new `supportDeliveryEvent` table rather than `supportEmailEvent`; map to `deliveryStatus` and write an `activity` message on hard bounce
- [x] **SUP-04-10** (agent 2) Surface delivery status in the thread UI (pending, sent, failed, bounced) with a retry action on failure
- [x] **SUP-04-11** (agent 2) Add E2E coverage for the full round trip: inbound mail → agent reply → customer reply threads back
  - **Acceptance criterion 1 is not reachable from this suite.** "Same thread in Gmail _and_ Outlook" needs real mailboxes at both providers, and the stage doc says outright that Mailpit will not catch client-specific quirks. Verify by hand and record it as manual, or descope it deliberately — do not let a Mailpit assertion quietly stand in for it. **Descoped deliberately** — not asserted by `tests/e2e/support-outbound-reply.spec.ts`.
  - `tests/e2e/support-outbound-reply.spec.ts` written and typechecks/lints clean; **not executed this session** — no Docker, no reachable Postgres, no Postmark credentials on this box. Same "written but never executed" state SUP-03-14 was in; say so, don't let it read as verified.

## Support Platform — Stage 03: Inbound email

Completed stage; see `docs/plans/2026-08-11-support-platform/README.md`, `design.md`, and `deltas.md`.

**Webhook only** — the IMAP driver was dropped (delta D-29). Inbound is Postmark/Mailgun webhooks.

- [x] **SUP-03-1** Add `server/services/support-channels/` with `types.ts` and normalized `InboundMessage`; driver selection from `SUPPORT_CHANNEL_PROVIDER`
  - `3f65831` (agent 1), merged in `b5e8e80`. `InboundMessage` matches the agreed normalized-message contract. `rawHeaders` keys are lowercased by the drivers, which `isAutoResponse` also does defensively — harmless overlap.
  - A **compile-time assertion** now lives in `tests/inbound-threading.test.ts` proving `InboundMessage` satisfies the structural `ThreadableMessage` that `resolveThread` takes. Nothing calls `resolveThread` with one until SUP-03-4, so without it the seam between the two agents would go unchecked until integration — the exact way Stage 02's deep-link bug got in.
- [x] **SUP-03-2** Implement the Postmark webhook driver with signature verification and payload normalization; unit tests against captured fixtures
  - `3f65831` (agent 1).
- [x] **SUP-03-3** Implement the Mailgun webhook driver with signature verification and payload normalization
  - `3f65831` (agent 1).
- [x] **SUP-03-4** Add `supportEmailEvent` claim/replay state and `POST /api/support/inbound/[provider]` (verify → atomic claim → archive raw → parse → resolve inbox → resolve contact → thread → persist → publish → mark processed); per-inbox rate limiting
  - `fc24223` (agent 1). Non-error outcomes all return 200 with a `reason` (`duplicate-delivery`, `no-matching-inbox`, `support-disabled`, `auto-response`, …) so a provider never retries forever. Carries **migration 0024** dropping `NOT NULL` from `supportEmailEvent.inboxId` — correct and necessary (delta D-35): the event is claimed as soon as the signature verifies, before parsing reveals the inbox, and mail to an unrecognised address never resolves to one. That `NOT NULL` was a defect in my SUP-02-1 schema.
- [x] **SUP-03-5** Implement threading resolution (Message-ID/References, then thread key, then bounded subject+contact fallback); unit tests including the never-merge-across-contacts case
  - `server/utils/inbound-threading.ts`. Header matches are inbox-scoped but deliberately **not** contact-scoped — a CC'd participant replying is a different contact on the same thread. The subject heuristic is fenced four ways (same inbox, same contact, open/pending, 7-day window); the contact scope is what stops two customers mailing "Invoice question" landing in one conversation. 13 unit tests on the exported `normalizeSubject` (stacked prefixes, `Re[2]:`, localised AW/WG/SV/RES, and "Refund request" surviving a naive prefix strip) plus 10 against real Postgres.
  - Takes a structural `ThreadableMessage` rather than importing `InboundMessage`, so `server/utils` takes no dependency on `server/services/support-channels`. An `InboundMessage` satisfies it, so the pinned call site compiles unchanged — **flagged for Agent 1** rather than changed silently.
- [x] **SUP-03-6** Implement reply-quote and signature stripping for Gmail/Outlook/Apple Mail; retain the raw body in metadata; unit tests against fixtures
  - `server/utils/inbound-content.ts`. Cuts at the **earliest** quote marker, handles the wrapped Gmail attribution clients emit, Outlook's divider and its no-divider `From:/Sent:` block, localised dividers, and forwarded blocks; then drops trailing `>` lines and an RFC 3676 signature. Falls back to flattened HTML when there is no text part. `rawBody` always returns the untouched input, so a bad strip is recoverable from the record rather than data loss — and if a strip would empty the message, the heuristics are assumed to have misfired and the full source is kept.
- [x] **SUP-03-7** Implement inbound HTML sanitization with a strict allowlist and sandboxed-iframe rendering in the thread pane
  - Both layers `design.md` requires. `server/utils/inbound-sanitize.ts` uses **`sanitize-html`** rather than a hand-written allowlist — the risk is not parsing HTML, it is the bypass tail (`javascript:` behind entity encoding, svg/math foreign content, mXSS, CSS `expression()`), which a regex sanitizer loses to. `SupportMessageHtml.vue` renders `bodyHtml` in an iframe with `sandbox=""` (no `allow-scripts`, no `allow-same-origin`), never `v-html`.
  - **Adds `sanitize-html` as a direct dependency** — the first dependency change this stage. `package.json`/`yarn.lock` are shared with Agent 1; noted in case of a lockfile conflict at merge.
  - Two real policy gaps the tests caught: `transformTags` added `rel`/`target` but `allowedAttributes` filtered them back out; and `allowedSchemes` only governs URLs that _have_ a scheme, so a relative `/settings` href survived — which in the agent UI resolves against our own origin, turning a hostile email into a link into the authenticated app. Relative hrefs are now dropped and the text kept.
  - `img` is blocked: a remote `src` is a tracking pixel firing when an agent opens a ticket, leaking their IP. Inline images arrive by `Content-ID` and need `cid:` rewriting to our storage — a deliberate decision for **SUP-03-8**, not something to allow blindly here. 18 unit tests.
- [x] **SUP-03-8** Implement attachment ingest to storage with inline `Content-ID` mapping and a per-message size cap
  - `7672969` (agent 1). Crosses into `server/utils/inbound-sanitize.ts` (my file) to allow `<img>` — **reviewed carefully, and correct**: the transform drops any `src` that is not `/api/support/attachments/<id>`, anchored at both ends so `https://evil/api/support/attachments/x` and path traversal both fail. The route it points at is genuinely access-checked via `requireConversationAccess`, plus `nosniff`, `Content-Disposition: attachment` for non-inline, and a strict CSP — so a guessed id returns 403, not another tenant's file. My tracking-pixel test still passes, confirming remote `src` is still dropped.
- [x] **SUP-03-9** Implement auto-response detection (`Auto-Submitted`, `X-Autoreply`, null return-path) so bounces do not reopen or loop
  - `server/utils/inbound-autoresponse.ts`. Biased toward false negatives on purpose: a missed auto-reply is one junk message an agent deletes, a false positive silently discards a real customer email. Matches `Auto-Submitted != no`, the `X-Autoreply` family, `X-Auto-Response-Suppress`, a null return-path, and `Precedence: auto_reply` — but **not** `bulk` or `list`, which customers forward routinely.
- [x] **SUP-03-10** Honour the team's Support module switch: if `teamModuleSettings.supportEnabled` is false for the resolved inbox's team, record the event and return 200 without creating a conversation (delta D-32, moved from SUP-02-13)
  - `fc24223` (agent 1). Returns 200 with `reason: 'support-disabled'`.
- [x] **SUP-03-11** Implement contact and CC-participant resolution from `From` and `Cc`
  - `fc24223` (agent 1), in `server/utils/inbound-contacts.ts`.
- [x] **SUP-03-12** Implement product attribution on conversation creation from the matched `supportInboxAddress.projectId`, never overwriting an existing conversation's product
  - `fc24223` (agent 1).
- [x] **SUP-03-13** Build the inbox channel configuration UI on `/support/settings` with provider setup, the receiving-address list with per-address product mapping, forwarding address, and a connection test
  - **Narrowed deliberately — see delta D-34.** Provider selection and the webhook signing secret are _deployment env vars_ (`SUPPORT_CHANNEL_PROVIDER`, `SUPPORT_POSTMARK_WEBHOOK_USER/PASSWORD`, `SUPPORT_MAILGUN_SIGNING_KEY`), not per-inbox settings. A provider dropdown would imply a choice that does not exist; a secret field would either do nothing or push a webhook credential into `supportInbox.channelConfig`, which **any team member can read and edit** — a security regression traded for a form that looks finished.
  - Built `GET /api/support/channel-status` + a read-only Channel card: selected provider, whether its driver resolves, whether credentials are present, the **names** of missing env vars (never values), the webhook URL to register, and the address to point MX/forwarding at. The receiving-address list with product mapping already shipped in SUP-02-14.
  - More useful than the specified connection test: the realistic failure is a deployment with the provider set but credentials unset, where inbound mail is rejected silently. The card reads "Not receiving mail" and names what to set. Verified live — 401 unauthenticated, and `credentialsConfigured: false` with both Postmark vars named on this dev box.
  - **Known duplication:** `REQUIRED_ENV` hard-codes each provider's variables; that belongs on `ChannelDriver` as `isConfigured()`. `server/services/support-channels/**` is Agent 1's territory this stage, so it was flagged rather than edited — adding a provider currently means updating the map too.
- [x] **SUP-03-14** Add E2E coverage: inbound mail creates a ticket, a reply threads onto it, a duplicate delivery does not double it
  - Spec at `tests/e2e/support-inbound-email.spec.ts` (agent 2), **fixed and executed by agent 1** in `a6e58f5`.
  - The spec as first written was wrong, and the bug was mine: `supportEnabled` defaults to **false** for every team (delta D-31, my decision), and SUP-03-10 correctly honours it by recording the event, returning 200, and creating nothing. So the spec asserted a conversation was created while exercising the path designed to create none. It could not have been caught without running it — which is exactly why it shipped marked NOT YET EXECUTED rather than checked off. Agent 1 diagnosed it by replaying the spec's own API calls by hand, since its `finally` deletes the fixtures.
  - The fix switches the module on first and **restores the previous value in `finally`** — the seed team is shared with every other spec, so leaving Support enabled would silently change what they exercise.
  - **Verification is agent 1's, not independently re-run here**: they report this spec passing and the full Playwright suite at 37 passed / 1 skipped / 0 failed, the skip being the pre-existing local-storage-only upload test. Agent 2 could not re-run it — the dev server would not finish a cold start, single files taking 280s+ under disk contention.

## Support Platform — Stage 02: Inbox + conversation core

Completed stage; see `docs/plans/2026-08-11-support-platform/README.md`, `design.md`, and
`deltas.md`. Integration branch is **`support-platform`**.

UI and configuration model settled 2026-08-14 (deltas D-26, D-27, D-28). Two surfaces, deliberately
separate: the **agent workspace** (`/support`, team-scoped, this stage) and the **customer entry point**
(per-product, public board, deferred to Stage 10).

- [x] **SUP-02-1** Add inbox and conversation tables to `server/database/schema/support.ts` with all indexes, including `supportInboxAddress` and the nullable `conversation.projectId`; generate migration
  - `019cf71`, merged `21ec059`. `supportInbox`, `supportInboxAddress`, `supportInboxMember`, `conversation` (with `projectId`), `supportCounter`, `conversationMessage`, `conversationAttachment`, `conversationParticipant`, `supportTag`/`conversationTag`, `supportEmailEvent` — 11 tables, 22 FKs, 27 indexes, migration `0022_lowly_machine_man.sql`. FK actions verified against `design.md` directly from the generated SQL (`restrict` on `conversation.inboxId`/`contactId`, `cascade` on team-owned rows, `set null` elsewhere). `design.md` had no column/index spec for `supportTag`/`conversationTag` beyond one line — filled in following the file's existing conventions; flagged for confirmation when the tag endpoints are built.
- [x] **SUP-02-2** Extend `server/utils/support-access.ts` with `requireInboxAccess`, `requireConversationAccess`, `resolveInboxByAddress`; unit tests including the team-admin bypass
  - `requireInboxAccess`: 404 if the inbox is missing, else allow on `supportInboxMember` row OR `teamMember.role === 'admin'` on the inbox's team (checks membership first, only queries team-admin if that misses). `requireConversationAccess` resolves the conversation then delegates to `requireInboxAccess` on its `inboxId`. `resolveInboxByAddress` matches `supportInboxAddress.address` case-insensitively and returns `{ inbox, address }` (not just the inbox) so Stage 03 gets the matched address's `projectId` for free without a second query; returns `null` on no match rather than throwing, per the stage doc's "don't 404 a mail provider" requirement. 21 unit tests in `tests/support-access.test.ts`, same queued-select stub pattern as the Stage 01 tests.
- [x] **SUP-02-3** Replace the unconditional deny branch for `inbox:`/`conversation:` in `server/utils/realtime-channels.ts` with real access checks; update `tests/realtime-channels.test.ts` (delta D-04)
  - `ChannelAuthDeps` gained `canAccessInbox`/`canAccessConversation`; the real implementations wrap `requireInboxAccess`/`requireConversationAccess` and collapse their 404/403 split to a boolean — that distinction is API-facing detail, not useful at subscribe time. 6 new tests; `yarn test` (170 tests), typecheck, and lint (0 errors) all green afterward.
- [x] **SUP-02-4** Implement `displayId` allocation via `supportCounter` with `SELECT … FOR UPDATE`; concurrency test with 100 parallel inserts
  - `server/utils/support-counter.ts` exports `allocateConversationDisplayId(tx, teamId)`, taking the transaction as a parameter — it must run inside the same transaction as the conversation insert, so the counter row's lock covers both writes. Existing-row path: `SELECT … FOR UPDATE` then `UPDATE … + 1`, matching the pattern already used in `contacts/[id]/merge.post.ts`. Bootstrap path (no counter row yet): `INSERT … ON CONFLICT DO NOTHING` claims `displayId` 1 outright; a transaction that loses that race falls through to the same `SELECT … FOR UPDATE` path, which Postgres blocks on until the winner commits, so it can't observe a half-written row. 4 unit tests against a hand-rolled fake `tx` (function takes `tx` as a parameter, so no module mock was needed) plus a new guarded Postgres integration test (`tests/integration/support-counter.test.ts`, `yarn test:integration:postgres:if-available`) that runs 100 real concurrent `db.transaction()` calls against a fixture team and asserts the results are exactly `{1..100}` with the counter row landing on 101 — verified live against `docker compose -f docker-compose-dev.yml up -d db`. Added a second dependency guard (`scripts/run-postgres-integration-if-available.mjs`) alongside the Redis one rather than folding into it, since a machine could have one dependency but not the other; both guards now target only their own file under `vitest.integration.config.ts` instead of the whole `tests/integration/` glob. Wired into `harness:verify` and `AGENTS.md`.
- [x] **SUP-02-5** Add inbox CRUD + membership endpoints
  - `GET/POST /api/support/inboxes`, `GET/PUT/DELETE /api/support/inboxes/[id]`, `GET/POST /api/support/inboxes/[id]/members`, `DELETE /api/support/inboxes/[id]/members/[memberId]`. No pagination on the list endpoint — a team's inboxes are a short settings list, not an open-ended feed, unlike contacts/companies. The creator is added as a `supportInboxMember` with role `admin` in the same transaction as inbox creation — otherwise a non-team-admin creator would create an inbox they immediately have no access to. Adding a member requires the target `userId` to already be a `teamMember` of the inbox's team (400 otherwise); who may call the add/remove endpoints is gated only by general inbox access (any role, or the team-admin bypass) — the stage doc does not specify finer-grained RBAC here, matching this stage's team-membership-only permission model elsewhere (delta D-28). Delete added `isForeignKeyViolation` to `support-errors.ts` (mirrors `isUniqueViolation`'s `.cause`-unwrapping) to turn the `conversation.inboxId` restrict FK into a clean 409 rather than a 500. PUT's `defaultAssigneeUserId` and `projectId` are validated same-team before write, matching the contact/company pattern. Channel/provider fields (`emailAddress`, `channelConfig`, auto-reply) are intentionally not in the PUT body — Stage 03 owns those per the stage doc. No unit tests per endpoint file, matching the existing convention for `companies`/`contacts` (covered by E2E once UI exists, SUP-02-17); instead verified live against a running dev server and real Postgres: full inbox lifecycle, duplicate-slug 409, cross-tenant 403, member add/duplicate-409/remove/access-revoked cycle, and the FK-restrict-delete 409 path (confirmed by hand-inserting a fixture conversation row, since conversation CRUD is SUP-02-7).
- [x] **SUP-02-6** Add receiving-address endpoints with per-address product mapping and same-team `projectId` validation
  - `GET/POST /api/support/inboxes/[id]/addresses`, `DELETE /api/support/inboxes/[id]/addresses/[addressId]`. Address is normalized to lowercase on write (zod `.toLowerCase()`), matching `resolveInboxByAddress`'s case-insensitive read — otherwise two rows differing only by case could both silently claim the same inbound mail. `isPrimary` is treated as exclusive per inbox: setting it on one address clears it on the inbox's others in the same transaction; `design.md` doesn't specify this, it's the self-consistent reading of "primary" implying one, flagged here for confirmation like the SUP-02-1 tag-column gap. `projectId` validated same-team before write; global unique-address conflict caught via `isUniqueViolation` → 409. Verified live: case-insensitive duplicate 409, primary-exclusivity across two addresses, cross-team `projectId` 400, delete, and — since this was `resolveInboxByAddress`'s first exercise against real data — a direct call confirming it resolves the correct inbox+address case-insensitively and returns `null` cleanly on no match.
- [x] **SUP-02-7** Add conversation list/create/get/patch endpoints with filters (including product) and cursor pagination; emit `activity` messages on every status, priority, assignee, and product change
  - List/create landed as WIP from a second concurrent session; detail, patch, and the activity wiring completed here. Change detection is extracted as the pure `diffConversationPatch()` in `server/utils/conversation-activity.ts`, following Stage 01's `contact-merge.ts` pattern, so absent-vs-explicit-null, no-op patches, and `resolvedAt` stamping are unit-testable without a database — 19 tests. Activity rows are written in the same transaction as the update they describe. Subject is updatable but deliberately emits no activity message (renaming a ticket is not an operational event); `design.md` names only status/priority/assignee, and product was added by delta D-27. Assignee and product are validated as same-team before write — a foreign key proves existence, not tenancy. Two judgment calls flagged for confirmation, both undocumented in `design.md`: activity messages are `isPrivate: true` (so Stage 10's portal cannot surface them), and `resolvedAt` is cleared on reopen so a reopened-then-resolved ticket measures from its second resolution.
- [x] **SUP-02-8** Add message, participant, and tag endpoints; publish thin realtime envelopes on `conversation:` and `inbox:` for every write
  - `c8bc29d` (agent 1), merged in `7ffa2fb`. Messages GET/POST, participants POST/DELETE, conversation tags GET/POST/DELETE, and team tag CRUD. Reuses the existing `publishConversationEvent()` rather than adding a second publisher. Unblocks the thread pane in SUP-02-9, which had been surfacing its error state against a 404 until this landed.
- [x] **SUP-02-9** Build the `/support` three-pane UI: inbox switcher, filtered conversation list, thread pane rendering all four message kinds, contact drawer
  - `pages/support/index.vue` plus five components under `components/support/`. Note rendering uses five independent signals (not a bubble at all, amber dashed card, uppercase "Internal note" label, lock icon, "only visible to your team" caption), reusing the "unconfirmed" visual language from Stage 01's probable-matches panel — acceptance criterion 4 is a functional requirement, not styling. Realtime refetches on `inbox:<id>`/`conversation:<id>` envelopes rather than trusting their contents. **The messages endpoint (SUP-02-8, Agent 1) does not exist yet**, so the thread pane currently shows its error-with-retry state; it starts working when that lands, with no change here. Composer deliberately omitted — SUP-02-10. Fixed a `no-dynamic-delete` lint error in the contact cache; the replacement `'error'` sentinel also stops a legitimately-null contact being refetched on every render.
- [x] **SUP-02-10** Build the composer with an unmistakable reply/note toggle; messages stored only, not sent, in this stage
  - `components/support/SupportComposer.vue`, filling the slot the thread pane already reserved. Mode is signalled five ways — container tint, tab styling, placeholder, caption ("Only your team will see this" vs "Visible to the customer"), and the submit button ("Add internal note" vs "Send reply") — matching the note styling in `SupportMessageItem`. Redundant on purpose: acceptance criterion 4 calls posting a note as a public reply the worst failure in a support tool.
  - Draft **and** mode reset when the selected conversation changes, so a note draft cannot follow the agent into another ticket. Mode persists after a successful post (agents add notes in runs) — safe because the strip stays visibly amber.
  - Server-side, `isPrivate` is derived from `kind` and never read from the body (SUP-02-8), so a client cannot post a note that renders as public.
  - Verified the contracts my UI had been written against before Agent 1's endpoints existed — messages GET/POST and tags GET all match on params, response envelope, and ordering. Cleared two now-stale "this endpoint may not exist yet" comments.
- [x] **SUP-02-11** Rename the existing `Support` sidebar group to `System`; add a real `Support` group with Inbox and Contacts; add `/support` to `protectedRoutes`
  - `d2dbf42`. Rename covers both the label and the backing array (`supportItems` → `systemItems`). New Support group sits inside the `hasActiveOrganization === true` block, so it does not render for personal accounts. `/support` turned out to be **already** in `protectedRoutes` from earlier work, so no middleware change was needed. No E2E selector referenced the old group label — the specs use `a[href=…]` and role selectors — so no test churn. `Roadmap`/`Changelog` deliberately left hardcoded `disabled: true`; that is Technical Debt #11 and belongs to SUP-02-12. **Transient state on the integration branch:** the Inbox link points at `/support`, which does not exist until SUP-02-9 lands.
- [x] **SUP-02-12** Add the per-team Tools tab to `/settings` with module toggles driving sidebar visibility, replacing the hardcoded `disabled: true` Roadmap/Changelog placeholders. Team membership only — no `teamMember.role` check (delta D-28)
  - `teamModuleSettings` table (migration `0023`) in its own `server/database/schema/teams.ts`, not in `supportTeamSettings` — see delta D-31. `GET/PUT /api/teams/[teamId]/modules`, team membership only. The PUT upserts with defaults filled in, so a partial write against a team with no row cannot silently disable the fields it omitted. `SettingsTools.vue` is the tab; the sidebar reads the flags and refetches on `veerify:active-team-changed` and a new `veerify:team-modules-changed` event.
  - **Only partially delivers "replacing the hardcoded `disabled: true` placeholders", and deliberately so.** `pages/roadmap` and `pages/changelog` **do not exist** — the entries are placeholders for unbuilt dashboard pages, not feature-gated links, so un-disabling them would produce links to a 404. The toggle now controls whether each placeholder is _advertised at all_ (both default off, so they vanish for everyone by default), but they stay `disabled` when shown. Fully closing Technical Debt #11 requires building those pages or deleting the entries; see the updated note there.
  - `feedbackEnabled` defaults **true** so existing teams see no change on deploy; `supportEnabled` defaults **false**, so the Support group SUP-02-11 added is now opt-in. Updated the E2E spec that asserted Roadmap/Changelog render as visible disabled buttons, and added one covering the Support group's default-off state.
- [x] **SUP-02-13** Implement module disable semantics: hide nav and stop inbound processing while preserving conversations and contacts
  - **Split — everything buildable in Stage 02 is done; the rest moved to Stage 03 (delta D-32).** Hiding the nav shipped with SUP-02-12: the sidebar reads `teamModuleSettings` and the Support group disappears when `supportEnabled` is false. Preserving data needed no work — the disable path is a boolean on a settings row and touches no conversation tables.
  - **"Stop inbound processing" was not buildable here:** there is no inbound processing until Stage 03. A guard written now would sit against a code path nothing exercises and could not be tested until that stage — the same way `isUniqueViolation()` was silently wrong for weeks (delta D-24). It was carried into inbound implementation with its own acceptance criterion: record the event, return 200, create no conversation, and never 404 (a mail provider would retry forever).
- [x] **SUP-02-14** Build `/support/settings` with inbox name, signature, agent membership, and the receiving-address list with product mapping
  - `bbc2b7d` (agent 1), merged in `7ffa2fb`.
- [x] **SUP-02-15** Add `conversation_assigned` and `conversation_mention` notification types and preference toggles
  - `24cc1a6` (agent 1), merged in `7ffa2fb`. Extends the existing notification infrastructure — no parallel system, no migration (preferences already live in `user.settings` jsonb). Trigger point wired into `conversations/[id].patch.ts`, skipping self-assignment.
  - **Integration bug found and fixed on merge** (`bc4a635`): the notification links to `/support?conversationId=…` and the key was correct — it matches what `/support` writes on selection — but the page only read `inboxId` back on load, never `conversationId`. Following the notification landed on `/support` with the first inbox open and the assigned conversation _not_ selected. Each side was right in isolation; it only broke where they met. Neither agent could have caught it alone.
- [x] **SUP-02-16** Register support inbox and conversation routes in the OpenAPI spec (hand-transcribe into `openapi.json.get.ts` until SUP-X-3 lands)
  - `728311f` (agent 1), merged in `7ffa2fb`. Still the hand-maintained duplicate that delta D-23 describes; SUP-X-3 remains the real fix.
- [x] **SUP-02-17** Add E2E coverage: create conversation, reply, add note, change status, verify activity message and live update
  - `tests/e2e/support-conversation-flow.spec.ts`. Covers the full agent flow: create a conversation (asserting a real `displayId` from `supportCounter`), post a reply, post an internal note, change status, and confirm the change rendered into the thread as an `activity` message from the same ordered query. Also asserts `isPrivate` is **false** on the reply and **true** on the note — the server derives it from `kind`, so this tests the guard rather than what the client asked for — and that re-sending an unchanged status appends no phantom activity message.
  - **The spec is written but could not be executed**, because of a pre-existing blocker (delta D-33, queued as SUP-X-5): any Playwright spec importing `db` dies at collection on a `consola`/`createConsola` export-condition mismatch. Stage 01's `support-contact-timeline.spec.ts` fails identically, so this is not new. **Every assertion in the spec was instead verified by hand against a live dev server and database** — create, reply, note, status change, activity body text, sender kind, and the no-op guard all confirmed, then the test data removed. So the behaviour is verified; the automated spec is not yet proven runnable.
  - **Not covered:** acceptance criterion 1's realtime half — two agents in two browsers on two app instances, one replying and the other seeing it without a refresh. That needs two app instances and a shared broker, which this suite cannot stand up. Left explicitly open rather than pretended.

## Support Platform — MVP deployment readiness

Current priority: verify and deploy the implemented support workflow; advanced reporting is deferred.
Plan: `docs/plans/2026-09-21-coolify-deployment.md`. No production cutover is implied by local work.

- [x] **MVP-DEP-1** Implement and test a shared verified database TLS policy for runtime, migrations, and domain backfill while retaining explicit local non-TLS setup
  - Shared verified TLS policy implemented in `dc104fb` / `ab39787`; independent Luna review passed, including the Drizzle Kit host-credentials fix. The runtime client accepted a temporary local CA, rejected the certificate without it, and used plaintext only with explicit `disable`. The built migrator also rejected the untrusted certificate, then applied all migrations and ran the backfill over verified TLS against a disposable Postgres 17.5 database. Hosted-provider trust remains a staging gate.
- [x] **MVP-DEP-2** Audit container/runtime readiness and record a minimal actionable launch checklist
  - Local image `veerify:mvp-local-smoke-c73effb` built successfully without build-time database access. Inspected runtime image: 436 MB, non-root `nuxt`, port 3000; verified TLS helper, Drizzle config, backfill script, and all 45 SQL migration files are present. The image's explicit migration/backfill command succeeded against a disposable TLS database; after that operation, the container started and `/login` returned HTTP 200 using the same verified TLS database connection. Coolify runtime and real storage/mail settings remain to be verified in staging. Set paired Nuxt runtime overrides and direct `MAIL_FROM` used by support fallbacks.
- [ ] **MVP-DEP-3** Verify real inbound/reply/delivery-webhook flow and private attachments in isolated staging
  - Needs: isolated staging services and test provider access; never substitute mocked tests for real-provider evidence.
- [x] **MVP-DEP-4** Remove or clearly disable sample analytics on `/reports` before launch, without building new reporting features; verify with Playwright
  - Replaced fabricated data and inert controls with an unavailable notice, preserving login protection. Commit `3154f6e`; independent review passed, focused production-preview Playwright 2/2, integrated harness passed.
  - Combined TLS/UI production-preview rerun passed 2/2; reports notice visually inspected. General E2E harness guard skipped (not cloud/CI, force unset, configured DB absent); existing two-process realtime integration skipped without `DATABASE_URL`.

## Support Platform — Stage 09: Reporting execution

Plan: `docs/plans/2026-08-11-support-platform/stage-09-delivery-plan.md`.
Existing schema/calendar/status-event/CSAT foundations are implemented. The full reporting stage
remains incomplete. The first wave is integrated and verified. Remaining reporting waves are
deferred out of MVP by user direction, not launch blockers; do not dispatch their workers.

- [x] **SUP-09-1** Add strict local-calendar reporting range validation, with DST, skipped dates, defaults, and bounded ranges
- [x] **SUP-09-2** Add tenant-scoped daily created/resolved/reopened volume reads and transactional recomputation, with real-Postgres concurrency coverage

Wave 1 evidence (2026-09-22): commits `7da2e12` and `8612896`, independent spec/quality reviews,
and sequential integration harness passes. Combined result: 701 unit, 6 Redis, 133 Postgres tests
passed; Playwright skipped by local-environment guard and the two-process realtime test skipped
without `DATABASE_URL`. No reports API, UI, scheduler, or historical-coverage claims are added yet.

Coolify staging/cutover planning: `docs/plans/2026-09-21-coolify-deployment.md`. Deployment execution
is separate from this reporting wave; live migration and production cutover have not occurred.

## Support Platform — Stage 05A: Agent speed (MVP)

Completed stage; see `docs/plans/2026-08-11-support-platform/README.md`, `design.md`, and `deltas.md`.
Integration branch is **`support-platform`**, not `main`. Scope is fixed for a 1–3 agent team; do not
restore deferred Stage 05 features.

- [x] **SUP-05A-1** Implement claim, auto-claim on first `outgoing` reply (notes excluded), unassign, and assign-to-another-agent, each writing an `activity` message; reopen preserves assignee
  - `20df161`, `b94c2e7`, merged in `c02e2d2`. Explicit Claim uses a conditional transaction so concurrent claimers cannot overwrite the winner and only one assignment activity is written. Outgoing replies auto-claim unassigned conversations in their message transaction; notes never claim, existing owners are never stolen, and inbound reopen preserves the assignee. The header supports Claim, handoff, and release, with real-Postgres concurrency coverage and forced Playwright coverage for composer auto-claim plus dropdown handoff/release.
- [x] **SUP-05A-2** Add per-user conversation read state with the handled-ness supersede rule, manual mark-unread, and unread badges on `Unassigned` and `Assigned to me`
  - `b411689`, `c9b5f18`, `53e372f`, `d198a00`, merged in `a570a1d`. Added per-user `conversationReadState` cursors and generated migrations `0030`/`0031`, handled-ness-aware unread derivation, assignee-only incoming invalidation, manual mark-unread, visible unread rows, and the two required queue badges. Read/inbound operations serialize on the conversation row; cursors are monotonic and future-timestamp safe; missing rows use structured 404 errors. Focused real-Postgres coverage is 9/9 and forced Chromium coverage is 2/2. Full integrated harness passes with 585 unit, 6 Redis, and 115 Postgres tests; broad E2E is guard-skipped locally when not forced.
- [x] **SUP-05A-3** Implement the four fixed views with `Unassigned` as the landing view
  - `f8ea7c1`, `5da3d57`, merged in `b7ecf4b`. Replaced support navigation filters with exactly Unassigned, Assigned to me, Resolved, and All; Unassigned is the default and inbox changes reset the view. Added `view` API filtering while preserving existing explicit filters, static OpenAPI docs, second-inbox reset coverage, and corrected affected tag-permission E2E coverage. Integrated harness passes 585 unit, 6 Redis, and 115 Postgres tests; focused fixed-view/API-doc/permissions Chromium passes 4/4. Broad E2E is guard-skipped locally when not forced.
- [x] **SUP-05A-4** Implement local draft persistence keyed by `(conversationId, mode)` that restores composer mode, clears on send, and shows an unsaved-draft indicator in the list
  - `8ae0c2f`, `716928c`, merged in `96faf33`. Reply and note drafts coexist in client storage under separate `(conversationId, mode)` keys; mode restores with its draft; successful sends clear only the submitted draft (including delayed in-flight sends), failed sends retain it, and rows show an unsaved Draft marker. Focused draft/support Chromium passes 8/8; integrated harness passes 585 unit, 6 Redis, and 115 Postgres tests, with broad E2E guard-skipped locally when not forced.
- [x] **SUP-05A-5** Add the team-scoped `cannedResponse` table (no `inboxId`) + CRUD + `/shortcode` insert-at-cursor with `{{contact.name}}` and `{{agent.name}}`
  - `e85e0ee`, merged in the Stage 05A integration merge. Added generated migration `0032_brave_wolf_cub`, team-scoped CRUD with strict validation and unique-shortcode conflict handling, settings management for team members, and reply/note composer insertion that preserves surrounding text, replaces an active slash token, and substitutes only the two approved variables. Full harness passes with 592 unit, 6 Redis, and 115 Postgres tests; focused canned-response Chromium passes 2/2. Broad E2E is guard-skipped by default locally when not forced; forced focused coverage passed with the required test secrets and seeded Postgres.
- [x] **SUP-05A-6** Implement global scoped search over `displayId`, subject, and contact name/email; no `conversationMessage` access
  - `ceb8405`, merged in the Stage 05A integration merge. Added global current-inbox search that bypasses the selected fixed view, matches subject/contact fields by substring and bare numeric display IDs exactly, preserves URL/deep-link state, and never touches `conversationMessage`. Full harness passes with 593 unit, 6 Redis, and 115 Postgres tests; focused search Chromium passes 1/1. Broad E2E is guard-skipped by default locally when not forced.
- [x] **SUP-05A-7** Add keyboard shortcuts scoped to `/support` with a `?` help overlay — build last
  - `bcf0255`, merged in `c461222`; review fixes `f929fc8`, `372ad4e`, merged in `5161226`. Added support-scoped `j/k/r/n/c/e//?` handling over the visible list, composer mode focus, claim/resolve actions, search focus, and a dismissible help overlay. Editable fields and controls are protected, in-flight claim/resolve mutations are deduplicated, and focused Chromium coverage passes 1/1. Full integrated harness passes with 596 unit, 6 Redis, and 115 Postgres tests; broad E2E is guard-skipped locally without `PLAYWRIGHT_FORCE=1`/explicit PG variables.
- [x] **SUP-05A-8** Add E2E coverage: reply auto-claims, note does not, draft restores its own mode, search finds a resolved conversation from another view
  - `074e635`, review-strengthening `ca892cb`, merged in `22f85bf`. Added three deterministic Chromium acceptance workflows covering persisted note/reply assignment and message kinds, independent reply/note drafts, and resolved-conversation global search from another fixed view with exact deep-link/view/input hydration after reload. Focused Chromium passes 3/3; final harness passes with 596 unit, 6 Redis, and 115 Postgres tests. Broad E2E is guard-skipped locally without `PLAYWRIGHT_FORCE=1`/explicit PG variables.

## Support Platform — Custom sending domains

Branch `feat/custom-sending-domains`. Design: `docs/plans/2026-10-22-custom-sending-domains/design.md`. Delta: D-37.

- [x] **WP1** Data model, rules and authorization core (`lib/support-sending-domains.ts`, `server/utils/sending-domains.ts`, migration `0055`)
- [x] **WP2** Provider adapters (`server/services/sending-domains/`: mailgun/Frogmail, postmark list-only, fake)
- [x] **WP3** Team API, background poller and scheduler wiring
- [x] **WP4** Enforcement points, platform forwarding addresses and inbound routes
- [x] **WP5** Settings UI (domains card, DNS table, From picker) and Playwright coverage
- [x] Integration: `.env.example`, `docker-compose.yml`, `docs/deployment-mail.md`, delta D-37, Frogmail `X-Frogmail-Error` codes and contested-domain handling
- [ ] Backfill script `scripts/backfill-sending-domains.ts` (dry run by default); run it before enabling `team` policy
- [ ] Staging acceptance against a real Frogmail with a test zone: add a domain and publish records; Verified within one poll; a reply is delivered with DKIM aligned; a second team is refused for the domain and its subdomain; forwarding to the platform address creates a ticket in the right inbox and product; delete cleans up Frogmail (`frogmail_dns_cleanup`); with direct receiving enabled by an operator, the route is created and inbound works
- [ ] Production rollout: issue the separate `domains:*` Frogmail key, run the backfill, set `SUPPORT_SENDING_DOMAINS_ENABLED=true`, and watch `support.sending_domain.blocked` and `support.delivery.failed` for 48 hours
