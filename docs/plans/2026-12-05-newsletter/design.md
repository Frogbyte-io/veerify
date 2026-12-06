# Newsletter tool: design

**Created:** December 5, 2026
**Status:** Approved, December 5, 2026. Decisions are in §2 and §14. N1 is built (see §15); N2 is next.
**Builds on:** [projects and products](../2026-10-23-projects-products/design.md) (tool switches, project
scope), [email addresses](../2026-10-28-email-addresses/design.md) (project mail domains, mail tiers),
[custom sending domains](../2026-10-22-custom-sending-domains/design.md), [Marketing Hub](../2026-10-09-marketing-hub/design.md)
(suppression, org credentials, usage metering), website forms (`docs/forms-api.md`), imports (`docs/mcp.md`).

---

## 1. Summary

A new project tool, **Newsletter**, lets a project collect subscribers into several lists, notify the team
when people subscribe, write issues in a designer (blocks, markdown or HTML, with an AI assist when the
workspace has a Claude key), and send them from the project's sending domain on a separate broadcast stream.
Subscribers arrive through a server API, a public browser endpoint, a signup box on the public project site,
or a CSV / Mailchimp import.

GDPR is part of the data model rather than a setting: every subscription carries a consent record, every
email has one-click unsubscribe, every send checks the workspace suppression list, and erasure keeps a hashed
suppression so a person cannot be re-imported.

## 2. Decisions

From the planning page (December 5, 2026).

| #   | Topic                 | Decision                                                                                          |
| --- | --------------------- | ------------------------------------------------------------------------------------------------- |
| D1  | Placement             | Its own tool: `newsletterEnabled` in `lib/modules.ts`, own sidebar section `/newsletter`          |
| D2  | Subscriber identity   | Separate `newsletter_subscriber` table with an optional link to an Inbox `contact`                |
| D3  | List scope            | Several lists per project; a list can be tagged with products                                     |
| D4  | Double opt-in         | Always for browser signups. The server API may mark a subscriber confirmed only with proof (§6.2) |
| D5  | v1 entry points       | Server API (`vfy_srv_`), public browser endpoint, signup box on the public project site           |
| D6  | Subscribe alerts      | In-app, email (instant or daily digest) and a signed webhook; each optional per list              |
| D7  | CSV import consent    | Admin attests the lawful basis; rows import as confirmed                                          |
| D8  | Import sources        | Plain CSV with column mapping, plus a Mailchimp export preset                                     |
| D9  | Editor                | A designer that offers blocks, markdown and raw HTML/MJML; AI assist when a Claude key is set     |
| D10 | Templates             | Built-in layouts with project branding, plus custom HTML templates                                |
| D11 | Sending               | Project sending domain, on a broadcast stream separate from Inbox mail                            |
| D12 | Send options          | Test send, send now, schedule, send in recipient's timezone, A/B subject lines                    |
| D13 | Tracking              | Off by default; a project admin can turn on open and click tracking                               |
| D14 | Changelog             | Both: draft an issue from selected entries, and an automatic digest per list                      |
| D15 | Unconfirmed retention | Deleted after 30 days                                                                             |
| D16 | Unsubscribe scope     | Per list, with "unsubscribe from all lists of this project" on the preference page                |
| D17 | Limits                | Monthly send cap per workspace by mail tier                                                       |
| D18 | Archive               | Optional public archive per list                                                                  |

### 2.1 Consequences of the decisions

These follow from combining decisions and are part of the design:

- **A/B subject lines need tracking (D12 + D13).** A winner can only be picked from opens or clicks. The A/B
  option is disabled, with an explanation, unless the project has tracking on. With open tracking only, the
  editor warns that Apple Mail Privacy Protection inflates opens and suggests clicks as the metric.
- **Automatic digests send without review (D14).** They are off by default per list, skip a period with no
  new published entries, show the next issue as a preview in the list settings, and can be paused. Only
  published, public changelog entries are included (the same filter as the public site).
