# Email-domain self-signup Implementation Plan

> **Note:** This is the original implementation plan, kept for history. Review changed several parts (block clearing
> by member id, app-owned invitation accept under the workspace + per-user locks, `notifyUser` for notifications).
> The spec (`docs/superpowers/specs/2026-12-07-email-domain-self-signup-design.md`) and the code are authoritative.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Workspace owners/admins claim email domains; verified new users on a claimed domain join the workspace as members with one click on `/onboarding`, with an optional admin notification.

**Architecture:** Pure rules in `server/services/organization-signup-domain-rules.ts`, DB work in
`server/services/organization-signup-domains.ts` (claiming, settings) and inside `organization-membership.ts` (join,
removal block) so every membership change keeps using the workspace row lock. Thin H3 routes under
`/api/orgs/[slug]/signup-domains` and `/api/onboarding/*`. Options-API UI in Workspace settings → Members and on
`/onboarding`.

**Tech Stack:** Nuxt 3, Drizzle (Postgres), Better-Auth 1.5 organization plugin, Vitest, shadcn-vue.

**Spec:** `docs/superpowers/specs/2026-12-07-email-domain-self-signup-design.md` (read it; rule numbers below refer to it).

## Global Constraints

- Options API only; `<Icon name="lucide:*" />`; `createError()` for server errors; `import.meta.client`.
- Schema changes in `server/database/schema/auth.ts`, migration via `yarn db:generate` only (never hand-written).
- Every route: OpenAPI block in the style of `server/api/orgs/[slug]/invitations.post.ts`, `requireRateLimit(event, rateLimits.standard)`, `createSuccessResponse`.
- Error codes (`data.code`): `PUBLIC_EMAIL_DOMAIN` (400), `INVALID_DOMAIN` (400), `DOMAIN_NOT_YOURS` (403), `DOMAIN_ALREADY_CLAIMED` (409), `SIGNUP_DOMAIN_LIMIT_REACHED` (409), `MEMBERSHIP_LIMIT_REACHED` (409), `ALREADY_IN_WORKSPACE` (409), `EMAIL_NOT_VERIFIED` (403), `NOT_JOINABLE` (403).
- Max 10 domains per workspace; member cap 50 (`ORGANIZATION_MEMBERSHIP_LIMIT`); pending-invitation limit does **not** apply to joining.
- Setting key `organization.settings.signupDomainNotifyAdmins`, default `true` when absent.
- UI copy: section title "Join by email domain"; explainer "People who sign up with a verified address on these domains can join this workspace as members."; switch "Notify admins when someone joins"; onboarding button "Join <name>", link "Create a new workspace instead", unverified "Verify your email to join <name>".

## Review Focus

1. Mixed-case / whitespace / trailing-dot / IDN addresses (`Jane@FrogByte.IO`, `frogbyte.io.`, `bücher.de`) match the same normalised domain on claim and on join — test in Task 1.
2. Two users joining at once when the workspace has 49 members: exactly one succeeds — integration test in Task 3.
3. A user who is already a member elsewhere calls `POST /api/onboarding/join` directly (skipping the UI) — 409 `ALREADY_IN_WORKSPACE`, test in Task 3.
4. An admin removes themselves vs. removes someone else: only the latter writes a block — test in Task 3.
5. A personal API key calls the onboarding routes — 403 from `requireInteractiveSession`, route test in Task 3.

---

### Task 1: Schema and pure rules

**Files:**

- Modify: `server/database/schema/auth.ts` (two tables after `organization`)
- Create: `server/database/migrations/<generated>.sql` (via `yarn db:generate`)
- Create: `server/services/organization-signup-domain-rules.ts`
- Test: `tests/organization-signup-domain-rules.test.ts`

**Interfaces:**

- Produces tables `organizationSignupDomain` (`organization_signup_domain`: `id`, `organizationId` FK cascade, `domain` **unique**, `createdBy` FK user set null, `createdAt`) and `organizationSignupBlock` (`organization_signup_block`: `id`, `organizationId` FK cascade, `userId` FK cascade, `createdBy` FK user set null, `createdAt`; unique index on `(organizationId, userId)`).
- Produces from the rules file:
  - `SIGNUP_DOMAIN_LIMIT = 10`
  - `normalizeSignupDomain(input: string): string | null` — trim, lower-case, strip one trailing dot, `domainToASCII` (node:url); null unless it is a hostname with at least one dot, labels `[a-z0-9-]`, no leading/trailing hyphen, ≤ 253 chars.
  - `emailDomain(email: string): string | null` — normalised part after the last `@`.
  - `isPublicEmailDomain(domain: string): boolean` — exact list from spec rule 2, plus `gmx.*` / `yandex.*` by prefix.
  - `checkClaimDomain(p: { actorRole: string; actorEmail: string; actorEmailVerified: boolean; domain: string; existingCount: number }): MembershipDenial | null` — order: public → `PUBLIC_EMAIL_DOMAIN`; role not owner/admin (`hasRole`) → 403 `FORBIDDEN`; not verified or `emailDomain(actorEmail) !== domain` → `DOMAIN_NOT_YOURS`; `existingCount >= 10` → `SIGNUP_DOMAIN_LIMIT_REACHED`.
  - `checkJoinCapacity(memberCount: number): MembershipDenial | null` — `MEMBERSHIP_LIMIT_REACHED` at ≥ 50.
  - `readNotifyAdmins(settings: Record<string, any> | null | undefined): boolean` — `settings?.signupDomainNotifyAdmins !== false`.
  - Reuse `MembershipDenial` and `hasRole` from `organization-membership-rules.ts`.

