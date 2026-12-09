export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { handleApiError } from '@/lib/api/errors';
import { requireCurrentUser } from '@/lib/auth/guard';
import { db } from '@/lib/db';
import { connectMongoDB } from '@/lib/mongodb';
import { Message } from '@/models/message.model';

export async function GET(request: Request) {
  try {
    const user = await requireCurrentUser(request);
    const userId = user.id;
    const [
      profile, preferences, subscription, matches, swipes, blocks, referral, squads,
      creditLedger, orders, tickets, giftsSent, giftsReceived, dateRequests, rsvps, waitlist, auditLogs,
    ] = await Promise.all([
      db.profile.findUnique({ where: { userId } }),
      db.userPreference.findUnique({ where: { userId } }),
      db.subscription.findUnique({ where: { userId } }),
      db.match.findMany({ where: { OR: [{ userAId: userId }, { userBId: userId }] } }),
      db.swipe.findMany({ where: { fromUserId: userId } }),
      db.userBlock.findMany({ where: { blockerId: userId } }),
      db.referral.findMany({ where: { OR: [{ referrerId: userId }, { referredId: userId }] } }),
      db.squadMember.findMany({ where: { userId } }),
      db.creditLedger.findMany({ where: { userId }, orderBy: { createdAt: 'asc' } }),
      db.eventOrder.findMany({ where: { userId } }),
      db.ticket.findMany({ where: { userId } }),
      db.virtualGift.findMany({ where: { fromUserId: userId } }),
      db.virtualGift.findMany({ where: { toUserId: userId } }),
      db.dateRequest.findMany({ where: { OR: [{ fromUserId: userId }, { toUserId: userId }] } }),
      db.eventRsvp.findMany({ where: { userId } }),
      db.waitlistEntry.findUnique({ where: { userId } }),
      db.auditLog.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, take: 1000 }),
    ]);

    // Chat lives in MongoDB. What the person wrote is theirs to have; what the
    // other side wrote to them is not included. If chat storage is unreachable
    // the export says so rather than silently omitting it.
    let messagesSent: unknown = 'unavailable';
    try {
      await connectMongoDB();
      messagesSent = await Message.find({ senderId: userId }).sort({ createdAt: 1 }).lean();
    } catch {
      // left as 'unavailable'
    }

    const exportData = {
      exportedAt: new Date().toISOString(),
      note: 'Photos you uploaded are listed by key in profile.photos. Verification selfies are not kept.',
      user,
      profile,
      preferences,
      subscription,
      matches,
      swipes,
      blocks,
      referral,
      squads,
      credits: creditLedger,
      eventOrders: orders,
      tickets,
      giftsSent,
      giftsReceived,
      dateRequests,
      eventRsvps: rsvps,
      waitlist,
      messagesSent,
      auditLogs,
    };

    return new NextResponse(JSON.stringify(exportData, null, 2), {
      headers: {
        'Content-Type': 'application/json',
        'Content-Disposition': `attachment; filename="mayla-export-${user.id}.json"`,
      },
    });
  } catch (error) {
    return handleApiError(error);
  }
}
