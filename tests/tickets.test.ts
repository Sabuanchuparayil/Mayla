import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { rsvpToEvent, deleteCommunityEvent } from '@/lib/events';
import {
  checkInTicket,
  claimFreeTicket,
  claimGuestPass,
  fulfilOrder,
  refundOrder,
  startTicketCheckout,
} from '@/lib/tickets';
import { cleanup, makeUser } from './helpers';

const original = process.env.STRIPE_SECRET_KEY;
// A key containing "mock" puts payments in simulated mode, so no Stripe call is made.
beforeAll(() => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_mock_key_for_the_test_suite_00';
});
afterAll(async () => {
  process.env.STRIPE_SECRET_KEY = original;
  await cleanup();
});

const inDays = (n: number) => new Date(Date.now() + n * 864e5);
const event = (data: Record<string, unknown> = {}) =>
  db.communityEvent.create({ data: { title: 'T:event', city: 'Dubai', category: 'Social', startsAt: inDays(10), ...data } });

describe('seats', () => {
  it('never sells the last seat twice', async () => {
    const e = await event({ maxAttendees: 1, priceMinor: 5000, currency: 'aed' });
    const [a, b] = [await makeUser(), await makeUser()];
    const results = await Promise.allSettled([
      startTicketCheckout(a.id, null, e.id, 1),
      startTicketCheckout(b.id, null, e.id, 1),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({ reason: { status: 409 } });
    expect(await db.ticket.count({ where: { eventId: e.id } })).toBe(1);
  });

  it('refuses an order bigger than what is left', async () => {
    const e = await event({ maxAttendees: 3, priceMinor: 5000, currency: 'aed' });
    const [a, b] = [await makeUser(), await makeUser()];
    await startTicketCheckout(a.id, null, e.id, 2);
    await expect(startTicketCheckout(b.id, null, e.id, 2)).rejects.toMatchObject({ status: 409 });
  });

  it('holds a free event to its capacity too', async () => {
    const e = await event({ maxAttendees: 1 });
    const [a, b] = [await makeUser(), await makeUser()];
    const results = await Promise.allSettled([claimFreeTicket(a.id, e.id), claimFreeTicket(b.id, e.id)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });

  it('gives the same free ticket back to someone who asks again', async () => {
    const e = await event({ maxAttendees: 5 });
    const a = await makeUser();
    const first = await claimFreeTicket(a.id, e.id);
    expect((await claimFreeTicket(a.id, e.id)).id).toBe(first.id);
  });
});

describe('going to an event', () => {
  it('needs a bought ticket for a paid event', async () => {
    const e = await event({ priceMinor: 5000, currency: 'aed' });
    const a = await makeUser();
    await expect(rsvpToEvent(a.id, e.id, 'GOING')).rejects.toMatchObject({ status: 402 });
    await startTicketCheckout(a.id, null, e.id, 1);
    expect((await rsvpToEvent(a.id, e.id, 'GOING')).status).toBe('GOING');
  });

  it('issues a ticket when someone says going to a free event', async () => {
    const e = await event();
    const a = await makeUser();
    await rsvpToEvent(a.id, e.id, 'GOING');
    expect(await db.ticket.count({ where: { eventId: e.id, userId: a.id, kind: 'FREE' } })).toBe(1);
  });
});

describe('orders', () => {
  it('turns a paid order into tickets once, however often it is confirmed', async () => {
    const e = await event({ priceMinor: 5000, currency: 'aed' });
    const a = await makeUser();
    const order = await db.eventOrder.create({ data: { eventId: e.id, userId: a.id, quantity: 2, amountMinor: 10000, currency: 'aed' } });

    const results = await Promise.all([fulfilOrder(order.id, 'pi_1'), fulfilOrder(order.id, 'pi_1')]);
    expect(results.sort()).toEqual([false, true]);
    expect(await db.ticket.count({ where: { orderId: order.id } })).toBe(2);
  });

  it('honours an order that expired on our side but was paid anyway', async () => {
    const e = await event({ priceMinor: 5000, currency: 'aed' });
    const a = await makeUser();
    const order = await db.eventOrder.create({ data: { eventId: e.id, userId: a.id, quantity: 1, amountMinor: 5000, currency: 'aed', status: 'EXPIRED' } });
    expect(await fulfilOrder(order.id, 'pi_late')).toBe(true);
    expect(await db.ticket.count({ where: { orderId: order.id } })).toBe(1);
  });

  it('does not honour a late payment when the last seat is already gone', async () => {
    const e = await event({ maxAttendees: 1, priceMinor: 5000, currency: 'aed' });
    const [a, b] = [await makeUser(), await makeUser()];
    await startTicketCheckout(a.id, null, e.id, 1);
    const late = await db.eventOrder.create({
      data: { eventId: e.id, userId: b.id, quantity: 1, amountMinor: 5000, currency: 'aed', status: 'EXPIRED' },
    });
    expect(await fulfilOrder(late.id, 'pi_late_full')).toBe(false);
    expect(await db.ticket.count({ where: { eventId: e.id } })).toBe(1);
    expect((await db.eventOrder.findUniqueOrThrow({ where: { id: late.id } })).status).toBe('REFUNDED');
  });

  it('lets a buyer hold only one pending checkout per event', async () => {
    const e = await event({ maxAttendees: 10, priceMinor: 5000, currency: 'aed' });
    const a = await makeUser();
    await db.eventOrder.create({
      data: { eventId: e.id, userId: a.id, quantity: 1, amountMinor: 5000, currency: 'aed', status: 'PENDING' },
    });
    await expect(startTicketCheckout(a.id, null, e.id, 1)).rejects.toMatchObject({ status: 409 });
  });

  it('will not delete an event that has paid orders', async () => {
    const e = await event({ priceMinor: 5000, currency: 'aed' });
    const a = await makeUser();
    await startTicketCheckout(a.id, null, e.id, 1);
    await expect(deleteCommunityEvent(e.id)).rejects.toMatchObject({ status: 409 });
  });
});

describe('guest passes', () => {
  const womenEvent = async () => {
    const e = await event();
    const host = await makeUser({ gender: 'FEMALE' });
    await claimFreeTicket(host.id, e.id);
    return { e, host };
  };

  it('gives a woman with a ticket two passes, no more', async () => {
    const { e, host } = await womenEvent();
    await claimGuestPass(host.id, e.id);
    await claimGuestPass(host.id, e.id);
    await expect(claimGuestPass(host.id, e.id)).rejects.toMatchObject({ status: 409 });
  });

  it('needs her own ticket first, and is for women', async () => {
    const e = await event();
    const woman = await makeUser({ gender: 'FEMALE' });
    const man = await makeUser({ gender: 'MALE' });
    await claimFreeTicket(man.id, e.id);
    await expect(claimGuestPass(woman.id, e.id)).rejects.toMatchObject({ status: 403 });
    await expect(claimGuestPass(man.id, e.id)).rejects.toMatchObject({ status: 403 });
  });
});

describe('door check-in', () => {
  it('admits a ticket once, even when scanned twice at the same moment', async () => {
    const e = await event();
    const a = await makeUser();
    const ticket = await claimFreeTicket(a.id, e.id);

    const scans = await Promise.all([checkInTicket(e.id, ticket.code), checkInTicket(e.id, ticket.code)]);
    expect(scans.map((s) => s.result).sort()).toEqual(['already_used', 'ok']);
  });

  it('says what is wrong with a bad code, a ticket for another event, or a refunded one', async () => {
    const [e, other] = [await event(), await event()];
    const a = await makeUser();
    const ticket = await claimFreeTicket(a.id, e.id);

    expect(await checkInTicket(e.id, 'no-such-code-at-all')).toEqual({ result: 'not_found' });
    expect(await checkInTicket(other.id, ticket.code)).toEqual({ result: 'not_found' });

    await db.ticket.update({ where: { id: ticket.id }, data: { status: 'REFUNDED' } });
    expect(await checkInTicket(e.id, ticket.code)).toEqual({ result: 'refunded' });
  });
});

describe('refunds', () => {
  const paidOrder = async (startsInDays: number) => {
    const e = await event({ priceMinor: 5000, currency: 'aed', startsAt: inDays(startsInDays) });
    const a = await makeUser();
    const { orderId } = await startTicketCheckout(a.id, null, e.id, 2);
    return { a, orderId, e };
  };

  it('refunds the buyer in time, and the tickets stop working', async () => {
    const { a, orderId, e } = await paidOrder(10);
    expect(await refundOrder(orderId, { userId: a.id, admin: false })).toEqual({ refunded: true });
    expect(await db.ticket.count({ where: { orderId, status: 'REFUNDED' } })).toBe(2);
    expect((await db.eventOrder.findUniqueOrThrow({ where: { id: orderId } })).status).toBe('REFUNDED');
    // The seats are free again.
    expect(await db.ticket.count({ where: { eventId: e.id, status: 'VALID' } })).toBe(0);
  });

  it('cannot be done twice, or by someone else', async () => {
    const { a, orderId } = await paidOrder(10);
    const stranger = await makeUser();
    await expect(refundOrder(orderId, { userId: stranger.id, admin: false })).rejects.toMatchObject({ status: 404 });
    await refundOrder(orderId, { userId: a.id, admin: false });
    await expect(refundOrder(orderId, { userId: a.id, admin: false })).rejects.toMatchObject({ status: 409 });
  });

  it('closes for the buyer 48 hours before the event, but not for an admin', async () => {
    const { a, orderId } = await paidOrder(1);
    await expect(refundOrder(orderId, { userId: a.id, admin: false })).rejects.toMatchObject({ status: 409 });
    expect(await refundOrder(orderId, { userId: 'admin', admin: true })).toEqual({ refunded: true });
  });

  it('is refused once anyone has been checked in', async () => {
    const { a, orderId, e } = await paidOrder(10);
    const ticket = await db.ticket.findFirstOrThrow({ where: { orderId } });
    await checkInTicket(e.id, ticket.code);
    await expect(refundOrder(orderId, { userId: a.id, admin: false })).rejects.toMatchObject({ status: 409 });
  });
});