- [ ] **Step 1: Write failing tests** in `tests/organization-signup-domain-rules.test.ts`:
  - `normalizeSignupDomain(' FrogByte.IO. ') === 'frogbyte.io'`; `normalizeSignupDomain('bücher.de') === 'xn--bcher-kva.de'`; null for `'localhost'`, `'-a.com'`, `'a..com'`, `'http://a.com'`, `''`.
  - `emailDomain('Jane@FrogByte.IO') === 'frogbyte.io'`; `emailDomain('no-at') === null`.
  - `isPublicEmailDomain` true for `gmail.com`, `gmx.de`, `yandex.ru`; false for `frogbyte.io`.
  - `checkClaimDomain` returns each code above for its case, and null for `{ actorRole: 'admin', actorEmail: 'a@frogbyte.io', actorEmailVerified: true, domain: 'frogbyte.io', existingCount: 9 }`.
  - `checkJoinCapacity(49) === null`, `checkJoinCapacity(50)?.code === 'MEMBERSHIP_LIMIT_REACHED'`.
  - `readNotifyAdmins(null) === true`, `readNotifyAdmins({ signupDomainNotifyAdmins: false }) === false`.
- [ ] **Step 2:** `yarn vitest run tests/organization-signup-domain-rules.test.ts` → FAIL (module missing).
- [ ] **Step 3:** Implement the rules file and the two tables.
- [ ] **Step 4:** `yarn vitest run tests/organization-signup-domain-rules.test.ts` → PASS.
- [ ] **Step 5:** `yarn db:generate`; review the SQL (two `CREATE TABLE`, unique on `domain`, unique `(organization_id, user_id)`, FKs as above). If Postgres is up (`docker compose -f docker-compose-dev.yml up -d`), `yarn db:migrate` → applies cleanly.
- [ ] **Step 6:** Commit `feat(workspace): signup domain schema and rules`.

### Task 2: Claiming domains (service + routes)

**Files:**

- Create: `server/services/organization-signup-domains.ts`
- Create: `server/api/orgs/[slug]/signup-domains.get.ts`, `signup-domains.post.ts`, `signup-domains/[domainId].delete.ts`, `signup-domains/settings.put.ts`
- Test: `tests/organization-signup-domain-routes.test.ts` (mocked, style of `tests/organization-membership-routes.test.ts`), `tests/integration/organization-signup-domains.test.ts` (real Postgres, style of `tests/integration/organization-membership.test.ts`)

**Interfaces:**

- Consumes: Task 1 tables and rules.
- Produces (all take the workspace row `FOR UPDATE` and require the actor to be owner/admin, else 403 `FORBIDDEN`; non-member 403):
  - `type SignupDomainRecord = { id: string; domain: string; createdAt: Date; createdBy: { id: string; name: string | null } | null }`
  - `listSignupDomains(p: { organizationId: string; actorId: string }): Promise<{ domains: SignupDomainRecord[]; notifyAdmins: boolean }>`
  - `addSignupDomain(p: { organizationId: string; actor: { id: string }; domain: string }): Promise<SignupDomainRecord>` — loads actor's `user.email`/`emailVerified` from DB (not from the request), `normalizeSignupDomain` (null → `INVALID_DOMAIN`), `checkClaimDomain`, then insert; unique violation on `domain` → `DOMAIN_ALREADY_CLAIMED` (also when it's this workspace's own domain).
  - `removeSignupDomain(p: { organizationId: string; actorId: string; domainId: string }): Promise<{ id: string }>` — 404 if not in this workspace.
  - `setSignupDomainNotifyAdmins(p: { organizationId: string; actorId: string; notifyAdmins: boolean }): Promise<{ notifyAdmins: boolean }>` — merges into `organization.settings` without dropping other keys.
- Routes: `requireAuth` (session or key), `requireOrganizationFromSlugParam`, zod via `validateBody` (`{ domain: string }`, `{ notifyAdmins: boolean }`), POST returns 201.

