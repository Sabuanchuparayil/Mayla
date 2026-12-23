import { randomBytes } from 'crypto';
import { AppError, ErrorCodes } from '@/lib/api/errors';
import { getAppBaseUrl } from '@/lib/app-url';
import { db } from '@/lib/db';
import { checkoutTaxOptions, getOrCreateStripeCustomer, taxBehavior, shouldMockPayments } from '@/lib/payments';
import { getStripe } from '@/lib/stripe';
import { track } from '@/lib/analytics';
import type { Prisma } from '@/generated/prisma/client';

type Tx = Prisma.TransactionClient;

export const TICKET_KIND = 'event_ticket';

const MAX_TICKETS_PER_ORDER = 4;
// Stripe will not let a Checkout Session live shorter than 30 minutes, so a
// pending order holds its seats for exactly as long as its session can be paid.
const HOLD_MS = 30 * 60 * 1000;
// Stripe requires Checkout to live at least 30 minutes; the extra minute covers
// the round-trip that creates the session after the seats are held.
const CHECKOUT_TTL_MS = HOLD_MS + 60_000;

function envInt(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value >= 0 ? value : fallback;
}

/** Guest passes each woman may hand out per event. */
export const guestPassesPerWoman = () => envInt('GUEST_PASSES_PER_WOMAN', 2);

/** Hours before the start after which a buyer can no longer refund themselves. */
export const refundCutoffHours = () => envInt('EVENT_REFUND_CUTOFF_HOURS', 48);

function newTicketCode(): string {
  return randomBytes(12).toString('base64url');
}

/**
 * Serialises seat changes per event, so two buyers cannot both take the last
 * seat. Held until the surrounding transaction ends.
 */