- **Import as confirmed is the workspace's legal call (D7).** The import flow makes the admin pick a basis and
  confirm it in writing; the basis, the admin and the time are stored on the import and on every row's
  consent event. Rows that are suppressed are skipped. Mailchimp rows keep their original opt-in time and IP
  (§7.2). The first issue to imported subscribers carries the normal unsubscribe link and footer; nothing else
  changes.
- **Timezone sends need a timezone (D12).** Browser signups send `Intl.DateTimeFormat().resolvedOptions().timeZone`;
  the API accepts `timezone`; imports map it when present. Subscribers without one get the project's timezone.
  No IP geolocation.
- **The subscribe webhook sends personal data to a URL the admin chose (D6).** The payload has the email
  address. Only project admins can configure it, the URL must pass `validateWebhookUrlSyntax`, requests are
  HMAC-signed, and the settings text says the receiving system becomes another processor of that data.

## 3. Goals and non-goals

**Goals:** lawful collection with provable consent; sending that cannot reach a suppressed or unsubscribed
address; reuse of existing sending domains, suppression, scheduler, imports and public-site layers; agents can
do everything through the API and MCP.

**Non-goals (v1):** segments by field or behaviour (beyond lists); multi-step automations and welcome series
(a single optional welcome email per list is in scope); importing from tools other than Mailchimp; paid
newsletters; RSS-to-email beyond the changelog digest.

## 4. GDPR baseline

| Requirement                       | How it is met                                                                                                         |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Consent with proof (Art. 7(1))    | `newsletter_consent_event` per action: source, consent text version, hashed IP, user agent, time                      |
| Granular, unbundled (Art. 7(2))   | One checkbox per list on the signup box, never pre-ticked; consent text per list, versioned                           |
| Easy withdrawal (Art. 7(3), 21)   | Unsubscribe link in every email, no login; `List-Unsubscribe` and `List-Unsubscribe-Post` (RFC 8058)                  |
| Erasure (Art. 17)                 | `eraseContact` extended: deletes subscriber, subscriptions, consent events and sends; keeps the workspace suppression |
| Access, portability (Art. 15, 20) | Per-person JSON export (subscriptions, consent history, sends); list export as CSV, audit-logged                      |
| Minimisation (Art. 5(1)(c))       | Email required; name, locale, timezone optional; up to 10 custom fields per list, no free-form profile data           |
| Retention (Art. 5(1)(e))          | Unconfirmed rows deleted after 30 days; per-recipient send rows purged after 13 months, aggregates kept               |
| Tracking (ePrivacy 5(3))          | Off by default; turning it on appends a disclosure line to every list's consent text (new version)                    |
| Lawful basis for imports (Art. 6) | Attestation stored per import and per row (D7)                                                                        |
| Accuracy (Art. 5(1)(d))           | Hard bounces and complaints suppress; three soft bounces in 30 days pause the subscriber                              |
| Sender identity (Art. 13)         | Required footer: legal name, postal address, privacy policy link (project settings); sending blocked until filled     |
| Processor duties (Art. 28, 30)    | DPA and subprocessor list name the sending provider; audit log of imports, exports, deletes and consent text changes  |

IP addresses are stored as `hmac(ip)` with the same keyed hash as `marketing-email-hash`, never in plain text.

## 5. Data model

New file `server/database/schema/newsletter.ts`, re-exported from `index.ts`. All rows carry `projectId`.