- [ ] **Step 1: Route tests** (both principals via `describe.each`): GET calls `listSignupDomains({ organizationId: 'org-1', actorId: 'u1' })`; POST `{ domain: 'frogbyte.io' }` → 201 and `addSignupDomain` called with `actor: { id: 'u1' }`; DELETE passes `domainId`; PUT settings rejects `{ notifyAdmins: 'yes' }` with 400.
- [ ] **Step 2: Integration tests:** admin with verified `a@frogbyte.io` claims `FrogByte.io` → stored `frogbyte.io`; same admin claims `acme.com` → 403 `DOMAIN_NOT_YOURS`; unverified admin → `DOMAIN_NOT_YOURS`; plain member → 403; second workspace claiming `frogbyte.io` → 409 `DOMAIN_ALREADY_CLAIMED`; 11th domain → `SIGNUP_DOMAIN_LIMIT_REACHED` (seed 10 rows directly); `setSignupDomainNotifyAdmins(false)` keeps an existing unrelated `settings` key; list returns `notifyAdmins: true` for a workspace with null settings.
- [ ] **Step 3:** Run both test files → FAIL.
- [ ] **Step 4:** Implement service and routes.
- [ ] **Step 5:** `yarn vitest run tests/organization-signup-domain-routes.test.ts` → PASS; `yarn test:integration:postgres:if-available` → the new suite passes (or reports Postgres unavailable — then say so in the task report).
- [ ] **Step 6:** Commit `feat(workspace): claim signup domains`.

### Task 3: Joining, removal block, notification

**Files:**

- Modify: `server/services/organization-membership.ts` (add join functions; block in `removeOrganizationMember`)
- Modify: `lib/auth.ts` (`organizationHooks.afterAcceptInvitation` and `afterAddMember` clear the block — confirm hook names in `node_modules/better-auth` organization types; if absent, clear the block in `POST /api/organizations/active` is **not** acceptable — report back instead)
- Modify: `server/utils/notifications.ts` (`NotificationType` gains `'member_joined'`, ungated)
- Create: `server/api/onboarding/joinable-workspace.get.ts`, `server/api/onboarding/join.post.ts`
- Test: extend `tests/integration/organization-signup-domains.test.ts`; `tests/onboarding-join-routes.test.ts` (mocked)

**Interfaces:**

- Consumes: Task 1 rules/tables; `setActiveOrganizationForSession` from `server/utils/project-context.ts` (as used by `server/api/organizations/active.post.ts`); `createNotification`.
- Produces:
  - `type JoinableWorkspace = { id: string; slug: string; name: string; logo: string | null; memberCount: number; requiresVerification: boolean }`
  - `findJoinableWorkspace(userId: string): Promise<JoinableWorkspace | null>` — null when: user has any `member` row, `emailDomain(user.email)` has no claim, or a block row exists for (org, user). `requiresVerification = !user.emailVerified`.
  - `joinWorkspaceByDomain(p: { userId: string; slug: string }): Promise<{ organization: { id: string; slug: string; name: string }; memberId: string }>` — in one transaction: lock the org row `FOR UPDATE` (new `lockWorkspaceForJoin`, no actor check); re-load user; deny `EMAIL_NOT_VERIFIED`; deny `ALREADY_IN_WORKSPACE` if any member row; deny `NOT_JOINABLE` if domain not claimed by **this** org or block exists; `checkJoinCapacity(count of members)`; insert `member` (role `member`, `randomUUID`); mark this user's pending invitations to this org (by email, case-insensitive) `accepted`. After commit, if `readNotifyAdmins(org.settings)`: for each owner/admin, `void createNotification({ userId, type: 'member_joined', title: '<name or email> joined <workspace>', body: 'Signed up with <email>', link: '/workspace?tab=members', actorUserId, actorName })`.
  - `removeOrganizationMember`: when `target.userId !== params.actorId`, insert `organizationSignupBlock` (on conflict do nothing) in the same transaction.
  - `clearSignupBlock(organizationId: string, userId: string): Promise<void>` (exported, used by the auth hooks).
  - `GET /api/onboarding/joinable-workspace` → `{ workspace: JoinableWorkspace | null }`; `POST /api/onboarding/join` `{ slug }` → joins, then `setActiveOrganizationForSession` for the new org, returns `{ organization, project }`. Both use `requireInteractiveSession` and `rateLimits.standard`.