async function lockEvent(tx: Tx, eventId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`event:${eventId}`}))`;
}

/**
 * Seats gone: issued tickets plus the seats pending orders are holding. This is
 * one statement on purpose. As two queries (tickets, then pending orders) a
 * confirmation landing between them — the order flips to PAID and its tickets
 * appear in the same commit — is missed by both, the seat looks free, and the
 * last place is sold twice.
 */
async function seatsTaken(tx: Pick<Tx, '$queryRaw'>, eventId: string): Promise<number> {
  const heldSince = new Date(Date.now() - CHECKOUT_TTL_MS);
  const [row] = await tx.$queryRaw<{ taken: bigint }[]>`
    SELECT (
      (SELECT count(*) FROM tickets WHERE "eventId" = ${eventId} AND status IN ('VALID', 'CHECKED_IN'))
      + (SELECT COALESCE(sum(quantity), 0) FROM event_orders
          WHERE "eventId" = ${eventId} AND status = 'PENDING' AND "createdAt" > ${heldSince})
    )::bigint AS taken`;
  return Number(row?.taken ?? 0);
}

async function assertSeats(tx: Tx, eventId: string, maxAttendees: number | null, wanted: number) {
  if (maxAttendees === null) return;
  if ((await seatsTaken(tx, eventId)) + wanted > maxAttendees) {
    throw new AppError(ErrorCodes.CONFLICT, 'Not enough places left for this event', 409);
  }
}

async function loadOpenEvent(eventId: string) {
  const event = await db.communityEvent.findUnique({ where: { id: eventId } });
  if (!event) throw new AppError(ErrorCodes.NOT_FOUND, 'Event not found', 404);
  if (event.startsAt <= new Date()) {
    throw new AppError(ErrorCodes.CONFLICT, 'This event has already started', 409);
  }
  return event;
}

export function isPaidEvent(event: { priceMinor: number | null }): boolean {
  return event.priceMinor !== null && event.priceMinor > 0;
}

/** Entry for a free event: one ticket per person, issued when they say they're going. */
export async function claimFreeTicket(userId: string, eventId: string) {
  const event = await loadOpenEvent(eventId);
  if (isPaidEvent(event)) {
    throw new AppError(ErrorCodes.PAYMENT_REQUIRED, 'This event needs a ticket', 402);
  }

  return db.$transaction(async (tx) => {
    await lockEvent(tx, eventId);
    const existing = await tx.ticket.findFirst({
      where: { eventId, userId, kind: 'FREE', status: { in: ['VALID', 'CHECKED_IN'] } },
    });
    if (existing) return existing;

    await assertSeats(tx, eventId, event.maxAttendees, 1);
    return tx.ticket.create({
      data: { eventId, userId, kind: 'FREE', code: newTicketCode() },
    });
  });
}

/** The person's own entry ticket, whether bought or free. */
async function entryTicket(tx: Tx, userId: string, eventId: string) {
  return tx.ticket.findFirst({
    where: {
      eventId,
      userId,
      kind: { in: ['PURCHASED', 'FREE'] },
      status: { in: ['VALID', 'CHECKED_IN'] },
    },
  });
}

export async function hasEntryTicket(userId: string, eventId: string): Promise<boolean> {
  return db.$transaction(async (tx) => Boolean(await entryTicket(tx, userId, eventId)));
}

/** Free passes a woman can give friends: they bring supply, and cost her nothing. */
export async function claimGuestPass(userId: string, eventId: string) {
  const event = await loadOpenEvent(eventId);

  const profile = await db.profile.findUnique({ where: { userId }, select: { gender: true } });
  if (profile?.gender !== 'FEMALE') {
    throw new AppError(ErrorCodes.FORBIDDEN, 'Guest passes are for women hosts', 403);
  }

  return db.$transaction(async (tx) => {
    await lockEvent(tx, eventId);

    if (!(await entryTicket(tx, userId, eventId))) {
      throw new AppError(ErrorCodes.FORBIDDEN, 'Get your own ticket before inviting guests', 403);
    }
    const used = await tx.ticket.count({
      where: { eventId, userId, kind: 'GUEST_PASS', status: { in: ['VALID', 'CHECKED_IN'] } },
    });
    if (used >= guestPassesPerWoman()) {
      throw new AppError(ErrorCodes.CONFLICT, 'You have used all your guest passes', 409);
    }

    await assertSeats(tx, eventId, event.maxAttendees, 1);
    return tx.ticket.create({
      data: { eventId, userId, kind: 'GUEST_PASS', code: newTicketCode() },
    });
  });
}

/**
 * Starts a purchase. The order holds its seats while pending; it becomes tickets
 * only when the signed webhook confirms payment.
 */
export async function startTicketCheckout(
  userId: string,
  email: string | null | undefined,
  eventId: string,
  quantity: number,
): Promise<{ checkoutUrl: string | null; mock: boolean; orderId: string }> {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_TICKETS_PER_ORDER) {
    throw new AppError(
      ErrorCodes.VALIDATION_ERROR,
      `Buy between 1 and ${MAX_TICKETS_PER_ORDER} tickets at a time`,
      422,
    );
  }

  const event = await loadOpenEvent(eventId);
  if (!isPaidEvent(event) || !event.currency) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'This event is free — just RSVP', 422);
  }
  const mock = shouldMockPayments();

  const order = await db.$transaction(async (tx) => {
    await lockEvent(tx, eventId);
    const heldSince = new Date(Date.now() - CHECKOUT_TTL_MS);
    await tx.eventOrder.updateMany({
      where: { eventId, userId, status: 'PENDING', createdAt: { lte: heldSince } },
      data: { status: 'EXPIRED' },
    });
    const pending = await tx.eventOrder.findFirst({
      where: { eventId, userId, status: 'PENDING' },
      select: { id: true },
    });
    if (pending) {
      throw new AppError(ErrorCodes.CONFLICT, 'You already have a checkout open for this event', 409);
    }
    await assertSeats(tx, eventId, event.maxAttendees, quantity);
    return tx.eventOrder.create({
      data: {
        eventId,
        userId,
        quantity,
        amountMinor: event.priceMinor! * quantity,
        currency: event.currency!,
      },
    });
  });

  if (mock) {
    await fulfilOrder(order.id, null);
    return { checkoutUrl: null, mock: true, orderId: order.id };
  }

  try {
    const appUrl = getAppBaseUrl();
    const session = await getStripe().checkout.sessions.create({
      mode: 'payment',
      customer: await getOrCreateStripeCustomer(userId, email),
      line_items: [
        {
          quantity,
          price_data: {
            currency: event.currency,
            unit_amount: event.priceMinor!,
            tax_behavior: taxBehavior(),
            product_data: { name: `${event.title} — ticket` },
          },
        },
      ],
      expires_at: Math.floor((Date.now() + CHECKOUT_TTL_MS) / 1000),
      success_url: `${appUrl}/events?checkout=success`,
      cancel_url: `${appUrl}/events?checkout=cancelled`,
      metadata: { kind: TICKET_KIND, orderId: order.id, userId },
      payment_intent_data: { metadata: { kind: TICKET_KIND, orderId: order.id } },
      ...checkoutTaxOptions(),
    });

    await db.eventOrder.update({ where: { id: order.id }, data: { stripeSessionId: session.id } });
    return { checkoutUrl: session.url, mock: false, orderId: order.id };
  } catch (error) {
    // Release the held seats; nobody is paying for this order.
    await db.eventOrder.updateMany({
      where: { id: order.id, status: 'PENDING' },
      data: { status: 'EXPIRED' },
    });
    throw error;
  }
}

/**
 * Turns a paid order into tickets. Safe to call any number of times: only the
 * call that flips the order issues tickets. An order that expired on our side
 * but was paid anyway is honoured — the money is already taken.
 */
export async function fulfilOrder(orderId: string, paymentIntentId: string | null): Promise<boolean> {
  const existing = await db.eventOrder.findUnique({ where: { id: orderId } });
  if (!existing) return false;

  const outcome = await db.$transaction(async (tx) => {
    await lockEvent(tx, existing.eventId);
    const order = await tx.eventOrder.findUnique({ where: { id: orderId } });
    if (!order || (order.status !== 'PENDING' && order.status !== 'EXPIRED')) return 'noop' as const;

    // An expired hold no longer counts toward capacity. Honouring a late payment
    // is only safe when the seats are still free; otherwise the money goes back.
    if (order.status === 'EXPIRED') {
      const event = await tx.communityEvent.findUnique({
        where: { id: order.eventId },
        select: { maxAttendees: true },
      });
      if (
        event?.maxAttendees != null &&
        (await seatsTaken(tx, order.eventId)) + order.quantity > event.maxAttendees
      ) {
        return 'oversold' as const;
      }
    }

    const { count } = await tx.eventOrder.updateMany({
      where: { id: orderId, status: { in: ['PENDING', 'EXPIRED'] } },
      data: {
        status: 'PAID',
        paidAt: new Date(),
        ...(paymentIntentId ? { stripePaymentIntentId: paymentIntentId } : {}),
      },
    });
    if (count === 0) return 'noop' as const;

    await tx.ticket.createMany({
      data: Array.from({ length: order.quantity }, () => ({
        eventId: order.eventId,
        userId: order.userId,
        orderId: order.id,
        kind: 'PURCHASED' as const,
        code: newTicketCode(),
      })),
    });
    track(order.userId, 'ticket_purchased', { eventId: order.eventId, quantity: order.quantity });
    return 'issued' as const;
  });

  if (outcome === 'oversold') {
    if (paymentIntentId && !shouldMockPayments()) {
      await getStripe().refunds.create(
        { payment_intent: paymentIntentId, metadata: { orderId, reason: 'oversold' } },
        { idempotencyKey: `oversold:${orderId}` },
      );
    }
    await db.eventOrder.updateMany({
      where: { id: orderId, status: 'EXPIRED' },
      data: {
        status: 'REFUNDED',
        refundedAt: new Date(),
        ...(paymentIntentId ? { stripePaymentIntentId: paymentIntentId } : {}),
      },
    });
    return false;
  }

  return outcome === 'issued';
}

export async function expireOrder(orderId: string): Promise<void> {
  await db.eventOrder.updateMany({
    where: { id: orderId, status: 'PENDING' },
    data: { status: 'EXPIRED' },
  });
}

/** Marks an order and its unused tickets refunded (after Stripe has refunded it). */
async function settleRefund(orderId: string): Promise<boolean> {
  return db.$transaction(async (tx) => {
    const { count } = await tx.eventOrder.updateMany({
      where: { id: orderId, status: 'PAID' },
      data: { status: 'REFUNDED', refundedAt: new Date() },
    });
    if (count === 0) return false;
    await tx.ticket.updateMany({
      where: { orderId, status: 'VALID' },
      data: { status: 'REFUNDED' },
    });
    return true;
  });
}

/** A refund Stripe already made (e.g. from the dashboard) mirrored into our records. */
export async function recordExternalRefund(paymentIntentId: string): Promise<void> {
  const order = await db.eventOrder.findFirst({ where: { stripePaymentIntentId: paymentIntentId } });
  if (order) await settleRefund(order.id);
}

/**
 * Refunds a whole order. A buyer can do it until the cutoff before the event;
 * an admin can do it any time (cancelled event, goodwill). Guest passes issued
 * against a refunded entry ticket are not revoked automatically.
 */
export async function refundOrder(orderId: string, actor: { userId: string; admin: boolean }) {
  const order = await db.eventOrder.findUnique({
    where: { id: orderId },
    include: { event: { select: { startsAt: true } }, tickets: { select: { status: true } } },
  });
  if (!order || (!actor.admin && order.userId !== actor.userId)) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'Order not found', 404);
  }
  if (order.status !== 'PAID') {
    throw new AppError(ErrorCodes.CONFLICT, 'This order cannot be refunded', 409);
  }
  if (order.tickets.some((t) => t.status === 'CHECKED_IN')) {
    throw new AppError(ErrorCodes.CONFLICT, 'Tickets from this order were already used', 409);
  }
  if (!actor.admin) {
    const cutoff = order.event.startsAt.getTime() - refundCutoffHours() * 3_600_000;
    if (Date.now() > cutoff) {
      throw new AppError(
        ErrorCodes.CONFLICT,
        `Refunds close ${refundCutoffHours()} hours before the event`,
        409,
      );
    }
  }

  if (order.stripePaymentIntentId) {
    // Idempotent per order, so a retry after a timeout cannot refund twice.
    await getStripe().refunds.create(
      { payment_intent: order.stripePaymentIntentId, metadata: { orderId } },
      { idempotencyKey: `refund:${orderId}` },
    );
  } else if (!shouldMockPayments()) {
    throw new AppError(ErrorCodes.CONFLICT, 'This order has no payment to refund', 409);
  }

  await settleRefund(orderId);
  return { refunded: true };
}

export async function listMyTickets(userId: string) {
  return db.ticket.findMany({
    where: { userId, status: { in: ['VALID', 'CHECKED_IN'] }, event: { startsAt: { gte: new Date(Date.now() - 86_400_000) } } },
    include: {
      event: { select: { id: true, title: true, city: true, startsAt: true } },
      order: { select: { id: true, status: true } },
    },
    orderBy: { createdAt: 'desc' },
  });
}

export type CheckInResult =
  | { result: 'ok'; kind: string; holder: string | null }
  | { result: 'already_used'; checkedInAt: string | null }
  | { result: 'refunded' }
  | { result: 'not_found' };

/** Door check-in. The conditional update is what stops one QR admitting two people. */
export async function checkInTicket(eventId: string, code: string): Promise<CheckInResult> {
  const { count } = await db.ticket.updateMany({
    where: { eventId, code, status: 'VALID' },
    data: { status: 'CHECKED_IN', checkedInAt: new Date() },
  });

  const ticket = await db.ticket.findFirst({
    where: { eventId, code },
    include: { user: { select: { profile: { select: { displayName: true } } } } },
  });
  if (!ticket) return { result: 'not_found' };
  if (count === 1) {
    return { result: 'ok', kind: ticket.kind, holder: ticket.user.profile?.displayName ?? null };
  }
  if (ticket.status === 'REFUNDED') return { result: 'refunded' };
  return { result: 'already_used', checkedInAt: ticket.checkedInAt?.toISOString() ?? null };
}

/** Places still open, or null when the event has no cap. */
export async function seatsLeft(eventId: string, maxAttendees: number | null): Promise<number | null> {
  if (maxAttendees === null) return null;
  return Math.max(0, maxAttendees - (await seatsTaken(db, eventId)));
}
