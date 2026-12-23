-- Paid credit packs, so a Stripe refund can reverse the grant.
CREATE TABLE "credit_pack_purchases" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "type" "CreditType" NOT NULL,
    "quantity" INTEGER NOT NULL,
    "stripeSessionId" TEXT NOT NULL,
    "stripePaymentIntentId" TEXT,
    "refundedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "credit_pack_purchases_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "credit_pack_purchases_stripeSessionId_key" ON "credit_pack_purchases"("stripeSessionId");
CREATE UNIQUE INDEX "credit_pack_purchases_stripePaymentIntentId_key" ON "credit_pack_purchases"("stripePaymentIntentId");
CREATE INDEX "credit_pack_purchases_userId_idx" ON "credit_pack_purchases"("userId");

ALTER TABLE "credit_pack_purchases" ADD CONSTRAINT "credit_pack_purchases_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
