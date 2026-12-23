import type Stripe from 'stripe';
import { AppError, ErrorCodes } from '@/lib/api/errors';
import { db } from '@/lib/db';
import { getStripe } from '@/lib/stripe';

export function isStripeMockMode(): boolean {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key || key.length < 20) return true;
  if (key.includes('placeholder') || key.includes('mock') || key.includes('dummy')) return true;
  return false;
}

/**
 * Whether a purchase should be simulated instead of sent to Stripe. Mock mode
 * grants paid things for free, so it exists only outside production: a
 * production deploy without Stripe keys refuses to sell rather than give away.
 */
export function shouldMockPayments(): boolean {
  if (!isStripeMockMode()) return false;
  if (process.env.NODE_ENV === 'production') {
    throw new AppError(ErrorCodes.INTERNAL_ERROR, 'Payments are not configured', 503);
  }
  return true;
}

export const MARKETS = ['AE', 'SA', 'EG'] as const;
export type Market = (typeof MARKETS)[number];

export const MARKET_CURRENCY: Record<Market, string> = { AE: 'aed', SA: 'sar', EG: 'egp' };

export function defaultMarket(): Market {
  const raw = process.env.DEFAULT_MARKET?.toUpperCase();
  return MARKETS.find((m) => m === raw) ?? 'AE';
}

/** The price book a user is sold from: their profile country, else the default. */
export async function marketForUser(userId: string): Promise<Market> {
  const profile = await db.profile.findUnique({ where: { userId }, select: { country: true } });
  const country = profile?.country?.toUpperCase();
  return MARKETS.find((m) => m === country) ?? defaultMarket();
}

/**
 * Stripe Tax on every real sale. Money is taken with VAT calculated, or not at
 * all: if Stripe Tax is not activated on the account, session creation fails
 * loudly instead of charging without it. `STRIPE_AUTOMATIC_TAX=false` is the
 * explicit opt-out for an account that handles tax some other way.
 *
 * Subscription prices carry their own `tax_behavior`, set when the Price is
 * created in Stripe; one-off lines built here use `taxBehavior()`.
 */
export function taxEnabled(): boolean {
  return process.env.STRIPE_AUTOMATIC_TAX !== 'false';
}

export function taxBehavior(): 'inclusive' | 'exclusive' {
  return process.env.STRIPE_TAX_BEHAVIOR === 'exclusive' ? 'exclusive' : 'inclusive';
}

export function checkoutTaxOptions(): Pick<
  Stripe.Checkout.SessionCreateParams,
  'automatic_tax' | 'billing_address_collection' | 'customer_update'
> {
  if (!taxEnabled()) return {};
  return {
    automatic_tax: { enabled: true },
    billing_address_collection: 'required',
    customer_update: { address: 'auto', name: 'auto' },
  };
}

/** One Stripe customer per user, remembered on their subscription row. */
export async function getOrCreateStripeCustomer(
  userId: string,
  email?: string | null,
): Promise<string> {
  await db.subscription.upsert({
    where: { userId },
    create: { userId, tier: 'FREE', status: 'ACTIVE' },
    update: {},
  });
  const existing = await db.subscription.findUnique({
    where: { userId },
    select: { stripeCustomerId: true },
  });
  if (existing?.stripeCustomerId) return existing.stripeCustomerId;

  const customer = await getStripe().customers.create({
    email: email ?? undefined,
    metadata: { userId },
  });
  await db.subscription.update({ where: { userId }, data: { stripeCustomerId: customer.id } });
  return customer.id;
}
