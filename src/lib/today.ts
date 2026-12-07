import { db } from '@/lib/db';
import { seatsLeft } from '@/lib/tickets';

export type TodayRow = { key: string; text: string; href: string; cta: string };

const MAX_ROWS = 3;

/**
 * What needs this person's attention right now, most important first. Status is
 * not a feature: when nothing needs doing this is empty and the deck speaks for
 * itself.
 */
export async function getTodayRows(userId: string, verified: boolean): Promise<TodayRow[]> {
  const rows: TodayRow[] = [];

  if (!verified) {
    rows.push({
      key: 'verify',
      text: 'Verify to be seen — unverified profiles stay out of Discover',
      href: '/verify/selfie',
      cta: 'Verify now',
    });
  }

  const [liked, profile] = await Promise.all([
    // Likes not yet answered: people who liked me, minus anyone I have swiped on.
    db.$queryRaw<{ n: bigint }[]>`
      SELECT count(*) AS n FROM swipes s
      JOIN users u ON u.id = s."fromUserId" AND u."suspendedAt" IS NULL
      WHERE s."toUserId" = ${userId} AND s.action = 'LIKE'
        AND NOT EXISTS (
          SELECT 1 FROM swipes m
          WHERE m."fromUserId" = ${userId} AND m."toUserId" = s."fromUserId"
        )`,
    db.profile.findUnique({ where: { userId }, select: { city: true } }),
  ]);

  const likeCount = Number(liked[0]?.n ?? 0);
  if (likeCount > 0) {
    rows.push({
      key: 'likes',
      text: `${likeCount} ${likeCount === 1 ? 'person likes' : 'people like'} you`,
      href: '/likes',
      cta: 'See who',
    });
  }

  if (profile?.city) {
    const events = await db.communityEvent.findMany({
      where: { startsAt: { gt: new Date() }, city: { equals: profile.city, mode: 'insensitive' } },
      orderBy: { startsAt: 'asc' },
      take: 3,
    });
    for (const event of events) {
      const left = await seatsLeft(event.id, event.maxAttendees);
      if (left === 0) continue;
      const day = event.startsAt.toLocaleDateString('en', { weekday: 'long' });
      rows.push({
        key: 'event',
        text: `${day}: ${event.title}${left !== null ? ` — ${left} spot${left === 1 ? '' : 's'} left` : ''}`,
        href: '/events',
        cta: 'View',
      });
      break;
    }
  }

  return rows.slice(0, MAX_ROWS);
}
