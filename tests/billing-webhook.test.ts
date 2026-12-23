import Stripe from 'stripe';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { POST as webhook } from '@/app/api/webhooks/stripe/route';
import { getBalances } from '@/lib/credits';
import { getUserTier } from '@/lib/subscription';
import { body, cleanup, makeUser, request } from './helpers';

afterAll(cleanup);

const stripe = new Stripe('sk_test_abcdefghijklmnopqrstuvwxyz0123');
let seq = 0;
const eventId = () => `evt_test_${Date.now()}_${++seq}`;

type Sent = { id?: string; type: string; object: unknown; created?: number; signature?: string | null };

/** Delivers a signed event to the webhook route exactly as Stripe would. */
async function deliver({ id = eventId(), type, object, created = Math.floor(Date.now() / 1000), signature }: Sent) {
  const payload = JSON.stringify({ id, object: 'event', type, created, data: { object } });
  const header =
    signature === undefined
      ? stripe.webhooks.generateTestHeaderString({ payload, secret: process.env.STRIPE_WEBHOOK_SECRET! })
      : signature;
  const res = await webhook(
    request('POST', '/api/webhooks/stripe', {
      body: payload,
      headers: header ? { 'stripe-signature': header } : {},
    }),
  );
  return { id, ...(await body<any>(res)) };
}

const subscriptionOf = (userId: string) => db.subscription.findUnique({ where: { userId } });

describe('signature verification', () => {
  let user: Awaited<ReturnType<typeof makeUser>>;
  beforeEach(async () => {
    user = await makeUser();
    await db.subscription.create({ data: { userId: user.id, tier: 'FREE', status: 'ACTIVE' } });
  });

  const upgrade = (userId: string) => ({
    type: 'checkout.session.completed',
    object: { id: 'cs_x', metadata: { userId, tier: 'GOLD' }, customer: 'cus_x', payment_status: 'paid' },
  });

  it('rejects a payload with no signature header', async () => {
    const res = await deliver({ ...upgrade(user.id), signature: null });
    expect(res.status).toBe(400);
    expect((await subscriptionOf(user.id))?.tier).toBe('FREE');
  });

  it('rejects a payload signed with the wrong secret, and grants nothing', async () => {
    const payload = JSON.stringify({ id: eventId(), object: 'event', type: 'x', data: { object: {} } });
    const forged = stripe.webhooks.generateTestHeaderString({ payload, secret: 'whsec_somebody_else' });
    const res = await deliver({ ...upgrade(user.id), signature: forged });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect((await subscriptionOf(user.id))?.tier).toBe('FREE');
  });

  it('refuses to run at all while the secret is a placeholder', async () => {
    const original = process.env.STRIPE_WEBHOOK_SECRET;
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_placeholder';
    try {
      const res = await deliver({ ...upgrade(user.id), signature: 't=1,v1=00' });
      expect(res.status).toBe(503);
    } finally {
      process.env.STRIPE_WEBHOOK_SECRET = original;
    }
  });

  it('upgrades the account named in a correctly signed event', async () => {
    const res = await deliver(upgrade(user.id));
    expect(res.status).toBe(200);
    expect(await getUserTier(user.id)).toBe('GOLD');
  });

  it('does not upgrade from an unpaid checkout session', async () => {
    const res = await deliver({
      type: 'checkout.session.completed',
      object: { id: 'cs_unpaid_sub', metadata: { userId: user.id, tier: 'GOLD' }, payment_status: 'unpaid' },
    });
    expect(res.status).toBe(200);
    expect((await subscriptionOf(user.id))?.tier).toBe('FREE');
  });
});

describe('idempotency and ordering', () => {
  it('runs a redelivered event once', async () => {
    const user = await makeUser();
    await db.subscription.create({ data: { userId: user.id, tier: 'FREE', status: 'ACTIVE' } });
    const event: Sent = {
      id: eventId(),
      type: 'checkout.session.completed',
      object: { id: 'cs_dup', metadata: { userId: user.id, tier: 'GOLD' }, payment_status: 'paid' },
    };

    expect((await deliver(event)).json.data.duplicate).toBeUndefined();
    await db.subscription.update({ where: { userId: user.id }, data: { tier: 'FREE' } });
    const again = await deliver(event);
    expect(again.json.data.duplicate).toBe(true);
    // The second delivery did nothing: it did not re-grant the tier.
    expect((await subscriptionOf(user.id))?.tier).toBe('FREE');
  });

  it('handles two simultaneous deliveries of one event once', async () => {
    const user = await makeUser();
    await db.subscription.create({ data: { userId: user.id, tier: 'FREE', status: 'ACTIVE' } });
    const event: Sent = {
      id: eventId(),
      type: 'invoice.payment_failed',
      object: { customer: 'cus_race' },
    };
    await db.subscription.update({ where: { userId: user.id }, data: { stripeCustomerId: 'cus_race' } });

    const results = await Promise.all([deliver(event), deliver(event)]);
    // Exactly one delivery does the work; the other is told it is a duplicate
    // (200) or that the first is still running (409, which Stripe retries).
    const worked = results.filter((r) => r.status === 200 && !r.json.data.duplicate);
    expect(worked).toHaveLength(1);
    expect(results.every((r) => r.status === 200 || r.status === 409)).toBe(true);
    expect(await db.stripeEvent.count({ where: { id: event.id } })).toBe(1);
  });

  it('ignores an older event that arrives after a newer one', async () => {
    const user = await makeUser();
    await db.subscription.create({ data: { userId: user.id, tier: 'GOLD', status: 'ACTIVE', stripeSubscriptionId: 'sub_o', expiresAt: new Date(Date.now() + 864e5) } });
    const metadata = { userId: user.id, tier: 'GOLD' };

    await deliver({ type: 'customer.subscription.deleted', object: { id: 'sub_o', metadata }, created: 2000 });
    expect(await getUserTier(user.id)).toBe('FREE');

    // A delayed "active" update from before the cancellation must not undo it.
    await deliver({ type: 'customer.subscription.updated', object: { id: 'sub_o', status: 'active', metadata, customer: 'c' }, created: 1000 });
    expect(await getUserTier(user.id)).toBe('FREE');
    expect((await subscriptionOf(user.id))?.status).toBe('CANCELLED');
  });

  it('lets a failed delivery be retried instead of marking it done', async () => {
    const id = eventId();
    const res = await deliver({
      id,
      type: 'customer.subscription.updated',
      // A user that does not exist makes the handler fail.
      object: { id: 'sub_f', status: 'active', metadata: { userId: 'no-such-user', tier: 'GOLD' }, customer: 'c' },
    });
    expect(res.status).toBe(500);
    expect(await db.stripeEvent.count({ where: { id } })).toBe(0);
  });
});

