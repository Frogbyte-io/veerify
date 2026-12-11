# syntax=docker/dockerfile:1

# ---- deps ----------------------------------------------------------------
# Installs the full dependency tree (incl. devDependencies) once, shared by
# the build stage and copied into the runtime stage. devDependencies are kept
# at runtime because the dedicated migration service runs `drizzle-kit migrate`
# before the app service starts. See the entrypoint below.
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json yarn.lock ./
RUN yarn install --frozen-lockfile

# ---- build -----------------------------------------------------------------
FROM node:22-alpine AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# Compile only. Database migration remains an explicit runtime operation in
# docker-entrypoint.sh; no image-build or install hook mutates a database.
# The default heap is no longer enough for the client and server bundles.
# SMTP_AUTH_PLACEHOLDERS=true builds Nodemailer's `auth` keys with placeholder values, so
# NUXT_NODEMAILER_AUTH_USER / _PASS can set the real login at runtime without baking secrets into the
# image (docs/plans/2026-09-21-coolify-deployment.md, Mail). Production on Coolify sets it.
ARG SMTP_AUTH_PLACEHOLDERS=
RUN if [ "$SMTP_AUTH_PLACEHOLDERS" = "true" ]; then \
      export SMTP_USER=runtime-config-placeholder SMTP_PASS=runtime-config-placeholder; \
    fi; \
    NODE_OPTIONS=--max-old-space-size=6144 yarn build

# ---- runtime -----------------------------------------------------------------
FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000

# Non-root user
RUN addgroup -S nodejs && adduser -S nuxt -G nodejs

COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/.output ./.output
COPY --from=build /app/drizzle.config.ts ./drizzle.config.ts
COPY --from=build /app/server/database/migrations ./server/database/migrations
COPY --from=build /app/server/database/schema ./server/database/schema
COPY --from=build /app/server/database/connection-config.ts ./server/database/connection-config.ts
COPY --from=build /app/scripts/backfill-project-domains.ts ./scripts/backfill-project-domains.ts
COPY --from=build /app/scripts/backfill-critter-avatars.ts ./scripts/backfill-critter-avatars.ts
COPY --from=build /app/package.json ./package.json
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh && chown -R nuxt:nodejs /app

USER nuxt

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- --spider http://127.0.0.1:3000/ || exit 1

ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["node", ".output/server/index.mjs"]