```
newsletter_list
  id, projectId, name, slug (unique per project), description,
  productIds text[]                 -- tags only
  consentText, consentTextVersion   -- version bumps on every edit
  doubleOptIn boolean               -- always true for browser sources; see §6.2
  welcomeEmailEnabled, welcomeTemplateId?
  notify { inApp, email: 'off'|'instant'|'daily', webhookUrl?, webhookSecretEncrypted? }
  digest { enabled, cadence: 'weekly'|'monthly', weekday, hour, productIds[], lastSentAt }
  archiveEnabled boolean
  customFields jsonb                -- [{ key, label, type }], max 10
  createdAt, updatedAt, deletedAt

newsletter_subscriber
  id, projectId, email (normalized), emailHash, name?, locale?, timezone?,
  contactId? -> contact.id (on delete set null),
  fields jsonb, softBounceCount, pausedAt?, createdAt, updatedAt
  unique (projectId, emailHash)

newsletter_subscription
  subscriberId × listId (pk), status: 'pending'|'confirmed'|'unsubscribed',
  confirmTokenHash?, confirmSentAt?, confirmedAt?, unsubscribedAt?, source, importId?

newsletter_consent_event
  id, subscriberId, listId, action: 'requested'|'confirmed'|'unsubscribed'|'imported'|'api_attested',
  source: 'api'|'form'|'public_site'|'import'|'admin'|'email_link', sourceDetail (form URL, key prefix, import id),
  consentText, consentTextVersion?, ipHash?, userAgent?, attestedByUserId?, lawfulBasis?, at

newsletter_template
  id, projectId, name, kind: 'layout'|'custom_html', layoutKey?, html?, blocks jsonb?, isDefault

newsletter_campaign (an "issue")
  id, projectId, listIds[], templateId, subject, subjectB?, previewText,
  editorMode: 'blocks'|'markdown'|'html', content jsonb|text, renderedHtml, renderedText,
  status: 'draft'|'scheduled'|'sending'|'sent'|'cancelled'|'failed',
  scheduledAt?, sendInRecipientTimezone, abTest { splitPercent, metric, waitHours, winner? },
  origin: 'manual'|'changelog_draft'|'changelog_digest', changelogEntryIds[],
  archived boolean, publicSlug?, recipientCount, sentAt?, createdByUserId

newsletter_send
  id, campaignId, subscriberId, variant 'a'|'b', scheduledFor, status: 'queued'|'sent'|'delivered'|
  'bounced'|'complained'|'failed'|'skipped_suppressed', providerMessageId?, openedAt?, clickedAt?, error?

newsletter_import
  id, projectId, listIds[], fileName, format 'csv'|'mailchimp', mapping jsonb, lawfulBasis,
  attestationText, attestedByUserId, status, counts jsonb, createdAt

newsletter_audit_event
  id, projectId, actorUserId?, action, detail jsonb, at
```

Suppression reuses `marketing_email_suppression` (workspace level). Reason values gain `newsletter_unsubscribed_all`,
`bounced` and `complained` if they are not already in `EmailSuppressionReason`. A per-list unsubscribe only
changes `newsletter_subscription`; "unsubscribe from all" sets every subscription of the project to
`unsubscribed`, and a complaint or hard bounce writes a workspace suppression.

## 6. Collecting subscribers

### 6.1 Entry points

| Entry point                                        | Auth                                           | Notes                                         |
| -------------------------------------------------- | ---------------------------------------------- | --------------------------------------------- |
| `POST /api/v1/newsletter/subscribers`              | `vfy_srv_` server key                          | Upsert by email; lists by slug or id          |
| `POST /api/public/newsletter/[publicId]/subscribe` | Public; origin allowlist, honeypot, rate limit | Same protections as website forms             |
| Public site signup box                             | Public; same endpoint                          | On board, roadmap, changelog; list checkboxes |
| `GET /api/newsletter/confirm/[token]`              | Token                                          | Confirms; shows a branded page                |
| `GET /api/newsletter/u/[token]`                    | Token                                          | Preference page: per list, or all             |
| `POST /api/newsletter/u/[token]`                   | Token                                          | RFC 8058 one-click target                     |

`publicId` is per list. A website form may add other lists of the same project that accept signups from its
origin by sending their public IDs in `lists`.
Responses never reveal whether an address was already subscribed.

### 6.2 Double opt-in rules (D4)

- Browser sources always create `pending` subscriptions and send a confirmation email. The token is stored as a
  hash and expires with the row (30 days).
- The server API creates `pending` by default. It may pass `consent: { confirmed: true, text, at, source }`
  only for lists where a project admin turned on `apiConsentAllowed`. The request is then recorded as
  `api_attested` with the key prefix.
- Re-subscribing an unsubscribed address always goes through confirmation, even on such a list.
- A suppressed address is accepted silently and never stored or emailed.

### 6.3 Subscribe notifications (D6)

On `confirmed` (never on `pending`):

