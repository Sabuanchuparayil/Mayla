-- City ratio gate: men below the verified-women threshold wait here instead of
-- joining discovery.
CREATE TABLE "waitlist_entries" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "gender" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "waitlist_entries_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "waitlist_entries_userId_key" ON "waitlist_entries"("userId");
CREATE INDEX "waitlist_entries_city_idx" ON "waitlist_entries"("city");

ALTER TABLE "waitlist_entries" ADD CONSTRAINT "waitlist_entries_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Squad founders are hosts; the role is additive so existing OWNER rows stay valid.
ALTER TYPE "SquadRole" ADD VALUE 'HOST';

-- Stripe billing correctness: a failed invoice marks the subscription past due
-- instead of silently staying ACTIVE.
ALTER TYPE "SubscriptionStatus" ADD VALUE 'PAST_DUE';

-- Webhook idempotency: Stripe retries deliveries.
CREATE TABLE "stripe_events" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stripe_events_pkey" PRIMARY KEY ("id")
);