describe('failed payments', () => {
  it('keeps the paid tier through the 3-day grace, even with no period end on record', async () => {
    const user = await makeUser();
    await db.subscription.create({ data: { userId: user.id, tier: 'GOLD', status: 'ACTIVE', stripeCustomerId: 'cus_grace' } });

    await deliver({ type: 'invoice.payment_failed', object: { customer: 'cus_grace' } });
    const sub = await subscriptionOf(user.id);
    expect(sub?.status).toBe('PAST_DUE');
    expect(sub?.expiresAt).not.toBeNull();
    expect(await getUserTier(user.id)).toBe('GOLD');
  });

  it('drops to Free once the grace has passed', async () => {
    const user = await makeUser();
    await db.subscription.create({
      data: { userId: user.id, tier: 'GOLD', status: 'PAST_DUE', expiresAt: new Date(Date.now() - 4 * 864e5) },
    });
    expect(await getUserTier(user.id)).toBe('FREE');
  });

  it('does not restart the grace on every dunning retry', async () => {
    const user = await makeUser();
    const expiresAt = new Date(Date.now() - 864e5);
    await db.subscription.create({ data: { userId: user.id, tier: 'GOLD', status: 'ACTIVE', expiresAt, stripeCustomerId: 'cus_retry' } });
    await deliver({ type: 'invoice.payment_failed', object: { customer: 'cus_retry' } });
    await deliver({ type: 'invoice.payment_failed', object: { customer: 'cus_retry' } });
    expect((await subscriptionOf(user.id))?.expiresAt?.getTime()).toBe(expiresAt.getTime());
  });
});

describe('one-off purchases', () => {
  it('credits a paid pack once, however many events mention the session', async () => {
    const user = await makeUser();
    const session = { id: `cs_pack_${user.id}`, metadata: { kind: 'credit_pack', userId: user.id, sku: 'NOTE_5', market: 'AE' }, payment_status: 'paid' };

    await deliver({ type: 'checkout.session.completed', object: session });
    await deliver({ type: 'checkout.session.async_payment_succeeded', object: session });
    expect((await getBalances(user.id)).NOTE).toBe(5);
  });

  it('waits for the money before crediting an unpaid session', async () => {
    const user = await makeUser();
    await deliver({
      type: 'checkout.session.completed',
      object: { id: `cs_unpaid_${user.id}`, metadata: { kind: 'credit_pack', userId: user.id, sku: 'NOTE_5' }, payment_status: 'unpaid' },
    });
    expect((await getBalances(user.id)).NOTE).toBe(0);
  });

  it('takes pack credits back when the charge is refunded', async () => {
    const user = await makeUser();
    const session = {
      id: `cs_pack_refund_${user.id}`,
      metadata: { kind: 'credit_pack', userId: user.id, sku: 'NOTE_5', market: 'AE' },
      payment_status: 'paid',
      payment_intent: `pi_pack_${user.id}`,
    };
    await deliver({ type: 'checkout.session.completed', object: session });
    expect((await getBalances(user.id)).NOTE).toBe(5);

    await deliver({
      type: 'charge.refunded',
      object: { id: `ch_${user.id}`, refunded: true, payment_intent: `pi_pack_${user.id}` },
    });
    expect((await getBalances(user.id)).NOTE).toBe(0);
  });

  it('ignores a pack the catalogue does not sell', async () => {
    const user = await makeUser();
    await deliver({
      type: 'checkout.session.completed',
      object: { id: `cs_bad_${user.id}`, metadata: { kind: 'credit_pack', userId: user.id, sku: 'FREE_MILLION' }, payment_status: 'paid' },
    });
    expect((await getBalances(user.id)).NOTE).toBe(0);
  });
});
