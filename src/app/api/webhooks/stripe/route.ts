export const dynamic = 'force-dynamic';

import { handleApiError, AppError, ErrorCodes } from '@/lib/api/errors';
import { apiSuccess } from '@/lib/api/response';
import { stripe } from '@/lib/stripe';
import {
  activateSubscriptionFromStripe,
  claimSubscriptionEvent,
  markSubscriptionPastDue,
  markSubscriptionPastDueByCustomer,
  mockCancel,
} from '@/lib/subscription';
import { db } from '@/lib/db';
import { fulfilPackPurchase, PACK_KIND, recordPackRefund } from '@/lib/credit-packs';
import { expireOrder, fulfilOrder, recordExternalRefund, TICKET_KIND } from '@/lib/tickets';

function parseTier(tier: string | undefined): 'GOLD' | 'PLATINUM' | null {
  if (tier === 'GOLD' || tier === 'PLATINUM') return tier;
  return null;
}

type StripeObject = {
  id?: string;
  metadata?: { userId?: string; tier?: string; kind?: string; orderId?: string; sku?: string };
  customer?: string | { id?: string } | null;
  subscription?: string | { id?: string } | null;
  status?: string;
  payment_status?: string;
  payment_intent?: string | { id?: string } | null;
  refunded?: boolean;
};

function objectId(value: string | { id?: string } | null | undefined): string | null {
  if (typeof value === 'string') return value;
  return value?.id ?? null;
}

/** Stripe moved the period end onto subscription items; accept both shapes. */
function periodEndFrom(subscription: unknown): Date | null {
  if (!subscription || typeof subscription !== 'object') return null;
  const record = subscription as {
    current_period_end?: unknown;
    items?: { data?: Array<{ current_period_end?: unknown }> };
  };
  const seconds = record.items?.data?.[0]?.current_period_end ?? record.current_period_end;
  return typeof seconds === 'number' ? new Date(seconds * 1000) : null;
}

/** One-off purchases (credit packs, event tickets) share the Checkout events with subscriptions. */
async function handlePurchaseSession(session: StripeObject): Promise<boolean> {
  const kind = session.metadata?.kind;

  if (kind === PACK_KIND) {
    await fulfilPackPurchase({
      id: session.id,
      metadata: session.metadata,
      payment_status: session.payment_status,
      payment_intent: session.payment_intent,
    });
    return true;
  }

  if (kind === TICKET_KIND) {
    // Async methods complete the session before the money lands; wait for paid.
    if (session.payment_status === 'paid' && session.metadata?.orderId) {
      await fulfilOrder(session.metadata.orderId, objectId(session.payment_intent));
    }
    return true;
  }

  return false;
}

async function handleCheckoutCompleted(session: StripeObject, at: Date) {
  if (await handlePurchaseSession(session)) return;

  const userId = session.metadata?.userId;
  const tier = parseTier(session.metadata?.tier);
  if (!userId || !tier) return;
  // Async methods complete Checkout before the money lands.
  if (session.payment_status !== 'paid') return;
  if (!(await claimSubscriptionEvent({ userId }, at))) return;

  const customerId = objectId(session.customer);
  const subscriptionId = objectId(session.subscription);

  // The session only carries ids; the period end has to come from the
  // subscription, not from an invented +30 days.
  const subscription = subscriptionId
    ? await stripe.subscriptions.retrieve(subscriptionId)
    : null;

  await activateSubscriptionFromStripe(
    userId,
    tier,
    customerId,
    subscriptionId,
    periodEndFrom(subscription),
  );
}

async function handleSubscriptionUpdated(sub: StripeObject, at: Date) {
  const userId = sub.metadata?.userId;
  const tier = parseTier(sub.metadata?.tier);
  if (!userId) return;
  if (!(await claimSubscriptionEvent({ userId }, at))) return;

  if ((sub.status === 'active' || sub.status === 'trialing') && tier) {
    await activateSubscriptionFromStripe(
      userId,
      tier,
      objectId(sub.customer),
      sub.id ?? null,
      periodEndFrom(sub),
    );
    return;
  }

  if (sub.status === 'past_due') {
    await markSubscriptionPastDue(userId);
    return;
  }

  if (sub.status === 'canceled' || sub.status === 'unpaid' || sub.status === 'incomplete_expired') {
    await mockCancel(userId);
  }
}

async function handleInvoicePaymentFailed(invoice: StripeObject) {
  const customerId = objectId(invoice.customer);
  if (customerId) {
    await markSubscriptionPastDueByCustomer(customerId);
    return;
  }
  if (invoice.metadata?.userId) {
    await markSubscriptionPastDue(invoice.metadata.userId);
  }
}

