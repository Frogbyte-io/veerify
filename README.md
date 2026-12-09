# Veerify

[![CI](https://github.com/Frogbyte-io/veerify/actions/workflows/ci.yml/badge.svg)](https://github.com/Frogbyte-io/veerify/actions/workflows/ci.yml)

A modern feedback management platform built with Nuxt 3, TypeScript, and shadcn-vue. Veerify helps you collect, organize, and prioritize user feedback to build better products - similar to Sleekplan, Canny, and Featurebase.

## 🌟 Features

- **Feedback Collection** - Capture user feedback and feature requests
- **Voting System** - Let users upvote their favorite features
- **Status Management** - Track feedback from submission to completion
- **Workspaces, projects and products** - Role-based access per project, with a feedback board per product
- **Analytics Dashboard** - Insights into user engagement and feedback trends
- **Public Roadmap** - Share your product development timeline
- **User Management** - Organize and segment your user base

## 🐸 Tech Stack (FrogStack)

- **[Nuxt 3](https://nuxt.com/)** - The Intuitive Vue Framework
- **[TypeScript](https://www.typescriptlang.org/)** - Static type checking
- **[shadcn-vue](https://www.shadcn-vue.com/)** - Beautifully designed components built with Radix Vue and Tailwind CSS
- **[Tailwind CSS](https://tailwindcss.com/)** - Utility-first CSS framework
- **[Vue 3](https://vuejs.org/)** - The Progressive JavaScript Framework
- **[Reka UI](https://www.reka-ui.com/)** - Vue port of Radix UI primitives
- **[Lucide Vue](https://lucide.dev/guide/packages/lucide-vue-next)** - Beautiful hand-crafted SVG icons
- **[VueUse](https://vueuse.org/)** - Collection of essential Vue composition utilities

## 🚀 Getting Started

### Prerequisites

- Node.js 22.12+
- Yarn package manager

### Installation

Install dependencies using yarn:

```bash
yarn install
```

### Agent harness (Codex/Claude)

The repository includes an explicit AI harness so coding agents can bootstrap context and run deterministic checks.

```bash
# Print key context and git snapshot
yarn harness:context

# Validate agent docs map + run quality gates
yarn harness:verify
```

`yarn harness:verify` runs:

- `yarn typecheck`
- `yarn test`
- `yarn lint`
- `yarn test:e2e:if-available` (guarded Playwright runner)

Chrome DevTools MCP for Codex:

```bash
# One-time local setup
yarn codex:mcp:chrome:setup

# Deterministic per-worktree app URL/port
yarn worktree:env

# Run app bound to the worktree-specific port
yarn dev:worktree
```

### Development

#### Start the development server on `http://localhost:3000`:

```bash
yarn dev
```

#### Start the development PostgreSQL database

```bash
docker compose -f docker-compose-dev.yml up -d
```

This starts:

- PostgreSQL on `localhost:5432`
- Mailpit SMTP/UI on `localhost:1025` and `localhost:8025`
- MinIO API/Console on `localhost:9000` and `localhost:9001`

#### Email Testing with Mailpit

The development environment includes [Mailpit](https://mailpit.axllent.io/), a local SMTP server and web interface for testing emails during development.

When you run the development docker compose, Mailpit will be available at:

- **Web Interface**: [http://localhost:8025](http://localhost:8025) - View sent emails in a web UI
- **SMTP Server**: `localhost:1025` - Configure your app to send emails here

**SMTP Configuration for Development:**

Create a `.env` file in your project root with these settings:

```env
# Email Configuration for Mailpit (Development)
MAIL_FROM="noreply@veerify.local"
SMTP_HOST=localhost
SMTP_PORT=1025
SMTP_SECURE=false
SMTP_USER=
SMTP_PASS=
```

All emails sent by your application during development will be captured by Mailpit and displayed in the web interface, making it easy to test email verification, password resets, and other email functionality without sending real emails.

#### Visualize the database using drizzle studio

```bash
yarn db:studio
```

### Production

#### Build the application for production:

```bash
yarn build
```

`yarn build` compiles only; it never connects to or mutates a database. Run deployment migrations explicitly before starting a new release:

```bash
yarn db:migrate:deploy
```

Migration history is append-only: never edit a migration that may already have
been applied. If a constraint or index needs phased validation, add a new
forward migration and schedule the validation separately. This keeps existing
Drizzle journals valid and avoids making a deploy replay or skip an unrelated
range of migrations. For large installations, run the migration command as a
single controlled deployment job and monitor long-running backfills before
starting application replicas.

Preview/test data is always an explicit operation (`yarn db:seed` or `yarn db:seed:e2e`) and must never be part of a build or package-install hook. The container entrypoint runs deployment migration on start; compilation never seeds.

#### Configure the PostgreSQL database

You can connect to PostgreSQL in two ways:

**Option A — single connection string (recommended for hosted databases):**

```env
DATABASE_URL=postgres://user:password@host:5432/dbname?sslmode=require
```

**Option B — individual variables (used by local Docker setup):**

```env
PGHOST=localhost
PGPORT=5432
PGUSER=veerify
PGPASSWORD=veerifypassword
PGDATABASE=veerifydb
```

`DATABASE_URL` takes precedence when both are set.

#### Configure app and public-board domains

Use separate domains for the dashboard app and workspace public boards:

```env
# Dashboard app host (main app)
BETTER_AUTH_URL=https://app.veerify.io
APP_DASHBOARD_DOMAIN=app.veerify.io

# Public board base host (workspace subdomains)
APP_DOMAIN=veerify.io

# Optional deployment mode override ("self-hosted" or "cloud")
# If omitted, Veerify auto-detects cloud platforms from env vars.
APP_DEPLOYMENT_MODE=self-hosted
```

"Sign in with GitHub" and the Tasks GitHub integration run on one GitHub App. Register it and set the six
`GITHUB_APP_*` variables as described in [docs/github-app.md](docs/github-app.md); without them the GitHub sign-in
button is shown disabled.

The feedback GitHub integration (Feedback settings → GitHub: a repository per project, issues created from feedback)
still uses a separate GitHub OAuth app until Stage 07 moves it onto the App:

```env
GITHUB_CLIENT_ID=your-github-oauth-app-client-id
GITHUB_CLIENT_SECRET=your-github-oauth-app-client-secret
```

Its callback URL is `https://<your-dashboard-host>/api/auth/callback/github/integration` (a path below
`/api/auth/callback/github` is accepted by GitHub when that is the registered callback).

To enable product logo/banner uploads, configure storage:

```env
# Choose "local" or "s3"
STORAGE_DRIVER=local

# Local mode (self-host/dev default)
STORAGE_LOCAL_DIR=.data/storage
```

S3-compatible mode works with AWS S3, Cloudflare R2, and MinIO:

```env
STORAGE_DRIVER=s3
STORAGE_BUCKET=veerify-assets
STORAGE_REGION=auto
STORAGE_ENDPOINT=
STORAGE_ACCESS_KEY_ID=
STORAGE_SECRET_ACCESS_KEY=
STORAGE_FORCE_PATH_STYLE=false
STORAGE_PUBLIC_BASE_URL=
UPLOAD_TOKEN_SECRET=replace-with-long-random-secret
```

Provider examples:

- AWS S3: leave `STORAGE_ENDPOINT` empty, use region like `us-east-1`, optional `STORAGE_PUBLIC_BASE_URL` via CloudFront/custom domain.
- Cloudflare R2: set `STORAGE_ENDPOINT=https://<accountid>.r2.cloudflarestorage.com`, `STORAGE_REGION=auto`.
- MinIO (self-host): set `STORAGE_ENDPOINT=http://127.0.0.1:9000`, `STORAGE_FORCE_PATH_STYLE=true`.

For local dev with `docker-compose-dev.yml`, MinIO bootstraps bucket `veerify-assets` automatically. Use:

```env
STORAGE_DRIVER=s3
STORAGE_BUCKET=veerify-assets
STORAGE_REGION=us-east-1
STORAGE_ENDPOINT=http://127.0.0.1:9000
STORAGE_ACCESS_KEY_ID=minioadmin
STORAGE_SECRET_ACCESS_KEY=minioadmin
STORAGE_FORCE_PATH_STYLE=true
```

For local development, start the database with Docker Compose:

```bash
docker compose up -d
```

### Self-hosting on a VM

`docker-compose.yml` runs the full stack — the app, Postgres, [Valkey](https://valkey.io/) (Redis-protocol
broker for realtime + rate limiting), MinIO (S3-compatible object storage), and [Caddy](https://caddyserver.com/)
(reverse proxy + automatic HTTPS) — on a single machine. No other setup is required beyond Docker and DNS.

#### Prerequisites

- A VM (or bare-metal host) with Docker Engine and the Compose plugin installed.
- DNS `A`/`AAAA` records pointed at the VM's public IP:
  - `APP_DASHBOARD_DOMAIN` (e.g. `app.veerify.io`) — the dashboard/login/API host.
  - `APP_DOMAIN` (e.g. `veerify.io`) — the base host for workspace public boards.
  - `*.APP_DOMAIN` (e.g. `*.veerify.io`) — a wildcard record required for
    workspace public boards at `<workspace-slug>.APP_DOMAIN/<project>`; the base `APP_DOMAIN` record
    is still needed for the root host.
- A third record for `STORAGE_DOMAIN` (e.g. `assets.veerify.io`) pointed at the same IP. Uploads (logos,
  banners) are presigned directly against MinIO, so this host must be reachable from customers' browsers —
  it is proxied by Caddy, not exposed on its own port.
- Ports `80` and `443` open and free on the host (Caddy binds both; port 80 is required for ACME's HTTP-01
  challenge as well as HTTP→HTTPS redirects).
- Do not publish PostgreSQL, Valkey, or MinIO ports to the public host. The production Compose file keeps them
  on its private network; use a temporary SSH tunnel or an authenticated admin network when direct access is needed.

#### Environment

Copy `.env.example` to `.env` and fill in every value used by `docker-compose.yml` — at minimum:
`POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `APP_DOMAIN`,
`APP_DASHBOARD_DOMAIN`, SMTP settings pointed at a real relay (Mailpit is dev-only and is not part of the
production stack), `STORAGE_BUCKET`, `STORAGE_ACCESS_KEY_ID`, `STORAGE_SECRET_ACCESS_KEY`, `STORAGE_DOMAIN`,
and `UPLOAD_TOKEN_SECRET`. `STORAGE_ACCESS_KEY_ID`/`STORAGE_SECRET_ACCESS_KEY` double as the MinIO root
credentials — there is no separate MinIO admin password to set.

#### Marketing (optional)

The Marketing module works on self-hosted installs. Workspaces bring their own Claude, OpenAI, Firecrawl and
PageSpeed keys in Marketing settings; to let them save keys, set `SECRETS_ENCRYPTION_KEY`
(`openssl rand -base64 32`). Everything else is optional and only unlocks one capability:

| Variable                                                        | Unlocks                                                                                                                                                                                                                                |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FIRECRAWL_API_KEY`, `FIRECRAWL_API_URL`                        | Full site crawl for every workspace (point the URL at a self-hosted Firecrawl if you run one). Without it, workspaces without their own key get a basic audit of robots.txt, llms.txt, sitemap and home page                           |
| `PAGESPEED_API_KEY`                                             | Core Web Vitals in site audits                                                                                                                                                                                                         |
| `REDDIT_CLIENT_ID`, `REDDIT_CLIENT_SECRET`, `REDDIT_USER_AGENT` | Reddit mentions (register your own Reddit app; you are bound by Reddit's API terms)                                                                                                                                                    |
| `BLUESKY_IDENTIFIER`, `BLUESKY_APP_PASSWORD`                    | Bluesky mentions (use an app password)                                                                                                                                                                                                 |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`                      | Google Search Console data (clicks, impressions, queries). Create a Google OAuth web client with the Search Console API enabled and the redirect URI `<BETTER_AUTH_URL>/api/marketing/google/callback`; needs `SECRETS_ENCRYPTION_KEY` |
| `MARKETING_MAX_AUDIT_PAGES`, `MARKETING_MANUAL_AUDITS_PER_DAY`  | Crawl limits (defaults 50 pages, 3 manual audits per product per day; hard cap 500 pages)                                                                                                                                              |

To rotate `SECRETS_ENCRYPTION_KEY`, move the old value to `SECRETS_ENCRYPTION_KEY_PREVIOUS` and set a new key. Stored keys keep decrypting, but nothing re-encrypts them automatically, so keep the old key there until workspaces have re-saved their keys. Run exactly one app replica: the scheduled tasks run inside every app process. Deployment details are in `docs/plans/2026-09-21-coolify-deployment.md`; behind a proxy, see `docs/deployment-client-ip.md` for `TRUSTED_PROXIES`.

Hacker News mentions need nothing. Marketing settings shows an integration status panel listing what is
configured. After setting the variables and restarting, open Marketing settings, go to Integration status and
choose **Test all** (workspace owners and admins only). Each integration runs its cheapest real check (key validation, one
search, an encryption round trip, a Search Console token refresh) and shows what worked or what to fix;
nothing is generated and no key is shown. Tests are limited to 10 per hour per workspace, and Test all skips
integrations that are not configured.

##### Rotating `SECRETS_ENCRYPTION_KEY`

Workspace API keys and Google refresh tokens are encrypted with `SECRETS_ENCRYPTION_KEY`; each stored value records
which key wrapped it. To rotate:

1. Generate a new key (`openssl rand -base64 32`).
2. Set `SECRETS_ENCRYPTION_KEY_PREVIOUS` to the old value (comma-separated if you have several) and
   `SECRETS_ENCRYPTION_KEY` to the new one, then restart. Old values keep working.
3. The hourly `marketing:visibility-schedule` task re-encrypts everything still on an old key. Marketing settings
   > Integration status (Key encryption) shows "N keys are still encrypted with the previous key" until it reaches 0.
4. Once nothing is left, remove `SECRETS_ENCRYPTION_KEY_PREVIOUS`. A value that cannot be decrypted (for example a
   lost key) is reported in the server log by id and left alone; workspaces re-enter that key or reconnect Google.

##### Search Console and site address changes

- Changing a product's site address disconnects Search Console (the Google token is revoked, metrics are deleted)
  and deletes SEO audits and any competitor watch on the old host. Terms, AI visibility prompts and mentions are
  brand-level and kept. A connection whose property no longer matches the site address is never synced and is
  flagged "needs property".
- Reconnecting, disconnecting and deleting a product or organization revoke the stored Google token (best effort).
- The Google OAuth `state` is signed, expires after 10 minutes and is single-use: its nonce is recorded in
  `marketing_usage` (`oauth-nonce:<nonce>`) and a replayed callback is rejected.

#### Bring the stack up

```bash
docker compose up -d --build
```

This builds the app image, starts Postgres/Valkey/MinIO, creates the MinIO bucket, clears bucket-wide anonymous
access, and allows anonymous downloads only under `projects/` for public branding assets. Support mail and
attachment objects remain private even though the MinIO endpoint is reachable through Caddy. It then runs the
single migration/backfill service before the app begins serving and brings Caddy up in front of everything.
`docker compose logs -f migrate` shows migration output; `docker compose logs -f app` shows server startup.

#### Custom domains (`project.customDomain`)

When a project points a customer-owned domain at a project's public board, Caddy issues that domain's TLS
certificate automatically on first request (on-demand TLS) — no manual cert management, no restart. The
customer only needs a `CNAME`/`A` record pointing their domain at this VM; verification and DNS-target
guidance is the same as on the CNAME-based flow (see `CNAME_TARGET` above).

Certificate issuance for arbitrary hosts is gated by an `ask` check in `Caddyfile` so the proxy can't be
abused as an open certificate-issuance relay — see the comments in `Caddyfile` and D-07 in
`docs/plans/2026-08-11-support-platform/deltas.md` for what that endpoint needs to validate.

#### Preview the production build locally:

```bash
yarn preview
```

**Test credentials on preview deployments:**

Two seed accounts are available — one with a full workspace/project setup, one standalone personal account with no org affiliation:

| Account  | Email                    | Password      | Has org? |
| -------- | ------------------------ | ------------- | -------- |
| Org user | `test@preview.local`     | `password123` | Yes      |
| Personal | `personal@preview.local` | `password123` | No       |

## 📁 Project Structure

```
veerify/
├── components/
│   ├── sidebar/           # Navigation components
│   └── ui/               # shadcn-vue UI components
├── layouts/
│   ├── clean.vue         # Clean layout for auth pages
│   └── dashboard.vue     # Main dashboard layout
├── pages/
│   ├── dashboard/        # Main dashboard
│   ├── feedback/         # Feedback management
│   ├── workspace/       # Workspace settings (members, projects, API keys)
│   ├── project/         # Project settings (products, access, tools)
│   ├── reports/         # Analytics and reporting
│   ├── help/            # Help center
│   └── settings/        # Application settings
├── scripts/
│   └── seed.ts          # Preview database seed (org user + personal user)
└── assets/css/          # Global styles
```

## 🎨 UI Components (shadcn-vue)

This project uses [shadcn-vue](https://www.shadcn-vue.com/) for UI components. shadcn-vue provides beautifully designed, accessible components that you can copy and paste into your apps.

### How shadcn-vue Works

Unlike traditional component libraries, shadcn-vue components are **not installed as dependencies**. Instead, you copy the source code directly into your project. This gives you:

- **Full ownership** of the code - modify components as needed
- **No vendor lock-in** - components live in your codebase
- **Customizable** - easily adapt components to your design system
- **Tree-shakable** - only include what you use

### Adding Components

To add a new shadcn-vue component to your project, use the CLI:

```bash
# Add a specific component
npx shadcn-vue@latest add button

# Add multiple components
npx shadcn-vue@latest add button card dialog

# List all available components
npx shadcn-vue@latest list
```

Components will be added to the `components/ui/` directory and can be used like any other Vue component. There is no need to import them, as they are automatically imported by Nuxt.

```vue
<template>
  <div>
    <Button variant="default">Submit Feedback</Button>
    <Button variant="destructive">Delete</Button>
    <Button variant="outline" size="sm">Vote</Button>
  </div>
</template>
```

### Component Configuration

The shadcn-vue configuration is stored in `components.json`:

- **Style**: New York design system
- **TypeScript**: Fully typed components
- **Tailwind**: Custom CSS variables for theming
- **Icons**: Lucide icon library integration

## 🔧 Available Pages

- **Dashboard** (`/dashboard`) - Overview of feedback metrics and activity
- **Feedback** (`/feedback`) - Main feedback management interface
- **Analytics** (`/reports`) - Detailed analytics and insights
- **Workspace** (`/workspace`) - Members, projects, API keys and integrations
- **Project settings** (`/project/settings`) - Products, members & access, tools, domain
- **Help Center** (`/help`) - User documentation and support
- **Settings** (`/settings`) - Application configuration
- **API Docs** (`/api-docs`) - Interactive Scalar reference backed by `/api/openapi.json`

## 🤝 Contributing

1. Fork the repository
2. Create your feature branch (`git checkout -b feature/amazing-feature`)
3. Commit your changes (`git commit -m 'Add some amazing feature'`)
4. Push to the branch (`git push origin feature/amazing-feature`)
5. Open a Pull Request

## License

This project is licensed under the **GNU Affero General Public License v3.0 (AGPL-3.0-only)**.

- Source code and derivatives must remain under the same license when distributed
- Networked/hosted modified versions must also provide source to users
- Commercial use is permitted under AGPL terms

See [LICENSE](./LICENSE) for the full terms.

## 📚 Learn More

- [Nuxt 3 Documentation](https://nuxt.com/docs/getting-started/introduction)
- [shadcn-vue Documentation](https://www.shadcn-vue.com/)
- [Tailwind CSS Documentation](https://tailwindcss.com/docs)
- [Vue 3 Documentation](https://vuejs.org/guide/)
