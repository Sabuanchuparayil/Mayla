import { getAppBaseUrl } from '@/lib/app-url';
import { db } from '@/lib/db';
import { getStripe } from '@/lib/stripe';

export type Tier = 'FREE' | 'GOLD' | 'PLATINUM';

export function isStripeMockMode(): boolean {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key || key.length < 20) return true;
  if (key.includes('placeholder') || key.includes('mock') || key.includes('dummy')) return true;
  return false;
}

const STRIPE_PRICES: Record<'GOLD' | 'PLATINUM', string | undefined> = {
  GOLD: process.env.STRIPE_PRICE_GOLD,
  PLATINUM: process.env.STRIPE_PRICE_PLATINUM,
};

const SWIPE_LIMITS: Record<Tier, number | null> = {
  // 5/day never becomes a habit, so nothing ever converts. 20 does both.
  FREE: 20,
  GOLD: null,
  PLATINUM: null,
};

// A failed payment must not lock someone out of a conversation mid-sentence.
// Stripe's dunning retries for days; keep the paid tier for a short window
// after the billing period ends, then fall back to Free.
const PAST_DUE_GRACE_DAYS = 3;

// Anchored to the billing period end Stripe set, not to when the failure
// arrived: every dunning retry must not restart the clock. A subscription with
// no period end gets one stamped when it first goes past due (see
// markPastDue), so the grace always has something to count from.
function pastDueGraceEndsAt(expiresAt: Date): Date {
  return new Date(expiresAt.getTime() + PAST_DUE_GRACE_DAYS * 24 * 60 * 60 * 1000);
}

export async function getUserTier(userId: string): Promise<Tier> {
  const sub = await db.subscription.findUnique({ where: { userId } });
  if (!sub) return 'FREE';

  if (sub.status === 'ACTIVE') {
    if (sub.expiresAt && sub.expiresAt < new Date()) return 'FREE';
    return sub.tier;
  }

  if (sub.status === 'PAST_DUE' && sub.expiresAt && Date.now() < pastDueGraceEndsAt(sub.expiresAt).getTime()) {
    return sub.tier;
  }

  return 'FREE';
}

export async function ensureSubscription(userId: string) {
  return db.subscription.upsert({
    where: { userId },
    create: { userId, tier: 'FREE', status: 'ACTIVE' },
    update: {},
  });
}

export function getSwipeLimit(tier: Tier): number | null {
  return SWIPE_LIMITS[tier];
}

export async function mockUpgrade(userId: string, tier: 'GOLD' | 'PLATINUM') {
  const expiresAt = new Date();
  expiresAt.setDate(expiresAt.getDate() + 30);
  return db.subscription.upsert({
    where: { userId },
    create: { userId, tier, status: 'ACTIVE', expiresAt },
    update: { tier, status: 'ACTIVE', expiresAt },
  });
}

export async function mockCancel(userId: string) {
  return db.subscription.update({
    where: { userId },
    data: {
      tier: 'FREE',
      status: 'CANCELLED',
      expiresAt: null,
      stripeSubscriptionId: null,
    },
  });
}

export async function createCheckoutSession(
  userId: string,
  tier: 'GOLD' | 'PLATINUM',
  userEmail?: string | null,
): Promise<{ checkoutUrl: string | null; mock: boolean }> {
  if (isStripeMockMode()) {
    return { checkoutUrl: null, mock: true };
  }

  const priceId = STRIPE_PRICES[tier];
  if (!priceId) {
    throw new Error(`Missing Stripe price ID for ${tier}. Set STRIPE_PRICE_${tier} env var.`);
  }

  await ensureSubscription(userId);
  const existing = await db.subscription.findUnique({ where: { userId } });
  const stripe = getStripe();
  const appUrl = getAppBaseUrl();

  let customerId = existing?.stripeCustomerId ?? undefined;
  if (!customerId) {
    const customer = await stripe.customers.create({
      email: userEmail ?? undefined,
      metadata: { userId },
    });
    customerId = customer.id;
    await db.subscription.update({
      where: { userId },
      data: { stripeCustomerId: customerId },
    });
  }

  const session = await stripe.checkout.sessions.create({
    mode: 'subscription',
    customer: customerId,
    line_items: [{ price: priceId, quantity: 1 }],
    success_url: `${appUrl}/settings?checkout=success&tier=${tier}`,
    cancel_url: `${appUrl}/settings?checkout=cancelled`,
    metadata: { userId, tier },
    subscription_data: { metadata: { userId, tier } },
  });

  return { checkoutUrl: session.url, mock: false };
}

