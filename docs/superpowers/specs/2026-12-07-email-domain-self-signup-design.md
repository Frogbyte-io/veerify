# Email-domain self-signup — design

Date: 2026-12-07 · Branch: `email-domain-self-signup`

## Intent

Give teams a simple way to onboard new colleagues. Today the only way into a workspace is an invitation, so every
new hire waits on an admin, and a colleague who signs up on their own lands on `/onboarding`, which can only create a
new workspace (a duplicate "Acme"). With self-signup, a workspace admin names the team's email domain once
(`frogbyte.io`); anyone who signs up and verifies an address on that domain gets a one-click "Join Frogbyte" on
onboarding.

## Goals

- An owner/admin can add and remove signup domains for their workspace (UI and API, personal keys included).
- A new user with a verified email on a claimed domain, who is in no workspace, sees "Join <workspace>" as the main
  action on `/onboarding`, with "Create a workspace" as a secondary link. One click makes them a `member`.
- After joining they land in the dashboard of that workspace like an invited member would.
- Optionally notify the workspace's owners and admins when someone joins through a domain (workspace setting).

## Non-goals

- Automatic joining without a click (approach B), and request-and-approve (approach C).
- DNS (TXT record) domain verification.
- Joining as anything other than `member`, or picking projects/roles at join time.
- Letting someone already in a workspace switch via a domain (one workspace per person stays).

## Anti-goals

- Anyone gaining access by typing an address they don't own: only verified emails ever match.
- Anyone claiming a public mail domain (`gmail.com`) or a domain they don't belong to.
- Bypassing the existing membership rules (50-member cap, one workspace per person, per-workspace lock).

## Approaches (picked: A)

- **A. Join button on onboarding (picked).** One extra click, but the person sees what they join; contractors or
  people wanting their own workspace aren't pulled in.
- B. Fully automatic on verification: zero clicks, but silent membership and ambiguity if several workspaces match.
- C. Request and approve: keeps control but brings back the per-person admin step the feature is meant to remove.

## Rules

1. **Who can claim a domain:** an organization `owner` or `admin` whose own account email is verified and on that
   exact domain (`user.email` domain === domain, `emailVerified = true`). With a personal API key the key owner is
   the actor. _(Decided in conversation.)_
2. **Public mail domains are refused** (400 `PUBLIC_EMAIL_DOMAIN`) from a built-in list (gmail.com, googlemail.com,
   outlook.com, hotmail.com, live.com, msn.com, yahoo.com, icloud.com, me.com, mac.com, aol.com, proton.me,
   protonmail.com, `gmx.*`, mail.com, `yandex.*`, zoho.com, hey.com, fastmail.com, the Mail.ru family, ...). The list
   lives in `server/services/organization-signup-domain-rules.ts`, is covered by a table test
   (`tests/organization-signup-domain-rules.test.ts`), and is extended there. Rule 1 alone would let a gmail user claim
   gmail.com. _(My call.)_
3. **A domain belongs to at most one workspace** (unique on the domain). A second workspace gets 409
   `DOMAIN_ALREADY_CLAIMED`. This keeps onboarding to a single match. _(My call.)_
4. **Matching is exact** on the lower-cased domain after the last `@`; no subdomain wildcard (`eu.acme.com` does not
   match `acme.com`). Domains are normalised (trim, lower-case, punycode via `URL`/`domainToASCII`) and validated as
   hostnames with a dot. Max 10 domains per workspace. _(My call.)_
5. **Who can join:** a browser session (not a personal key) whose user has `emailVerified = true`, an email on a
   claimed domain, and no `member` row anywhere. Joining runs under the existing per-workspace lock and applies
   the 50-member cap only (409 `MEMBERSHIP_LIMIT_REACHED`); the 100-pending-invitations limit does not apply to
   joining, so use a join-specific capacity check rather than `checkMembershipCapacity` as-is. Re-check everything
   inside the lock. `lockWorkspace` 403s non-members, so the join path needs its own lock entry point. _(My call.)_
