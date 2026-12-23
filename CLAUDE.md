# Mayla — Project Brief for AI Coding Assistants

## Project Overview

Mayla is a verified social discovery (dating) PWA targeting the Middle East market. Every user is selfie-verified, every photo is face-matched, and the app runs entirely as a Progressive Web App — no app store dependency.

## Deployment

- **Hosting:** Docker behind a reverse proxy (managed via Coolify)
- **TLS:** terminated at the proxy; the tunnel URL and server addresses are kept out of this file

See the private deployment notes for hostnames, IPs and credentials.

## Tech Stack

### Frontend

- **Framework:** Next.js 15+ (App Router)
- **Language:** TypeScript (strict mode)
- **Styling:** Tailwind CSS
- **State Management:** Zustand
- **Real-time:** Socket.IO Client
- **Runtime:** Custom Node.js server (`server.ts` compiled via `tsx`)

### Backend

- **Runtime:** Node.js 22 (Alpine) via Docker
- **API:** Next.js API Routes (all routes use `export const dynamic = 'force-dynamic'`)
- **Authentication:** JWT (`jose`) — access tokens (15 min) + refresh tokens (30 days)
- **OTP:** Redis-backed, 6-digit, 5-minute TTL (fixed `123456` in development only)
- **Validation:** Zod
- **File Upload:** AWS S3 (UAE region `me-central-1`; backups are also copied to a second region outside the Gulf — see `docs/RUNBOOK-backups.md`)
- **Face Verification:** AWS Rekognition (`MOCK_VERIFICATION=true` in dev)
- **Payments:** Stripe (test mode)

### Databases

**IMPORTANT: We use PostGIS, NOT plain PostgreSQL.**

| Database | Image | Purpose |
|----------|-------|---------|
| PostGIS | `postgis/postgis:17-3.5-alpine` | Users, profiles, matches, payments, geo-queries |
| Redis 7 | `redis:7` | Sessions, cache, OTP, rate limiting, BullMQ |
| MongoDB 7 | `mongo:7` | Chat messages (high write volume) |

### PostGIS Details

- **ORM:** Prisma with `@prisma/adapter-pg` (pg Pool)
- **Geo Extension:** PostGIS — `geography(Point,4326)` type
- **Geo Queries:** `ST_DWithin`, `ST_DDistance` for proximity
- **Schema:** `prisma/schema.prisma`
- **Migration:** `npx prisma migrate deploy`
- **Client:** `npx prisma generate` (output gitignored, generated at build)
- **Proxy Pattern:** `db` export uses Proxy to lazy-initialize PrismaClient

### Redis Details

- **Client:** ioredis with `lazyConnect: true`
- **Connection:** `REDIS_URL` env var
- **Used for:** OTP, rate limiting, session cache, BullMQ, presence

### MongoDB Details

- **Client:** Mongoose
- **Connection:** `MONGODB_URL` (falls back to `MONGODB_URI`)
- **Used for:** Chat messages only (`Message` model)
- **Pattern:** `connectMongoDB()` — lazy, called only when needed

## Project Structure

```
mayla/
├── prisma/                    # PostGIS schema & migrations
├── src/
│   ├── app/
│   │   ├── (auth)/            # Login, verify pages
│   │   ├── (app)/             # Authenticated pages (discover, nearby, chat)
│   │   ├── (onboarding)/      # Onboarding flow
│   │   ├── admin/             # Admin dashboard
│   │   ├── api/               # API routes (all force-dynamic)
│   │   └── actions/           # Server actions
│   ├── components/
│   ├── lib/                   # db, redis, mongodb, auth, otp, rate-limit, stripe, queues, socket-io
│   ├── socket/                # WebSocket handlers
│   ├── models/                # Mongoose models
│   └── hooks/
├── server.ts                  # Custom Node.js server (Next.js + Socket.IO)
├── Dockerfile
└── docker-compose.yml
```

## Build & Deploy

