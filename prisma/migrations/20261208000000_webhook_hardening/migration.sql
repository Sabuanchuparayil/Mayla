-- Idempotency claim + out-of-order guard for Stripe webhooks.
ALTER TABLE "stripe_events" ADD COLUMN "processedAt" TIMESTAMP(3);
-- Rows written before this column existed were recorded only after success.
UPDATE "stripe_events" SET "processedAt" = "createdAt";

ALTER TABLE "subscriptions" ADD COLUMN "lastStripeEventAt" TIMESTAMP(3);