6. **Removal blocks re-joining.** When an owner/admin removes a member, record a block (`organizationId`, `userId`)
   so that user cannot join that workspace through a domain again; `joinable-workspace` returns null for them. An
   admin invitation still works, and accepting it (or a direct re-add) clears the block. Leaving voluntarily does
   not block. _(Decided in conversation.)_
7. **Unverified users are asked to verify.** If the user's email is on a claimed domain but not yet verified,
   `joinable-workspace` returns the workspace with `requiresVerification: true` inside the `workspace` object;
   onboarding shows "Verify your email to join <name>" with a resend button (existing Better-Auth
   `sendVerificationEmail` to the session's current address, `callbackURL: '/onboarding'`) and the create-workspace
   link below. Joining itself still requires verification. _(Decided in conversation; accepted that this tells
   someone signing up with an address on the domain that the team uses Veerify.)_
8. **Removing a domain** stops future joins only; existing members stay. If the admin who claimed it later leaves or
   changes email, the claim stays (record `createdBy` for audit only). _(My call.)_
9. **Join notification (optional).** A workspace setting "Notify admins when someone joins"
   (`organization.settings.signupDomainNotifyAdmins`, default **on**). When on, a successful domain join sends every
   owner/admin an in-app notification (new `NotificationType` `member_joined`, via `notifyUser`, so it also
   goes to push), e.g. "Jane Doe joined Frogbyte" / "Signed up with jane@frogbyte.io", linking to
   `/workspace?tab=members`. Sent after the join commits, fire-and-forget. Not gated by a personal preference key
   beyond the global in-app switch. _(Asked for in review; default on, in-app + push rather than email, is my call.)_
10. **Pending invitations:** if the user also has a pending invitation to the same workspace, joining marks it
    `accepted`; invitations to other workspaces are left alone (the user can no longer accept them because of the
    one-workspace rule, as today).

## Data

New table `organization_signup_domain` in `server/database/schema/auth.ts` (next to `organization`):

| column           | type      | notes                          |
| ---------------- | --------- | ------------------------------ |
| `id`             | text PK   |                                |
| `organizationId` | text FK   | → organization, cascade delete |
| `domain`         | text      | normalised, **unique**         |
| `createdBy`      | text FK   | → user, set null on delete     |
| `createdAt`      | timestamp |                                |

New table `organization_signup_block` (`id` text PK, `organizationId` FK cascade, `userId` FK cascade, `createdBy`,
`createdAt`, unique on `organizationId + userId`): written by `removeOrganizationMember` when the removal is by another
member (not self-leave), deleted when that user becomes a member again by invitation (same transaction) or re-add
(`clearSignupBlock`, only while that exact member row still exists).

Migration via `yarn db:generate` (never hand-written). Mirror in `auth-schema.ts` is not needed (not a Better-Auth
table) unless the builder finds the mirror must stay identical.

## Server

Pure rules (normalisation, public domains, claim check, join capacity, notify setting) are in
`server/services/organization-signup-domain-rules.ts`.

`server/services/organization-signup-domains.ts` manages claims under the workspace lock for owners/admins:
`listSignupDomains`, `addSignupDomain`, `removeSignupDomain`, `setSignupDomainNotifyAdmins`.

Everything that makes someone a member lives in `server/services/organization-membership.ts`:

- `findJoinableWorkspace(userId)`: the workspace claiming the caller's own email domain, or null.
- `joinWorkspaceByDomain({ userId, slug })`: joins as `member`, then notifies admins (`notifyUser`) after the commit.
- `acceptOrganizationInvitation({ invitationId, userId })`: behind the app-owned `POST /api/invitations/[id]/accept`;
  Better-Auth's own accept route is refused (`beforeAcceptInvitation` in `lib/auth.ts`).
- `removeOrganizationMember` writes the removal block; `clearSignupBlock({ organizationId, userId, memberId })` lifts
  it from Better-Auth `afterAddMember`, only while that member row still exists.

Joining and accepting take the workspace row lock (`lockWorkspaceForJoin`, no actor check) and then a per-user
advisory lock, so the two run one after the other for the same user and both refuse a user who is already in a
workspace. Creating another workspace is not covered by this and stays allowed. Everything is re-checked under the
locks, including the 50-member cap.

Routes (OpenAPI blocks like the invitation routes, `createSuccessResponse`, `createError`, rate limited):

| Route                                               | Auth                                  | Does                                                                                                                                     |
| --------------------------------------------------- | ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/orgs/[slug]/signup-domains`               | owner/admin, session or key           | List domains                                                                                                                             |
| `POST /api/orgs/[slug]/signup-domains`              | owner/admin, session or key           | `{ domain }` → add (rules 1–4)                                                                                                           |
| `DELETE /api/orgs/[slug]/signup-domains/[domainId]` | owner/admin, session or key           | Remove                                                                                                                                   |
| `PUT /api/orgs/[slug]/signup-domains/settings`      | owner/admin, session or key           | `{ notifyAdmins: boolean }`; GET list returns it too                                                                                     |
| `GET /api/onboarding/joinable-workspace`            | session (`requireInteractiveSession`) | `{ workspace: { id, slug, name, logo, memberCount, requiresVerification, isFull } \| null }`                                             |
| `POST /api/onboarding/join`                         | session (`requireInteractiveSession`) | `{ slug }` → join (rule 5), set the session's active organization (and active project as the invitation flow does), return the workspace |

`joinable-workspace` returns `{ workspace }`; `workspace` is null (not 4xx) for users already in a workspace, blocked
users or when no workspace claims the domain, so onboarding can call it unconditionally. Inside `workspace`,
`requiresVerification` is true while the caller's email is unverified (rule 7) and `isFull` is true at the 50-member
cap: onboarding then says "<name> has reached its member limit. Ask an admin to make room." with Join disabled and
"Create a new workspace instead" still available. Joining re-checks the cap under the lock either way. Members of other
workspaces must not be able to enumerate claimed domains: the lookup only
ever uses the caller's own email.

## UI

- **Workspace settings** (`components/workspace/`, new `WorkspaceSignupDomains.vue` as a `SettingsSection` on the
  Members tab, below Pending Invitations): title "Join by email domain", one-line explainer ("People who sign up with
  a verified address on these domains can join this workspace as members."), list of domains with remove, an input
  - Add button, and a switch "Notify admins when someone joins". Owners/admins only; the input's hint names the domain of the admin's own email, and errors show the
    server message. Options API, skeleton while loading, error with retry.
- **Onboarding**: with `requiresVerification`, the card shows "Verify your email to join <name>" and a resend button
  instead of Join.
- **Onboarding** (`pages/onboarding/index.vue`): before step 0, call `joinable-workspace`. If a workspace is
  returned, show a join card: logo/name, "N members", primary "Join <name>", secondary link "Create a new workspace
  instead" that falls through to the existing form. On join success navigate to `/dashboard`. On 409
  (limit reached, already a member elsewhere) show the message and leave the create path available.

```
┌──────────────────────────────────────┐
│      Join your team on Veerify       │
│  [logo] Frogbyte · 8 members         │
│  You signed up with @frogbyte.io     │
│  [        Join Frogbyte        ]     │
│   Create a new workspace instead     │
└──────────────────────────────────────┘
```

## Docs and tests

- Add the routes to the Endpoint Authorization table in `.agents/CLAUDE.md`; short note in `docs/mcp.md` if workspace
  membership routes are listed there.
- Tests (repo's existing `tests/` style): rules (normalisation, public-domain refusal, owner-of-domain check), API
  (claim conflicts, non-admin 403, key can manage domains but cannot join, unverified user gets null/403, member of
  another workspace refused, capacity 409 with many pending invitations not blocking, pending invitation marked accepted, removed member blocked
  until re-invited, self-leave not blocked, unverified user gets `requiresVerification`, admins notified only when the setting is on).

## Left to the builder

Exact public-domain list, component layout details, test file names, and whether to share `lockWorkspace` by export
or by moving it into a small shared helper.
