import { db } from '@/lib/db';
import { AppError, ErrorCodes } from '@/lib/api/errors';
import { claimFreeTicket, hasEntryTicket, isPaidEvent } from '@/lib/tickets';

export async function listUpcomingEvents(city?: string) {
  return db.communityEvent.findMany({
    where: {
      startsAt: { gte: new Date() },
      ...(city ? { city: { contains: city, mode: 'insensitive' } } : {}),
    },
    include: {
      _count: { select: { rsvps: true } },
    },
    orderBy: { startsAt: 'asc' },
    take: 30,
  });
}

export async function rsvpToEvent(userId: string, eventId: string, status: 'GOING' | 'INTERESTED' = 'GOING') {
  const event = await db.communityEvent.findUnique({ where: { id: eventId } });
  if (!event) throw new AppError(ErrorCodes.NOT_FOUND, 'Event not found', 404);

  if (status === 'GOING') {
    // Going means holding a ticket: a free event issues one (taking a seat), a
    // paid one must already have been bought.
    if (isPaidEvent(event)) {
      if (!(await hasEntryTicket(userId, eventId))) {
        throw new AppError(ErrorCodes.PAYMENT_REQUIRED, 'Buy a ticket to go to this event', 402);
      }
    } else {
      await claimFreeTicket(userId, eventId);
    }
  }

  return db.eventRsvp.upsert({
    where: { eventId_userId: { eventId, userId } },
    create: { eventId, userId, status },
    update: { status },
  });
}

export async function listEventAttendees(eventId: string, viewerId: string) {
  const rsvps = await db.eventRsvp.findMany({
    where: { eventId, status: 'GOING' },
    include: {
      user: {
        select: {
          id: true,
          verified: true,
          profile: { select: { displayName: true, photos: true, city: true } },
        },
      },
    },
    take: 50,
  });
  return rsvps.filter((r) => r.userId !== viewerId);
}

export async function listAllEvents() {
  return db.communityEvent.findMany({
    include: { _count: { select: { rsvps: true } } },
    orderBy: { startsAt: 'desc' },
    take: 100,
  });
}

export async function createCommunityEvent(data: {
  title: string;
  description?: string;
  city: string;
  country?: string;
  category: string;
  startsAt: Date;
  maxAttendees?: number;
  priceMinor?: number;
  currency?: string;
}) {
  return db.communityEvent.create({ data });
}

export async function updateCommunityEvent(
  eventId: string,
  data: Partial<{
    title: string;
    description: string | null;
    city: string;
    country: string;
    category: string;
    startsAt: Date;
    maxAttendees: number | null;
    priceMinor: number | null;
    currency: string | null;
  }>,
) {
  const event = await db.communityEvent.findUnique({ where: { id: eventId } });
  if (!event) throw new AppError(ErrorCodes.NOT_FOUND, 'Event not found', 404);
  return db.communityEvent.update({ where: { id: eventId }, data });
}

export async function deleteCommunityEvent(eventId: string) {
  const event = await db.communityEvent.findUnique({ where: { id: eventId } });
  if (!event) throw new AppError(ErrorCodes.NOT_FOUND, 'Event not found', 404);
  // Deleting cascades to orders, which would erase the record of money taken.
  // Refund the paid orders first (or keep the event).
  const paid = await db.eventOrder.count({ where: { eventId, status: 'PAID' } });
  if (paid > 0) {
    throw new AppError(
      ErrorCodes.CONFLICT,
      `${paid} paid order(s) must be refunded before this event can be deleted`,
      409,
    );
  }
  await db.communityEvent.delete({ where: { id: eventId } });
}
