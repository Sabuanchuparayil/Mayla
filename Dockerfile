# ── Stage 1: dependencies (everything: the build needs dev tooling) ──
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

# ── Stage 2: build ──
FROM node:22-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .

# Dummy env vars — Next.js must not connect to DBs at build time
ENV DATABASE_URL="postgresql://build:build@localhost:5432/build"
ENV REDIS_URL="redis://localhost:6379"
ENV MONGODB_URL="mongodb://localhost:27017/build"
ENV JWT_SECRET="build_time_dummy_secret_key_32chars!!"
ENV JWT_REFRESH_SECRET="build_time_dummy_refresh_key_32chars!"
ENV NEXT_PUBLIC_APP_URL="http://localhost:3000"

RUN npx prisma generate
# `next build` writes a standalone server folder (see next.config.ts); build:server
# then bundles server.ts + src/ into one file so the image needs neither tsx,
# TypeScript, the source tree nor the repo's node_modules.
RUN npm run build && npm run build:server

# ── Stage 3: migration tooling ──
# The Prisma CLI is ~200 MB with its dependencies and runs once at start-up, so
# it is installed on its own rather than dragging the whole dependency tree
# into the image. Versions come from package.json so they cannot drift.
FROM node:22-alpine AS migrate
WORKDIR /opt/migrate
COPY package.json /tmp/package.json
RUN npm init -y >/dev/null \
 && npm install --omit=dev --no-audit --no-fund \
      "prisma@$(node -p "require('/tmp/package.json').dependencies.prisma.replace(/^[^0-9]*/, '')")" \
      "dotenv@$(node -p "require('/tmp/package.json').dependencies.dotenv.replace(/^[^0-9]*/, '')")"
COPY prisma ./prisma
COPY prisma.config.ts ./

# ── Stage 4: runtime ──
FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

RUN addgroup --system --gid 1001 nodejs && adduser --system --uid 1001 mayla

COPY --from=builder --chown=mayla:nodejs /app/.next/standalone ./
COPY --from=builder --chown=mayla:nodejs /app/.next/static ./.next/static
COPY --from=builder --chown=mayla:nodejs /app/public ./public
COPY --from=builder --chown=mayla:nodejs /app/dist/server.cjs ./server.cjs
COPY --from=migrate --chown=mayla:nodejs /opt/migrate /opt/migrate

USER mayla
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# Migrations run at container start, not at build: the build machine has no database.
CMD ["sh", "-c", "cd /opt/migrate && ./node_modules/.bin/prisma migrate deploy && cd /app && exec node server.cjs"]