- **In-app:** `notifyProjectMembers` with type `newsletter_subscribed` to project admins who have not muted it.
- **Email:** instant, or a daily digest built by a scheduler task `newsletter-subscribe-digest`.
- **Webhook:** `POST` with `{ event: 'newsletter.subscribed', list, subscriber: { email, name, fields }, at }`,
  `X-Veerify-Signature: sha256=<hmac>`, retried with backoff through the outbox pattern.

## 7. Importing

### 7.1 Flow

Reuses the shape of `server/services/imports/`: upload → preview (mapping, counts, problems) → attest → commit.

1. Upload CSV (max 50 MB / 500k rows). Pick target lists.
2. Map columns: email (required), name, timezone, locale, custom fields. Mailchimp exports are detected by
   header and mapped automatically.
3. Preview: valid, invalid, duplicate, already subscribed, suppressed (skipped), role addresses (warned).
4. Attest: pick a lawful basis (`consent` or `existing_customer_soft_opt_in`) and tick "I confirm these people
   agreed to receive this newsletter, and I can show it." Stored on the import.
5. Commit in batches; writes `imported` consent events. No confirmation emails, notifications or webhooks.

Imports never match Veerify users by email (same rule as feedback imports). Re-importing an address that
unsubscribed does not resubscribe it.

### 7.2 Mailchimp preset

Maps `Email Address`, `First Name` + `Last Name`, `OPTIN_TIME`, `OPTIN_IP`, `CONFIRM_TIME`, `CONFIRM_IP`,
`TIMEZONE`. Opt-in and confirm times become the consent event time; IPs are hashed on import. The
`unsubscribed_members` and `cleaned_members` exports, if uploaded, become suppressions.

## 8. Writing issues

### 8.1 Designer (D9)

One editor page with a mode switch: **Blocks** (default), **Markdown**, **HTML/MJML**. Switching from blocks to
markdown or HTML converts once with a warning; switching back is not supported without losing structure.

Blocks: heading, text (rich), image, button, divider, spacer, columns (2), changelog entry card, feedback item
card, social links. Images upload through the existing attachment storage. Rendering produces MJML → HTML
plus a plain-text part, server side, so previews and sends match.

Merge tags: `{{name}}`, `{{name|there}}`, custom fields, `{{unsubscribe_url}}`, `{{preferences_url}}`,
`{{web_url}}`. The footer block with sender identity and unsubscribe is locked and always present.

### 8.2 AI assist

Shown only when the workspace has an `anthropic` credential in `organization_api_credential` with status
`valid` (BYO key; Veerify-provided keys follow the billing design). Uses `server/services/llm` and records usage
through `recordUsage` against the credential's monthly budget.

- Actions: draft from a prompt, rewrite selection (shorter, friendlier, more formal), suggest subject lines
  (feeds A/B), summarise selected changelog entries.
- Inputs are issue content, list name and public changelog entries only. Subscriber data is never sent.
  Including feedback text requires `marketing_data_consent.allowFeedbackText`.

### 8.3 Templates (D10)

- Built-in layouts (`simple`, `announcement`, `digest`) take logo, colours and fonts from project appearance.
- Custom HTML templates: pasted or uploaded HTML/MJML with a `{{content}}` slot. Saved only if the locked footer
  merge tags are present; sanitised (no scripts, forms or remote CSS).

### 8.4 Changelog (D14)

- **Draft from entries:** from the changelog list, "Create newsletter" with selected entries builds a draft
  issue with entry cards.
- **Automatic digest:** scheduler task `newsletter-changelog-digest` per list with digest on; builds an issue
  from entries published since `lastSentAt`, filtered by the list's products, sends with the list's default
  template. Skips empty periods.

## 9. Sending

### 9.1 Infrastructure (D11)

- Broadcast mail is sent from a verified project mail domain (`project_mail_domain`); the From address is
  chosen per list. Without a verified domain, the tool explains how to add one and sending is blocked.
  Confirmation and preference emails use the project's verified domain when there is one and the platform
  system sender otherwise, so a project can collect subscribers before setting up DNS (Q6).
