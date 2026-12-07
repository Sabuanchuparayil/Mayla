'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { apiFetch } from '@/lib/api/client';
import { formatPrice } from '@/components/billing/format-price';

type Price = { amountMinor: number | null; currency: string | null };
type PriceBook = {
  mock: boolean;
  plans: { tier: 'GOLD' | 'PLATINUM'; plan: 'WEEKLY' | 'MONTHLY'; price: Price }[];
  packs: { sku: string; type: 'NOTE' | 'BOOST' | 'REVEAL'; quantity: number; price: Price }[];
};
type Credits = {
  balances: Record<'NOTE' | 'BOOST' | 'REVEAL', number>;
  freeNotesPerDay: number;
};

const TYPE_LABEL = { NOTE: 'Notes', BOOST: 'Boosts', REVEAL: 'Reveals' } as const;
const TIER_LABEL = { GOLD: 'Gold', PLATINUM: 'Platinum' } as const;
const PLAN_LABEL = { WEEKLY: '7 days', MONTHLY: '30 days' } as const;

export function StorePanel({
  onCheckout,
}: {
  /** Starts a subscription checkout; owned by the settings panel, which tracks the tier. */
  onCheckout: (tier: 'GOLD' | 'PLATINUM', plan: 'WEEKLY' | 'MONTHLY') => Promise<void>;
}) {
  const [book, setBook] = useState<PriceBook | null>(null);
  const [credits, setCredits] = useState<Credits | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState('');

  const load = useCallback(async () => {
    const [b, c] = await Promise.all([
      apiFetch<PriceBook>('/api/billing/prices'),
      apiFetch<Credits>('/api/credits'),
    ]);
    if (b.success) setBook(b.data);
    if (c.success) setCredits(c.data);
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch on mount
    void load();
  }, [load]);

  async function buyPack(sku: string) {
    setBusy(sku);
    setMessage('');
    const result = await apiFetch<{ checkoutUrl: string | null }>('/api/credits/purchase', {
      method: 'POST',
      body: JSON.stringify({ sku }),
    });
    setBusy(null);
    if (!result.success) {
      setMessage(result.error.message);
      return;
    }
    if (result.data.checkoutUrl) {
      window.location.assign(result.data.checkoutUrl);
      return;
    }
    await load();
  }

  async function boost() {
    setBusy('boost');
    setMessage('');
    const result = await apiFetch<{ boostedUntil: string }>('/api/credits/boost', {
      method: 'POST',
      body: JSON.stringify({ idempotencyKey: crypto.randomUUID() }),
    });
    setBusy(null);
    setMessage(
      result.success
        ? `Boosted until ${new Date(result.data.boostedUntil).toLocaleTimeString()}`
        : result.error.message,
    );
    await load();
  }

  if (!book || !credits) return null;
  if (book.plans.length === 0 && book.packs.length === 0 && !Object.values(credits.balances).some(Boolean)) {
    return null;
  }

  return (
    <div className="mt-6 space-y-5 border-t border-card-border pt-5">
      {book.mock ? (
        <p className="text-xs text-amber-600">Development mode — purchases are simulated.</p>
      ) : null}

      {book.plans.length > 0 ? (
        <div>
          <h3 className="mb-2 text-sm font-semibold">Plans</h3>
          <div className="flex flex-wrap gap-2">
            {book.plans.map(({ tier, plan, price }) => {
              const label = formatPrice(price.amountMinor, price.currency);
              return (
                <Button
                  key={`${tier}-${plan}`}
                  variant={tier === 'GOLD' ? 'outline' : 'secondary'}
                  size="sm"
                  loading={busy === `${tier}-${plan}`}
                  onClick={async () => {
                    setBusy(`${tier}-${plan}`);
                    await onCheckout(tier, plan);
                    setBusy(null);
                  }}
                >
                  {TIER_LABEL[tier]} · {PLAN_LABEL[plan]}
                  {label ? ` · ${label}` : ''}
                </Button>
              );
            })}
          </div>
        </div>
      ) : null}

      <div>
        <h3 className="mb-2 text-sm font-semibold">Your credits</h3>
        <div className="flex flex-wrap items-center gap-4 text-sm">
          {(Object.keys(TYPE_LABEL) as (keyof typeof TYPE_LABEL)[]).map((type) => (
            <span key={type}>
              {TYPE_LABEL[type]}: <strong>{credits.balances[type]}</strong>
            </span>
          ))}
          <span className="text-xs text-muted-foreground">
            {credits.freeNotesPerDay} free note{credits.freeNotesPerDay === 1 ? '' : 's'} a day
          </span>
          <Button
            size="sm"
            variant="outline"
            loading={busy === 'boost'}
            disabled={credits.balances.BOOST === 0}
            onClick={() => void boost()}
          >
            Use a Boost (1 hour)
          </Button>
        </div>
      </div>

      {book.packs.length > 0 ? (
        <div>
          <h3 className="mb-2 text-sm font-semibold">Get more</h3>
          <div className="flex flex-wrap gap-2">
            {book.packs.map((pack) => {
              const label = formatPrice(pack.price.amountMinor, pack.price.currency);
              return (
                <Button
                  key={pack.sku}
                  size="sm"
                  variant="outline"
                  loading={busy === pack.sku}
                  onClick={() => void buyPack(pack.sku)}
                >
                  {pack.quantity} {TYPE_LABEL[pack.type]}
                  {label ? ` · ${label}` : ''}
                </Button>
              );
            })}
          </div>
        </div>
      ) : null}

      {message ? <p className="text-sm text-muted-foreground">{message}</p> : null}
    </div>
  );
}