export async function activateSubscriptionFromStripe(
  userId: string,
  tier: 'GOLD' | 'PLATINUM',
  stripeCustomerId?: string | null,
  stripeSubscriptionId?: string | null,
  currentPeriodEnd?: Date | null,
) {
  // Stripe owns the billing period; the +30 fallback only covers a webhook that
  // could not read it.
  const expiresAt = currentPeriodEnd ?? new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

  return db.subscription.upsert({
    where: { userId },
    create: {
      userId,
      tier,
      status: 'ACTIVE',
      expiresAt,
      stripeCustomerId: stripeCustomerId ?? null,
      stripeSubscriptionId: stripeSubscriptionId ?? null,
    },
    update: {
      tier,
      status: 'ACTIVE',
      expiresAt,
      ...(stripeCustomerId ? { stripeCustomerId } : {}),
      ...(stripeSubscriptionId ? { stripeSubscriptionId } : {}),
    },
  });
}

export async function cancelSubscription(userId: string): Promise<{ mock: boolean }> {
  if (isStripeMockMode()) {
    await mockCancel(userId);
    return { mock: true };
  }

  const sub = await db.subscription.findUnique({ where: { userId } });
  if (!sub?.stripeSubscriptionId) {
    await mockCancel(userId);
    return { mock: false };
  }

  const stripe = getStripe();
  await stripe.subscriptions.cancel(sub.stripeSubscriptionId);
  await mockCancel(userId);
  return { mock: false };
}

async function markPastDue(where: { userId: string } | { stripeCustomerId: string }) {
  await db.subscription.updateMany({ where, data: { status: 'PAST_DUE' } });
  // Only a missing period end is filled in; a real one must keep anchoring the
  // grace so repeated dunning failures do not restart it.
  await db.subscription.updateMany({
    where: { ...where, status: 'PAST_DUE', expiresAt: null },
    data: { expiresAt: new Date() },
  });
}

export async function markSubscriptionPastDue(userId: string) {
  await markPastDue({ userId });
}

export async function markSubscriptionPastDueByCustomer(stripeCustomerId: string) {
  await markPastDue({ stripeCustomerId });
}

/**
 * Stripe does not deliver events in order. Records `at` as the newest event
 * applied to this subscription and returns false when a newer one already was,
 * so a delayed `updated(active)` cannot undo a `deleted`. A subscription that
 * does not exist yet has nothing to be stale against.
 */
export async function claimSubscriptionEvent(
  where: { userId: string } | { stripeSubscriptionId: string },
  at: Date,
): Promise<boolean> {
  const row = await db.subscription.findFirst({ where, select: { id: true } });
  if (!row) return true;

  const { count } = await db.subscription.updateMany({
    where: { id: row.id, OR: [{ lastStripeEventAt: null }, { lastStripeEventAt: { lte: at } }] },
    data: { lastStripeEventAt: at },
  });
  return count > 0;
}

export function tierFeatures(tier: Tier) {
  return {
    tier,
    unlimitedSwipes: tier !== 'FREE',
    seeWhoLikedYou: tier !== 'FREE',
    readReceipts: tier === 'PLATINUM',
    weeklyBoost: tier === 'PLATINUM',
    swipeLimit: SWIPE_LIMITS[tier],
    goalFilters: tier === 'FREE' ? 0 : tier === 'GOLD' ? 1 : 7,
    priorityPlacement: tier === 'PLATINUM',
    lookingForYou: tier === 'PLATINUM',
    canSeeAvailability: tier !== 'FREE',
    dateRequestsPerWeek: tier === 'FREE' ? 0 : tier === 'GOLD' ? 3 : null,
    incognitoMode: tier !== 'FREE',
    canSendGifts: tier !== 'FREE',
    premiumDreamDates: tier === 'PLATINUM',
    photoPrivacyControls: tier !== 'FREE',
  };
}