- **Postmark:** a separate `broadcast` message stream (Postmark requires bulk mail on a broadcast stream).
- **Mailgun / Frogmail:** newsletters send from a dedicated sending subdomain (e.g. `news.acme.com`) that the
  project verifies like any mail domain, so bulk mail never shares reputation with Inbox mail (Q2).
- New channel in `lib/email.ts` / `lib/mail-transport.ts`: `channel: 'newsletter'`, never shared with `support`.

### 9.2 Pipeline

1. **Schedule:** on send or at `scheduledAt`, a scheduler task snapshots recipients (confirmed, not paused, not
   suppressed) into `newsletter_send` rows. Timezone sends set `scheduledFor` per row to the local time; the
   whole send spans up to 26 hours.
2. **A/B (D12):** `splitPercent` (e.g. 20%) is split A/B; after `waitHours`, the winner by the chosen metric is
   sent to the rest. Combined with timezone sends, the test group sends in the earliest timezone and the
   winner goes to later timezones; the editor notes that results then lean towards that region (Q4).
3. **Deliver:** task `newsletter-deliver` sends due rows in batches, re-checking suppression for each row just
   before sending. Respects provider rate limits.
4. **Events:** delivery webhooks (`server/api/support/delivery/[provider].post.ts` pattern) update `newsletter_send`
   and apply bounce/complaint rules (§4).
5. **Headers:** `List-Unsubscribe: <https://…/api/newsletter/u/[token]>, <mailto:…>`, `List-Unsubscribe-Post:
List-Unsubscribe=One-Click`, `List-Id`, `Feedback-ID` for Gmail.

### 9.3 Tracking (D13)

Project setting `newsletter.tracking: { opens: false, clicks: false }`. When on, opens use a pixel and clicks a
redirect through `/api/newsletter/t/[token]` that only redirects to URLs present in the rendered issue.
Without tracking, reports show sent, delivered, bounced, complained and unsubscribed.

### 9.4 Limits (D17)

`MailLimits` in `lib/mail-plans.ts` gains `newsletterSendsPerMonth` (standard: 10,000; owner and self-hosted: unlimited) and
`newsletterSubscribers` is not capped. Counted in `marketingUsage` style per workspace per UTC month. A send
that would exceed the cap is refused before scheduling with the remaining count. Self-hosted installs default
to unlimited.

## 10. Public archive (D18)

Per list. Archived issues get `/<project>/newsletter/<list>/<slug>` (custom domain: `/newsletter/...`) with a list
index page. Added to `lib/public-site-path.ts`, `server/services/public-site/render.ts`, sitemap and `llms.txt`.
Merge tags render with neutral values; the unsubscribe footer is omitted.

## 11. API, MCP and access

- Dashboard API under `/api/projects/[slug]/newsletter/…` (lists, subscribers, imports, templates, campaigns,
  reports). Project admins manage lists, templates, imports and settings; project members can write, test and send
  issues (Q5).
- All endpoints use `requireProjectBySlug` and work with personal API keys; exports use
  `requireInteractiveSession`.
- MCP tools `newsletter_*` wrap them; `call_api` refuses `/api/newsletter/u/` and `/api/newsletter/confirm/`.
- OpenAPI annotations on every route, like `erase-contact.post.ts`.

## 12. UI

Sidebar section **Newsletter** (when the tool is on): Issues, Subscribers, Lists, Templates, Settings. Added to
`DASHBOARD_PAGE`, `protectedRoutes` and `lib/sidebar-nav.ts`. Issue editor uses `PageContainer` `full`;
settings use `SettingsTabs`.

## 13. Milestones

| Milestone          | Contents                                                                                                                                                            |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| N1 Collect         | Schema, module switch, lists, subscribers, consent log, server API, public endpoint, signup box, confirmation and preference pages, suppression, erasure and export |
| N2 Import + alerts | CSV and Mailchimp import with attestation, in-app/email/webhook notifications, audit log                                                                            |
| N3 Write + send    | Designer (blocks, markdown, HTML), built-in and custom templates, test send, send now, schedule, broadcast stream, bounce handling, send cap                        |
| N4 Optimise        | Timezone sends, tracking settings, A/B subject lines, reports                                                                                                       |
| N5 Content         | Changelog draft and digest, AI assist, public archive, MCP tools                                                                                                    |

