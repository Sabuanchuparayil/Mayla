import { randomUUID } from 'crypto';
import { AppError, ErrorCodes } from '@/lib/api/errors';
import { getAppBaseUrl } from '@/lib/app-url';
import { clawbackCredits, grantCredits } from '@/lib/credits';
import { db } from '@/lib/db';
import {
  checkoutTaxOptions,
  getOrCreateStripeCustomer,
  shouldMockPayments,
  type Market,
} from '@/lib/payments';
import { CREDIT_PACKS, packPriceId, type PackSku } from '@/lib/pricing';
import { getStripe } from '@/lib/stripe';
import { track } from '@/lib/analytics';

/** Metadata that marks a Checkout Session as a credit-pack purchase. */
export const PACK_KIND = 'credit_pack';

export async function purchasePack(
  userId: string,
  sku: PackSku,
  market: Market,
  email?: string | null,
): Promise<{ checkoutUrl: string | null; mock: boolean }> {
  const pack = CREDIT_PACKS[sku];

  if (shouldMockPayments()) {
    // Development only (see shouldMockPayments); each call is a fresh purchase.
    await grantCredits(userId, pack.type, pack.quantity, `mock-purchase:${sku}`, `mock:${randomUUID()}`);
    return { checkoutUrl: null, mock: true };
  }

  const priceId = packPriceId(sku, market);
  if (!priceId) {
    throw new AppError(ErrorCodes.NOT_FOUND, `${sku} is not available in ${market}`, 404);
  }

  const appUrl = getAppBaseUrl();
  const session = await getStripe().checkout.sessions.create({
    mode: 'payment',
    customer: await getOrCreateStripeCustomer(userId, email),
    line_items: [{ price: priceId, quantity: 1 }],
    success_url: `${appUrl}/settings?checkout=success&pack=${sku}`,
    cancel_url: `${appUrl}/settings?checkout=cancelled`,
    metadata: { kind: PACK_KIND, userId, sku, market },
    ...checkoutTaxOptions(),
  });

  return { checkoutUrl: session.url, mock: false };
}

/**
 * Credits a paid pack purchase. Called from the signed webhook, keyed on the
 * Checkout Session so the several events Stripe may send for one payment credit
 * it once.
 */
function paymentIntentId(
  value: string | { id?: string } | null | undefined,
): string | null {
  if (typeof value === 'string') return value;
  return value?.id ?? null;
}

export async function fulfilPackPurchase(
  session: {
    id?: string;
    metadata?: Record<string, string | undefined>;
    payment_status?: string;
    payment_intent?: string | { id?: string } | null;
  },
): Promise<void> {
  const { userId, sku } = session.metadata ?? {};
  if (session.metadata?.kind !== PACK_KIND || !userId || !sku || !session.id) return;
  if (!(sku in CREDIT_PACKS)) return;
  // Asynchronous methods complete the session before the money arrives.
  if (session.payment_status !== 'paid') return;

  const pack = CREDIT_PACKS[sku as PackSku];
  const intentId = paymentIntentId(session.payment_intent);
  const granted = await grantCredits(userId, pack.type, pack.quantity, `purchase:${sku}`, `stripe:${session.id}`);
  await db.creditPackPurchase.upsert({
    where: { stripeSessionId: session.id },
    create: {
      userId,
      sku,
      type: pack.type,
      quantity: pack.quantity,
      stripeSessionId: session.id,
      stripePaymentIntentId: intentId,
    },
    update: intentId ? { stripePaymentIntentId: intentId } : {},
  });
  if (granted) track(userId, 'purchase_completed', { kind: 'credit_pack', sku });
}

/** Takes back a pack's credits after Stripe reports a full refund. */
export async function recordPackRefund(paymentIntentId: string): Promise<void> {
  const purchase = await db.creditPackPurchase.findUnique({
    where: { stripePaymentIntentId: paymentIntentId },
  });
  if (!purchase || purchase.refundedAt) return;

  await clawbackCredits(
    purchase.userId,
    purchase.type,
    purchase.quantity,
    `refund:${purchase.sku}`,
    `refund-pack:${purchase.stripeSessionId}`,
  );
  await db.creditPackPurchase.updateMany({
    where: { id: purchase.id, refundedAt: null },
    data: { refundedAt: new Date() },
  });
}