async function handleSubscriptionDeleted(sub: StripeObject, at: Date) {
  if (sub.metadata?.userId) {
    if (await claimSubscriptionEvent({ userId: sub.metadata.userId }, at)) {
      await mockCancel(sub.metadata.userId);
    }
    return;
  }

  if (!sub.id) return;
  if (!(await claimSubscriptionEvent({ stripeSubscriptionId: sub.id }, at))) return;
  await db.subscription.updateMany({
    where: { stripeSubscriptionId: sub.id },
    data: { tier: 'FREE', status: 'CANCELLED', expiresAt: null, stripeSubscriptionId: null },
  });
}

// A claim older than this belongs to a worker that died mid-handler.
const CLAIM_STALE_MS = 2 * 60 * 1000;

/** Atomically takes ownership of an event; the unique id is the lock. */
async function claimEvent(
  id: string,
  type: string,
): Promise<'claimed' | 'duplicate' | 'in-progress'> {
  try {
    await db.stripeEvent.create({ data: { id, type } });
    return 'claimed';
  } catch (error) {
    if ((error as { code?: string }).code !== 'P2002') throw error;
  }

  const existing = await db.stripeEvent.findUnique({ where: { id } });
  if (!existing || existing.processedAt) return existing ? 'duplicate' : 'in-progress';

  // Take over an abandoned claim; the conditional update lets only one win.
  const cutoff = new Date(Date.now() - CLAIM_STALE_MS);
  const { count } = await db.stripeEvent.updateMany({
    where: { id, processedAt: null, createdAt: { lt: cutoff } },
    data: { createdAt: new Date() },
  });
  return count > 0 ? 'claimed' : 'in-progress';
}

/**
 * Stripe is the only thing allowed to grant a paid tier. The signed event is the
 * authorisation: the body is never trusted on its own, in any environment, so a
 * forged POST cannot upgrade an account.
 */
export async function POST(request: Request) {
  try {
    const signature = request.headers.get('stripe-signature');
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
    const payload = await request.text();

    if (!webhookSecret || webhookSecret.startsWith('whsec_placeholder')) {
      throw new AppError(
        ErrorCodes.INTERNAL_ERROR,
        'Stripe webhook is not configured',
        503,
      );
    }

    if (!signature) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Missing stripe-signature header', 400);
    }

    const event = stripe.webhooks.constructEvent(payload, signature, webhookSecret);

    // Stripe retries deliveries, and may send the same one twice at once. The
    // event is claimed before its handler runs so only one delivery does the
    // work; a failed handler releases the claim so the retry can run it.
    const outcome = await claimEvent(event.id, event.type);
    if (outcome === 'duplicate') {
      return apiSuccess({ received: true, duplicate: true });
    }
    if (outcome === 'in-progress') {
      throw new AppError(ErrorCodes.INTERNAL_ERROR, 'Event is being processed; retry', 409);
    }

    const at = new Date(event.created * 1000);
    try {
      switch (event.type) {
        case 'checkout.session.completed':
          await handleCheckoutCompleted(event.data.object as StripeObject, at);
          break;
        case 'checkout.session.async_payment_succeeded':
          await handleCheckoutCompleted(event.data.object as StripeObject, at);
          break;
        case 'checkout.session.expired': {
          const session = event.data.object as StripeObject;
          if (session.metadata?.kind === TICKET_KIND && session.metadata.orderId) {
            await expireOrder(session.metadata.orderId);
          }
          break;
        }
        case 'charge.refunded': {
          // A full refund made outside the app (the dashboard) still has to
          // release the tickets. Partial refunds leave them valid.
          const charge = event.data.object as StripeObject;
          const paymentIntentId = objectId(charge.payment_intent);
          if (charge.refunded && paymentIntentId) {
            await recordExternalRefund(paymentIntentId);
            await recordPackRefund(paymentIntentId);
          }
          break;
        }
        case 'customer.subscription.updated':
          await handleSubscriptionUpdated(event.data.object as StripeObject, at);
          break;
        case 'customer.subscription.deleted':
          await handleSubscriptionDeleted(event.data.object as StripeObject, at);
          break;
        case 'invoice.payment_failed':
          await handleInvoicePaymentFailed(event.data.object as StripeObject);
          break;
      }
    } catch (error) {
      await db.stripeEvent.deleteMany({ where: { id: event.id, processedAt: null } });
      throw error;
    }

    await db.stripeEvent.update({ where: { id: event.id }, data: { processedAt: new Date() } });

    return apiSuccess({ received: true, type: event.type });
  } catch (error) {
    return handleApiError(error);
  }
}