N1 is useful on its own: customers can start collecting lawfully before sending ships.

## 14. Resolved questions

Answered December 5, 2026.

| #   | Question                                 | Answer                                                                                              |
| --- | ---------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Q1  | Default send cap for the `standard` tier | 10,000 per month                                                                                    |
| Q2  | Frogmail / Mailgun broadcast separation  | A dedicated sending subdomain per project                                                           |
| Q3  | Import lawful bases                      | `consent` and `existing_customer_soft_opt_in` (the import screen explains the limits of the latter) |
| Q4  | A/B together with timezone sends         | Allowed: the test group sends in the earliest timezone                                              |
| Q5  | Who can send                             | Any project member                                                                                  |
| Q6  | Sender for confirmation emails           | Project domain when verified, otherwise the platform sender                                         |
| Q7  | Send event retention                     | 13 months, then aggregates only                                                                     |

## 15. Implementation notes

### N1 (built)

- Schema `server/database/schema/newsletter.ts`, migration `0078_newsletter`: lists, subscribers, subscriptions,
  consent events. Lists gained `apiConsentAllowed` (per list, off by default) instead of a key scope: project keys
  have no scopes, and the decision is about the list's consent wording, not the key.
- Entry points: server API, browser endpoint (per-list `publicId`; extra lists by public id), public site box
  (`showOnPublicSite`), and adding people in the dashboard (always sends a confirmation; a team member cannot give
  consent for someone).
- Confirmation tokens are random and stored hashed; preference links are stateless HMACs over subscriber and list.
- Confirmation emails go out on the platform system sender with the project name as display name. Sending from the
  project's own domain (Q6) arrives with broadcast sending in N3, which brings the per-project sending subdomain.
- Server keys are managed in one place, Project settings → API keys; Inbox website forms and the Lists page link
  there. Newsletter settings (`/newsletter/settings`, tabs Signups and Privacy) shows every signup option per list.
- Deleting a subscriber in the dashboard removes them from the project only; workspace erasure (with suppression)
  stays in Workspace settings, Data and privacy.
- Not yet: the subscribe notifications (D6) and the audit log are N2.

### N1 review fixes (2026-12-05)

From an independent review before merge:

- Retention keeps a withdrawal: a re-signup after an unsubscribe that is never confirmed goes back to
  `unsubscribed` (only its own `requested` events are deleted), so a server cannot attest consent for that person
  later.
- Anonymous signups (`form`, `public_site`) no longer change the name, locale, timezone or fields of a subscriber
  who has confirmed a list.
- Signup and workspace erasure serialise on an advisory lock per workspace and address; the suppression check runs
  inside the signup transaction and again right before the email goes out.
- Confirming requires the row to still carry the token; the consent event takes the wording of the latest request
  made before that email was sent.
- The public site box has one unticked checkbox per list carrying that list's wording (§4 granular consent) and
  sends the version shown; a stale version is refused with 409. Website forms may send `consent_version`.
- One-click unsubscribe accepts `multipart/form-data`, and a link for a list that no longer exists changes nothing.
- Public entry points send the confirmation email in the background, so response times do not reveal state.
- Each list is mailed at most once per 10 minutes; each request gets its own token for the lists it asked for, so
  earlier links keep working and the email shows the wording that request recorded. Dashboard adds are rate limited per member (100/h) and per project (300/h).
- Sol loop round 1: confirmation emails link the preference page (withdrawal without login); subscription rows
  are locked during signup so attestation cannot undo a concurrent unsubscribe; consent text versions increment
  atomically; up to 20 lists per request (the per-project maximum); the subscriber export needs a browser session.
- The website form snippet HTML-escapes the consent text. `newsletter` is a reserved project slug, because the
  dashboard owns `/newsletter`.
- Left as is: workspace erasure keeps the address alongside the hash in `marketing_email_suppression`. That is
  existing Marketing behaviour; switching it to hash-only is a separate decision.
