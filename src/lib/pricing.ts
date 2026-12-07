import { getStripe } from '@/lib/stripe';
import { defaultMarket, shouldMockPayments, type Market } from '@/lib/payments';
import type { CreditType } from '@/generated/prisma/client';

export type PaidTier = 'GOLD' | 'PLATINUM';
export type Plan = 'WEEKLY' | 'MONTHLY';

export const PLAN_DAYS: Record<Plan, number> = { WEEKLY: 7, MONTHLY: 30 };

/**
 * Consumable packs. Quantities are fixed here; amounts live in Stripe on the
 * Price named by `STRIPE_PRICE_PACK_<SKU>_<MARKET>`, so changing a price never
 * needs a deploy and each market is sold in its own currency.
 */
export const CREDIT_PACKS = {
  NOTE_5: { type: 'NOTE', quantity: 5 },
  NOTE_20: { type: 'NOTE', quantity: 20 },
  BOOST_1: { type: 'BOOST', quantity: 1 },
  BOOST_5: { type: 'BOOST', quantity: 5 },
  REVEAL_3: { type: 'REVEAL', quantity: 3 },
} as const satisfies Record<string, { type: CreditType; quantity: number }>;

export type PackSku = keyof typeof CREDIT_PACKS;

export function isPackSku(value: string): value is PackSku {
  return Object.hasOwn(CREDIT_PACKS, value);
}

export function subscriptionPriceId(tier: PaidTier, plan: Plan, market: Market): string | null {
  const specific = process.env[`STRIPE_PRICE_${tier}_${plan}_${market}`];
  if (specific) return specific;
  // The original single monthly price is a price in the default market only;
  // selling it to another market would bill the wrong currency.
  if (plan === 'MONTHLY' && market === defaultMarket()) {
    return process.env[`STRIPE_PRICE_${tier}`] ?? null;
  }
  return null;
}

export function packPriceId(sku: PackSku, market: Market): string | null {
  return process.env[`STRIPE_PRICE_PACK_${sku}_${market}`] ?? null;
}

export type DisplayPrice = {
  amountMinor: number | null;
  currency: string | null;
};

const CACHE_MS = 10 * 60 * 1000;
const priceCache = new Map<string, { at: number; value: DisplayPrice }>();

/** What Stripe will charge, for display. Cached because prices rarely change. */
export async function displayPrice(priceId: string): Promise<DisplayPrice> {
  const hit = priceCache.get(priceId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;

  const price = await getStripe().prices.retrieve(priceId);
  const value = { amountMinor: price.unit_amount, currency: price.currency };
  priceCache.set(priceId, { at: Date.now(), value });
  return value;
}

export type PriceBook = {
  market: Market;
  mock: boolean;
  plans: { tier: PaidTier; plan: Plan; price: DisplayPrice }[];
  packs: { sku: PackSku; type: CreditType; quantity: number; price: DisplayPrice }[];
};

/** Everything purchasable in a market; anything without a configured Price is left out. */
export async function priceBook(market: Market): Promise<PriceBook> {
  const mock = shouldMockPayments();
  const noPrice: DisplayPrice = { amountMinor: null, currency: null };

  const plans = await Promise.all(
    (['GOLD', 'PLATINUM'] as const).flatMap((tier) =>
      (['WEEKLY', 'MONTHLY'] as const).map(async (plan) => {
        const id = subscriptionPriceId(tier, plan, market);
        if (!id && !mock) return null;
        return { tier, plan, price: id && !mock ? await displayPrice(id) : noPrice };
      }),
    ),
  );

  const packs = await Promise.all(
    (Object.keys(CREDIT_PACKS) as PackSku[]).map(async (sku) => {
      const id = packPriceId(sku, market);
      if (!id && !mock) return null;
      return { sku, ...CREDIT_PACKS[sku], price: id && !mock ? await displayPrice(id) : noPrice };
    }),
  );

  return {
    market,
    mock,
    plans: plans.filter((p) => p !== null),
    packs: packs.filter((p) => p !== null),
  };
}
