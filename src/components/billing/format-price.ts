/** Stripe amounts are minor units; aed, sar and egp all have two decimals. */
export function formatPrice(amountMinor: number | null, currency: string | null): string | null {
  if (amountMinor === null || !currency) return null;
  return new Intl.NumberFormat(undefined, { style: 'currency', currency: currency.toUpperCase() }).format(
    amountMinor / 100,
  );
}