- Multi-stage Docker: deps → builder → migrate → runner. The runner holds only Next's `output: 'standalone'` folder, `dist/server.cjs` (esbuild bundle of `server.ts` + `src/`, built by `npm run build:server`) and the Prisma CLI under `/opt/migrate` — no tsx, TypeScript, source tree or repo `node_modules`
- Dummy env vars during build (no DB connections at build time)
- `npx prisma generate` during build
- `CMD` runs `prisma migrate deploy` from `/opt/migrate`, then `node server.cjs` — migrations run at container start
- Next's tracer copies only files the route handlers reached, so most packages in the standalone `node_modules` are partial (`ioredis`, `dotenv` hold only a package.json). `build:server` therefore keeps just `next`, `mongoose` (must be a single shared copy) and `sharp` external, bundles everything else, and fails the build if an external cannot be resolved. `npm run test:smoke:prod` boots that exact layout
- `GET /api/health` probes Postgres, Redis and MongoDB for the platform healthcheck
- All API routes: `export const dynamic = 'force-dynamic'`
- Docker network: `coolify` — app joins this network for internal DB hostnames

## Phase 1 liquidity switches

Both are inert unless set, so a deploy without them behaves exactly as before.

- `CITY_GATE_MIN_WOMEN` — verified women a city must hold before a man may finish onboarding there. Below the threshold the profile is saved and the man is waitlisted (`waitlist_entries`); unset or `0` disables the gate. When enabled, a male profile must supply a city and the legacy single-name onboarding payload is refused.
- `CITY_GATE_MEN_PER_WOMAN` — optional cap on admitted men per verified woman in a city (needs the gate on). The waitlist sweep admits oldest-first up to the open seats instead of the whole queue; unset or `0` means no cap beyond the threshold.
- `FOUNDING_MEMBER_LIMIT` — size of the Founding Member cohort (default 1000). Each member gets the badge and permanent priority placement.

## Phase 2 monetisation

- **Pricing book:** one Stripe Price per market (`AE`/`SA`/`EG`) and plan; amounts live in Stripe. Env names are listed in `.env.example` (`STRIPE_PRICE_<TIER>_<WEEKLY|MONTHLY>_<MARKET>`, `STRIPE_PRICE_PACK_<SKU>_<MARKET>`). A market with no Price for an item simply does not sell it.
- **Credits** (`credit_balances` + append-only `credit_ledger`): Notes, Boosts, Reveals. Every grant/spend carries a unique idempotency key; spends and their effect commit in one transaction.
- **Tax:** Stripe Tax is on for every real sale (`STRIPE_AUTOMATIC_TAX=false` to opt out). Stripe Prices must have `tax_behavior` set.
- **Mock payments never run in production:** with no real Stripe key a production deploy returns 503 for purchases instead of granting them.
- **Tickets:** paid events hold seats with a pending order (30 min), tickets are issued only by the signed webhook, door check-in is a conditional update on the ticket code.
- Women stay free on messaging; verification is never charged.

## Tests

- `npm test` (Vitest) runs unit tests and integration tests against a **real PostGIS and Redis**; CI provides both as service containers.
- Point `DATABASE_URL` at a database whose name ends in `_test` (the suite refuses anything else) and run `npx prisma migrate deploy` against it first. Tests create their own users and delete them afterwards.
- Route handlers are called directly with a Bearer token, since `cookies()` only exists inside a Next request.
- Concurrency tests (last seat, duplicate webhooks, simultaneous spends) only fail under load, so if one looks flaky, run it repeatedly under CPU load rather than rerunning until green.

## Critical Rules

1. **Database is PostGIS** — use `postgis/postgis:17-3.5-alpine`. Geo uses PostGIS functions.
2. **Lazy DB clients** — Proxy for Prisma, `lazyConnect` for Redis, function call for MongoDB.
3. **All API routes** must include `export const dynamic = 'force-dynamic'` as the first line.
4. **Cookies:** `secure: false` during HTTP testing; `secure: true` in production HTTPS.
5. **Server uses `tsx` in development** (`npm run dev`) and an esbuild bundle in production (`npm run build:server`) — no separate tsc step for `server.ts` either way.
6. **No predictable OTP in production** — the fixed `123456` code is returned only when `NODE_ENV !== 'production'`; there is no override switch.

See also `@AGENTS.md` for Next.js version-specific notes.
