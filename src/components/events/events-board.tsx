'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { TicketQr } from '@/components/events/ticket-qr';
import { formatPrice } from '@/components/billing/format-price';
import { apiFetch } from '@/lib/api/client';

type Event = {
  id: string;
  title: string;
  description: string | null;
  city: string;
  category: string;
  startsAt: string;
  maxAttendees: number | null;
  priceMinor: number | null;
  currency: string | null;
  _count: { rsvps: number };
};

type Ticket = {
  id: string;
  code: string;
  kind: 'PURCHASED' | 'FREE' | 'GUEST_PASS';
  status: 'VALID' | 'CHECKED_IN';
  event: { id: string; title: string; city: string; startsAt: string };
  order: { id: string; status: string } | null;
};

const KIND_LABEL = { PURCHASED: 'Ticket', FREE: 'Entry', GUEST_PASS: 'Guest pass' } as const;

export function EventsBoard() {
  const [events, setEvents] = useState<Event[]>([]);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState('');

  const load = useCallback(async () => {
    const [e, t] = await Promise.all([
      apiFetch<{ events: Event[] }>('/api/events'),
      apiFetch<{ tickets: Ticket[] }>('/api/tickets'),
    ]);
    if (e.success) setEvents(e.data.events);
    if (t.success) setTickets(t.data.tickets);
    setLoading(false);
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial fetch on mount
    void load();
  }, [load]);

  /** Runs one action, shows its failure, and refreshes the board either way. */
  async function act(key: string, run: () => Promise<{ ok: boolean; error?: string; redirect?: string | null }>) {
    setBusy(key);
    setMessage('');
    const result = await run();
    setBusy(null);
    if (result.redirect) {
      window.location.assign(result.redirect);
      return;
    }
    if (!result.ok) setMessage(result.error ?? 'Something went wrong');
    await load();
  }

  const going = (event: Event) =>
    act(event.id, async () => {
      const r = await apiFetch('/api/events', { method: 'POST', body: JSON.stringify({ eventId: event.id }) });
      return r.success ? { ok: true } : { ok: false, error: r.error.message };
    });

  const buy = (event: Event) =>
    act(event.id, async () => {
      const r = await apiFetch<{ checkoutUrl: string | null }>(`/api/events/${event.id}/tickets`, {
        method: 'POST',
        body: JSON.stringify({ quantity: 1 }),
      });
      return r.success ? { ok: true, redirect: r.data.checkoutUrl } : { ok: false, error: r.error.message };
    });

  const guestPass = (eventId: string) =>
    act(`guest-${eventId}`, async () => {
      const r = await apiFetch(`/api/events/${eventId}/guest-pass`, { method: 'POST' });
      return r.success ? { ok: true } : { ok: false, error: r.error.message };
    });

  const refund = (orderId: string) => {
    if (!confirm('Refund this order? Your tickets will be cancelled.')) return Promise.resolve();
    return act(`refund-${orderId}`, async () => {
      const r = await apiFetch(`/api/tickets/orders/${orderId}/refund`, { method: 'POST' });
      return r.success ? { ok: true } : { ok: false, error: r.error.message };
    });
  };

  if (loading) {
    return (
      <div className="flex justify-center py-12">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" />
      </div>
    );
  }

  const heldEvents = new Set(tickets.filter((t) => t.kind !== 'GUEST_PASS').map((t) => t.event.id));

  return (
    <div className="space-y-6">
      {message ? <p className="text-sm text-red-600">{message}</p> : null}

      {tickets.length > 0 ? (
        <section className="space-y-3" aria-label="Your tickets">
          <h2 className="font-[family-name:var(--font-playfair)] text-lg font-semibold">Your tickets</h2>
          {tickets.map((ticket) => (
            <Card key={ticket.id} className="flex items-center gap-4 p-4">
              <TicketQr code={ticket.code} label={`QR code for ${ticket.event.title}`} />
              <div className="min-w-0 flex-1">
                <p className="font-medium">{ticket.event.title}</p>
                <p className="text-xs text-muted-foreground">
                  {KIND_LABEL[ticket.kind]} · {new Date(ticket.event.startsAt).toLocaleString()}
                </p>
                <p className="text-xs text-muted-foreground">
                  {ticket.status === 'CHECKED_IN' ? 'Checked in' : 'Show this at the door'}
                </p>
                {ticket.order?.status === 'PAID' && ticket.status === 'VALID' ? (
                  <Button
                    size="sm"
                    variant="outline"
                    className="mt-2"
                    loading={busy === `refund-${ticket.order.id}`}
                    onClick={() => void refund(ticket.order!.id)}
                  >
                    Refund order
                  </Button>
                ) : null}
              </div>
            </Card>
          ))}
        </section>
      ) : null}

      {events.length === 0 ? (
        <Card className="py-12 text-center">
          <p className="text-muted-foreground">No upcoming events — check back soon!</p>
        </Card>
      ) : (
        events.map((event) => {
          const price = formatPrice(event.priceMinor, event.currency);
          const held = heldEvents.has(event.id);
          return (
            <Card key={event.id} className="p-5">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
                    {event.category}
                  </span>
                  <h3 className="mt-2 font-[family-name:var(--font-playfair)] text-lg font-semibold">
                    {event.title}
                  </h3>
                  {event.description ? (
                    <p className="mt-1 text-sm text-muted-foreground">{event.description}</p>
                  ) : null}
                  <p className="mt-2 text-xs text-muted-foreground">
                    {event.city} · {new Date(event.startsAt).toLocaleString()} · {event._count.rsvps} going
                    {price ? ` · ${price}` : ' · Free'}
                  </p>
                </div>
                <div className="flex flex-col gap-2">
                  {held ? (
                    <Button
                      size="sm"
                      variant="outline"
                      loading={busy === `guest-${event.id}`}
                      onClick={() => void guestPass(event.id)}
                    >
                      Invite a guest
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      loading={busy === event.id}
                      onClick={() => void (price ? buy(event) : going(event))}
                    >
                      {price ? `Buy ticket · ${price}` : 'RSVP'}
                    </Button>
                  )}
                </div>
              </div>
            </Card>
          );
        })
      )}
    </div>
  );
}