- [ ] **Step 1: Integration tests:** verified `jane@frogbyte.io` with no workspace → `findJoinableWorkspace` returns the org with `requiresVerification: false`; unverified → `requiresVerification: true` and `joinWorkspaceByDomain` → 403 `EMAIL_NOT_VERIFIED`; member elsewhere → find null, join 409 `ALREADY_IN_WORKSPACE`; join adds role `member` and marks her pending invitation to this org `accepted` while one to another org stays `pending`; 49 members + two concurrent joins (`Promise.allSettled`) → exactly one fulfilled, other `MEMBERSHIP_LIMIT_REACHED`; 100 pending invitations do not block a join; admin removes Jane → find null, join `NOT_JOINABLE`; `clearSignupBlock` → joinable again; Jane removing herself (actorId = her user id) writes no block; notifications: two admins + one member, setting default → two `member_joined` rows for the admins only; setting false → none (mock `createNotification` or read the table).
- [ ] **Step 2: Route tests:** key principal → 403 (mock `requireInteractiveSession` to throw 403 for key principals, assert handler propagates); session → `joinWorkspaceByDomain({ userId: 'u1', slug: 'acme' })` then `setActiveOrganizationForSession` called with the returned org id; body without `slug` → 400.
- [ ] **Step 3:** Run → FAIL.
- [ ] **Step 4:** Implement; wire the auth hooks to `clearSignupBlock(organization.id, user.id)`.
- [ ] **Step 5:** Run unit tests, `yarn test:integration:postgres:if-available`, and the existing `tests/organization-membership-*.test.ts` + `tests/integration/organization-membership.test.ts` → all PASS.
- [ ] **Step 6:** Commit `feat(workspace): join a workspace by email domain`.

### Task 4: Workspace settings section

**Files:**

- Create: `components/workspace/WorkspaceSignupDomains.vue`
- Modify: `components/workspace/WorkspaceMembers.vue` (render it after the Pending Invitations `SettingsSection`, owners/admins only — use the same role check the invitations section uses)

**Interfaces:**

- Consumes: Task 2 routes. Props: `organizationSlug: string`, `currentUserEmail: string`.

- [ ] **Step 1:** Build the component: one `SettingsSection` (title/explainer from Global Constraints); `SettingsRow` per domain with a ghost remove button; an `Input` + `Button` "Add" row whose placeholder is the domain of `currentUserEmail`; a `Switch` row "Notify admins when someone joins" that PUTs settings; `Skeleton` rows while loading; error state with a Retry button; server `statusMessage` shown inline on add failure; `toast` on success. No nested cards.
- [ ] **Step 2:** `yarn dev`, open `/workspace?tab=members` as an admin: add your own domain → row appears; add `gmail.com` → inline "public" error; toggle the switch → reload keeps it. As a plain member the section is absent.
- [ ] **Step 3:** `yarn lint` and `yarn format:check` pass.
- [ ] **Step 4:** Commit `feat(workspace): join-by-domain settings section`.

### Task 5: Onboarding join card

**Files:**

- Modify: `pages/onboarding/index.vue`

**Interfaces:**

- Consumes: Task 3 routes; `authClient.sendVerificationEmail({ email, callbackURL: '/onboarding' })` from `~/lib/auth-client`; `clearDashboardBootstrapCache` (as in `pages/accept-invitation/index.vue`).

- [ ] **Step 1:** In the existing context load, also `$fetch('/api/onboarding/joinable-workspace')` (ignore failures → treat as null). Skip it when `projectOnly` (user already in a workspace).
- [ ] **Step 2:** When a workspace is returned and the user hasn't chosen "create instead", render the join card in place of step 0 (sketch in the spec): logo/name, "N members", "You signed up with @domain". Verified: primary "Join <name>" → POST `/api/onboarding/join`, `clearDashboardBootstrapCache()`, `navigateTo('/dashboard')`; on 409/403 show the server message inline. Unverified: "Verify your email to join <name>" with a "Resend verification email" button (toast on success, disabled while sending). Both: link "Create a new workspace instead" sets `createInstead = true` and shows the existing form. Single-element `v-if` branches; header actions disabled while loading.
- [ ] **Step 3:** Manual check with Mailpit (`http://localhost:8025`): admin claims domain; new user signs up on that domain → sees verify card → resend → click link → lands on `/onboarding` with Join → joins → dashboard; admin sees a `member_joined` notification. A user on another domain sees only the create form.
- [ ] **Step 4:** `yarn lint` and `yarn format:check` pass; commit `feat(onboarding): join your team's workspace by email domain`.

### Task 6: Docs

**Files:**

- Modify: `.agents/CLAUDE.md` (Endpoint Authorization table rows for `/api/orgs/[slug]/signup-domains` (+ `/[domainId]`, `/settings`) and `/api/onboarding/joinable-workspace`, `/api/onboarding/join`; Database table note for the two new tables)
- Modify: `docs/mcp.md` only if it lists workspace membership routes

- [ ] **Step 1:** Add the rows (owners/admins with session or key; onboarding routes browser session only, verified email, one workspace per person, removal blocks re-joining).
- [ ] **Step 2:** Full `yarn test` → PASS. Commit `docs: email-domain self-signup`.
